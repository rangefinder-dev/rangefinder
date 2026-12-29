import {
  type Blocker,
  type Feature,
  FeatureSchema,
  isReleased,
  MAX_BLOCKER_TITLE,
  MAX_BLOCKERS,
  type Slice,
  SliceSchema,
  type Task,
  type TrackerProblem,
} from '@rangefinder-dev/core';
import {
  NoteMarkerSchema,
  type NoteVerificationReport,
  PortUnavailableError,
  releasedWindowDays,
  riskOfLabels,
  type SliceList,
  type SliceQuery,
  type TaskList,
  type Tracker,
  type TrackerNote,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { type ClientOptions, JiraServerClient } from './client.js';
import type { JiraServerConfig } from './config.js';
import { splitDescription } from './examples.js';
import {
  decodeRepoLabel,
  type Issue,
  IssueSchema,
  isoOf,
  jqlString,
  labelsOf,
  named,
  rankOf,
  SearchSchema,
  same,
  stageOfStatus,
  statusOf,
  text,
  title,
  typeOf,
} from './issues.js';
import { findOwnNote, readNote, verifyOwnNotes } from './notes.js';
import { wikiToText } from './text.js';

const DAY = 86_400_000;
const PAGE = 100;
const PARENTS_PER_QUERY = 40;
const MyselfSchema = z.object({ name: z.string().min(1).max(300) });
const byKey = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

export interface JiraServerOptions extends ClientOptions {
  now?: () => number;
}

/**
 * Jira Server and Data Center as the tracker. Read-only. A slice is an issue of the slice type, its feature
 * the epic named by the Epic Link field, a task its sub-task. Written from memory of REST API version 2 and
 * unverified: see docs/jira-server.md.
 */
export class JiraServerTracker implements Tracker {
  readonly #config: JiraServerConfig;
  readonly #client: JiraServerClient;
  readonly #now: () => number;
  #account: Promise<string> | null = null;

  constructor(config: JiraServerConfig, credentials: { token: string }, options: JiraServerOptions = {}) {
    this.#config = config;
    this.#client = new JiraServerClient(config, credentials, options);
    this.#now = options.now ?? Date.now;
    const signer = options.signer;
    if (signer) {
      this.verifyNotes = async (sliceKey) => {
        const key = this.#ownKey(sliceKey);
        if (!key) return null;
        const issue = await this.#issue(key, ['issuetype', 'project']);
        if (!issue || !same(typeOf(issue), this.#config.issueTypes.slice)) return null;
        const report = await verifyOwnNotes(
          (path) => this.#client.send('GET', path, undefined, 'null'),
          key,
          await this.#me(),
          signer,
        ).catch((error: unknown) => {
          if (error instanceof PortUnavailableError) throw error;
          throw new PortUnavailableError('tracker', error);
        });
        return report === 'gone' ? null : report;
      };
    }
  }

  verifyNotes?: (sliceKey: string) => Promise<NoteVerificationReport | null>;

  async listSlices(query: SliceQuery): Promise<SliceList> {
    const problems: TrackerProblem[] = [];
    const released = this.#statusesWhere(isReleased);
    const base = `project = ${jqlString(this.#config.projectKey)} AND issuetype = ${jqlString(this.#config.issueTypes.slice)}`;
    const flightJql = `${base}${released.length > 0 ? ` AND status NOT IN (${released.map(jqlString).join(', ')})` : ''} ORDER BY key ASC`;
    const flight = await this.#search(flightJql, this.#sliceFields(), this.#config.maxSlices);
    const hidden = new Map<string, number>();
    const slices: Slice[] = [];
    for (const issue of flight.issues) this.#push(slices, hidden, issue);
    if (flight.cut) {
      problems.push({
        code: 'too_many_slices',
        message: `Only the first ${this.#config.maxSlices} slices were read: Jira has more. Raise tracker.maxSlices.`,
      });
    }

    const days = releasedWindowDays(query.released);
    if (days !== null && released.length > 0) {
      try {
        const got = await this.#search(
          `${base} AND status IN (${released.map(jqlString).join(', ')}) AND updated >= "-${days}d" ORDER BY updated DESC, key ASC`,
          this.#sliceFields(),
          this.#config.maxReleased,
        );
        const after = this.#now() - days * DAY;
        const recent: Slice[] = [];
        for (const issue of got.issues) this.#push(recent, hidden, issue);
        slices.push(
          ...recent.filter((slice) => slice.updatedAt !== null && Date.parse(slice.updatedAt) >= after),
        );
        if (got.cut) {
          problems.push({
            code: 'too_many_released',
            message: `Only the ${this.#config.maxReleased} most recently updated released slices are shown: Jira has more that were updated in the last ${days === 1 ? 'day' : `${days} days`}.`,
          });
        }
      } catch (error) {
        if (!(error instanceof PortUnavailableError)) throw error;
        const said = error.cause instanceof Error ? error.cause.message : '';
        problems.push({
          code: 'released_unavailable',
          message: `Recently released slices are not shown: the query for released slices failed${said ? ` (${said})` : ''}. Work in flight was read and is shown.`,
        });
      }
    }
    for (const [status, count] of hidden) problems.push(unmapped(count, 'slice', status));
    const team = query.owningTeam;
    const kept =
      team === undefined
        ? slices
        : slices.filter(
            (s) => s.owningTeam === team || (query.includeUnowned === true && s.owningTeam === null),
          );
    return { slices: kept.sort((a, b) => byKey(a.key, b.key)), problems };
  }

  async getSlice(key: string): Promise<Slice | null> {
    const issue = await this.#issue(key, this.#sliceFields());
    if (!issue || !same(typeOf(issue), this.#config.issueTypes.slice)) return null;
    const out: Slice[] = [];
    this.#push(out, new Map(), issue);
    return out[0] ?? null;
  }

  async getFeature(key: string): Promise<Feature | null> {
    const issue = await this.#issue(key, [
      'summary',
      'status',
      'issuetype',
      'project',
      ...this.#teamFields(),
    ]);
    if (!issue || !same(typeOf(issue), this.#config.issueTypes.feature)) return null;
    const stage = stageOfStatus(this.#config, statusOf(issue));
    const team = this.#team(issue);
    return FeatureSchema.parse({
      key: issue.key,
      title: title(issue),
      url: this.#client.browseUrl(issue.key),
      ...(stage ? { stage } : {}),
      ...(team ? { owningTeam: team } : {}),
    });
  }

  async listTasks(sliceKey: string): Promise<TaskList> {
    return this.listTasksFor([sliceKey]);
  }

  async listTasksFor(sliceKeys: readonly string[]): Promise<TaskList> {
    const asked = [...new Set(sliceKeys.filter((key) => this.#ownKey(key) !== null))];
    const tasks: Task[] = [];
    const hidden = new Map<string, number>();
    const hiddenIn = new Map<string, Set<string>>();
    let cut = false;
    const seen = new Set<string>();
    for (let i = 0; i < asked.length && !cut; i += PARENTS_PER_QUERY) {
      const group = asked.slice(i, i + PARENTS_PER_QUERY);
      const wanted = new Set(group);
      const got = await this.#search(
        `project = ${jqlString(this.#config.projectKey)} AND issuetype = ${jqlString(this.#config.issueTypes.task)} AND parent IN (${group.map(jqlString).join(', ')}) ORDER BY key ASC`,
        ['summary', 'status', 'issuetype', 'parent', 'labels', 'issuelinks'],
        this.#config.maxTasks,
      );
      cut = got.cut;
      for (const issue of got.issues) {
        if (seen.has(issue.key)) continue;
        seen.add(issue.key);
        const parent = text((issue.fields.parent as { key?: unknown } | undefined)?.key);
        if (!wanted.has(parent)) continue;
        const status = statusOf(issue);
        const stage = stageOfStatus(this.#config, status);
        if (!stage) {
          hidden.set(status, (hidden.get(status) ?? 0) + 1);
          hiddenIn.set(status, (hiddenIn.get(status) ?? new Set()).add(parent));
          continue;
        }
        const labels = labelsOf(issue);
        const prefix = this.#config.repoLabelPrefix;
        const tagged = labels.find((label) => label.startsWith(prefix))?.slice(prefix.length);
        const repo = tagged === undefined ? null : decodeRepoLabel(tagged);
        const risk = riskOfLabels(labels);
        tasks.push({
          key: issue.key,
          sliceKey: parent,
          title: title(issue),
          stage,
          repo: repo && /^[^\s\p{Cc}]{1,200}$/u.test(repo) ? repo : null,
          blockers: this.#blockers(issue),
          url: this.#client.browseUrl(issue.key),
          ...(risk ? { risk } : {}),
        });
      }
    }
    const problems: TrackerProblem[] = [...hidden].map(([status, count]) => ({
      ...unmapped(count, 'task', status),
      sliceKeys: [...(hiddenIn.get(status) ?? [])].sort(byKey),
    }));
    if (cut) {
      problems.push({
        code: 'too_many_tasks',
        message: `Only the first ${this.#config.maxTasks} tasks of these slices are counted: Jira has more.`,
      });
    }
    return { tasks: tasks.sort((a, b) => byKey(a.key, b.key)), problems };
  }

  async getNote(sliceKey: string, marker: string): Promise<TrackerNote | null> {
    const wanted = NoteMarkerSchema.parse(marker);
    const key = this.#ownKey(sliceKey);
    if (!key) return null;
    const issue = await this.#issue(key, ['issuetype', 'project']);
    if (!issue || !same(typeOf(issue), this.#config.issueTypes.slice)) return null;
    const found = await findOwnNote(
      (path) => this.#client.send('GET', path, undefined, 'null'),
      key,
      wanted,
      await this.#me(),
    ).catch((error: unknown) => {
      if (error instanceof PortUnavailableError) throw error;
      throw new PortUnavailableError('tracker', error);
    });
    return found === null || found === 'gone' ? null : readNote(found.lines, wanted);
  }

  // ---- reading issues --------------------------------------------------------------------------

  #statusesWhere(pick: (stage: ReturnType<typeof stageOfStatus> & string) => boolean): string[] {
    return Object.entries(this.#config.statusMap)
      .filter(([, stage]) => pick(stage))
      .map(([status]) => status);
  }

  #teamFields(): string[] {
    return this.#config.owningTeamField ? [this.#config.owningTeamField] : [];
  }

  #sliceFields(): string[] {
    const { epicLinkField, rankField } = this.#config;
    return [
      'summary',
      'status',
      'issuetype',
      'project',
      'description',
      'updated',
      'issuelinks',
      ...this.#teamFields(),
      ...(epicLinkField ? [epicLinkField] : []),
      ...(rankField ? [rankField] : []),
    ];
  }

  /** The key if it is one of this project's, in its own letter case; null otherwise. */
  #ownKey(key: unknown): string | null {
    if (typeof key !== 'string') return null;
    const match = /^([A-Z][A-Z0-9_]{1,19})-(\d{1,12})$/.exec(key);
    return match && match[1] === this.#config.projectKey && Number(match[2]) >= 1 ? key : null;
  }

  #team(issue: Issue): string | null {
    const field = this.#config.owningTeamField;
    if (!field) return null;
    const raw = issue.fields[field];
    const name = named(Array.isArray(raw) ? raw[0] : raw)
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
      .trim()
      .slice(0, 200);
    return name === '' ? null : name;
  }

  #push(into: Slice[], hidden: Map<string, number>, issue: Issue): void {
    const status = statusOf(issue);
    const stage = stageOfStatus(this.#config, status);
    if (!stage) {
      hidden.set(status, (hidden.get(status) ?? 0) + 1);
      return;
    }
    const split = splitDescription(issue.key, wikiToText(issue.fields.description));
    const epic = this.#config.epicLinkField ? text(issue.fields[this.#config.epicLinkField], 50) : '';
    into.push(
      SliceSchema.parse({
        key: issue.key,
        title: title(issue),
        featureKey: /^[A-Z][A-Z0-9_]{1,19}-\d{1,12}$/.test(epic) ? epic : null,
        stage,
        intent: split.intent,
        intentBlocks: [],
        examples: split.examples,
        owningTeam: this.#team(issue),
        updatedAt: isoOf(issue.fields.updated),
        blockers: this.#blockers(issue),
        url: this.#client.browseUrl(issue.key),
        rank: this.#config.rankField ? rankOf(issue.fields[this.#config.rankField]) : null,
        grouped: null,
      }),
    );
  }

  /** What is in the way: the issues that block this one and are not done. One in a status that is not mapped is open. */
  #blockers(issue: Issue): Blocker[] {
    const links = Array.isArray(issue.fields.issuelinks) ? issue.fields.issuelinks : [];
    const out: Blocker[] = [];
    for (const link of links as Array<Record<string, unknown>>) {
      const type = link.type as { name?: unknown } | undefined;
      const inward = link.inwardIssue as { key?: unknown; fields?: Record<string, unknown> } | undefined;
      if (!inward || !same(text(type?.name), this.#config.blocksLinkType)) continue;
      const key = text(inward.key, 50);
      if (!/^[A-Z][A-Z0-9_]{1,19}-\d{1,12}$/.test(key)) continue;
      const fields = inward.fields ?? {};
      const status = named(fields.status);
      const category = text(
        (fields.status as { statusCategory?: { key?: unknown } } | undefined)?.statusCategory?.key,
      );
      const stage = stageOfStatus(this.#config, status);
      if (category === 'done' || (stage && isReleased(stage))) continue;
      out.push({
        key,
        title: text(fields.summary, 1000)
          .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
          .trim()
          .slice(0, MAX_BLOCKER_TITLE),
        url: this.#client.browseUrl(key),
      });
    }
    return out.slice(0, MAX_BLOCKERS);
  }

  async #issue(key: string, fields: string[]): Promise<Issue | null> {
    const own = this.#ownKey(key);
    if (!own) return null;
    const answer = await this.#client.send(
      'GET',
      `/rest/api/2/issue/${encodeURIComponent(own)}?fields=${fields.map(encodeURIComponent).join(',')}`,
      undefined,
      'null',
    );
    if (answer === null) return null;
    const issue = this.#client.parse(IssueSchema, answer);
    const project = text((issue.fields.project as { key?: unknown } | undefined)?.key);
    return issue.key === own && (project === '' || project === this.#config.projectKey) ? issue : null;
  }

  /** Issues matching a query, at most `cap` of them; `cut` when there are more. */
  async #search(jql: string, fields: string[], cap: number): Promise<{ issues: Issue[]; cut: boolean }> {
    const issues: Issue[] = [];
    let startAt = 0;
    for (let page = 0; page < 200; page += 1) {
      const answer = this.#client.parse(
        SearchSchema,
        await this.#client.send('POST', '/rest/api/2/search', {
          jql,
          startAt,
          maxResults: PAGE,
          fields,
        }),
      );
      issues.push(...answer.issues);
      startAt += answer.issues.length;
      if (issues.length > cap) return { issues: issues.slice(0, cap), cut: true };
      if (answer.issues.length === 0 || (answer.total !== undefined && startAt >= answer.total)) {
        return { issues, cut: false };
      }
    }
    return { issues: issues.slice(0, cap), cut: true };
  }

  /** Who the token is: the name Jira gives, which comments of our own carry. */
  #me(): Promise<string> {
    this.#account ??= this.#client
      .send('GET', '/rest/api/2/myself')
      .then((answer) => this.#client.parse(MyselfSchema, answer).name)
      .catch((error: unknown) => {
        this.#account = null;
        throw error;
      });
    return this.#account;
  }
}

function unmapped(count: number, what: 'slice' | 'task', status: string): TrackerProblem {
  const subject = count === 1 ? `1 ${what} is` : `${count} ${what}s are`;
  const named = status ? `the Jira status "${status}" is` : 'its Jira status is missing and so';
  return {
    code: 'unmapped_status',
    message: `${subject} hidden: ${named} not mapped to a stage.`,
    ...(status ? { status: status.slice(0, 300) } : {}),
    count,
    of: what,
  };
}
