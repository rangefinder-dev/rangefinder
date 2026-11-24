import {
  type IssueNow,
  isLinkUrl,
  isNotStarted,
  MAX_MOVE_CHOICES,
  MAX_MOVE_NAME,
  MAX_PRIORITY_NAME,
  type MoveChoice,
  type MoveRefusal,
  moveAllowed,
  rankOf,
  STAGES,
  type Stage,
  stageIndex,
} from '@rangefinder-dev/core';
import {
  MoveRefusedError,
  type PersonCredential,
  PortUnavailableError,
  type RankSource,
  type TrackerAccount,
  type TrackerMoves,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { JiraConfigError, type JiraTrackerConfig } from './config.js';
import { describeFailure, parseAnswer as parse, readJson } from './http.js';
import { apiTokenCredential } from './person-credential.js';
import { RANK_FIELD_ID } from './rank-field.js';
import { LABEL_STAGES, type LabelStage, refineStage } from './stage-labels.js';

/*
 * The request and response shapes in this file are written from memory of Jira Cloud's REST API v3
 * and Jira Software's agile API 1.0. They have NOT been checked against a real Jira site. See
 * "Not yet proved" in docs/moves.md.
 */

/** An issue key such as CLAIM-12. Anything else never reaches Jira. */
const KEY = /^([A-Za-z][A-Za-z0-9_]*)-\d{1,12}$/;
/** A transition's id as Jira gives it: digits, as far as is known. Anything else is passed over. */
const TRANSITION_ID = /^[A-Za-z0-9_-]{1,40}$/;
/** A priority's id, likewise. */
const PRIORITY_ID = /^[A-Za-z0-9_-]{1,40}$/;
/** No workflow offers this many transitions from one status; a longer list is not looked through further. */
const MAX_TRANSITIONS = 200;
const MAX_PRIORITIES = 50;
const MAX_LABELS = 1000;
/** What a person's credential may put in the Authorization header: one line, of a scheme Jira takes. */
const AUTHORIZATION = /^(?:Basic|Bearer) [A-Za-z0-9+/=._~-]{1,8000}$/;
/** An answer to one of these requests is small; anything larger is not read. */
const MAX_ANSWER_BYTES = 2_000_000;

const NamedSchema = z.object({ name: z.string() });
const IssueSchema = z.object({
  key: z.string().min(1).max(100),
  fields: z.record(z.string(), z.unknown()).default({}),
});
type Issue = z.infer<typeof IssueSchema>;
const TransitionsSchema = z.object({ transitions: z.array(z.unknown()).default([]) });
const TransitionSchema = z.object({
  id: z.string().regex(TRANSITION_ID),
  name: z.string(),
  to: NamedSchema,
  hasScreen: z.boolean().optional(),
  fields: z.record(z.string(), z.unknown()).optional(),
});
const EditMetaSchema = z.object({ fields: z.record(z.string(), z.unknown()).default({}) });
const AllowedSchema = z.object({ allowedValues: z.array(z.unknown()).default([]) });
const PrioritySchema = z.object({ id: z.string().regex(PRIORITY_ID), name: z.string() });
const MyselfSchema = z.object({
  accountId: z.string().min(1).max(200),
  displayName: z.string().max(1000).default(''),
  emailAddress: z.string().max(320).optional(),
});

/** Text Jira sent, as one bounded line: only ever shown as text, and never a way to say something of ours. */
const oneLine = (text: string, max: number): string =>
  text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

const STAGE_WORDS: Record<LabelStage, string> = {
  proposed: 'Proposed',
  'being-sliced': 'Being sliced',
  committed: 'Committed',
  closed: 'Closed',
};

type Kind = 'slice' | 'task' | 'defect';
interface Transition {
  id: string;
  name: string;
  toStatus: string;
  /** The stage its status is mapped to: never a blocked status's. */
  stage: Stage;
  /** It asks for a screen or a field, which only Jira can show. */
  needsMore: boolean;
}
interface Answer {
  status: number;
  body: unknown;
}

export interface JiraMovesOptions {
  fetch?: typeof fetch;
  /**
   * Whether rank can be relied on just now, and which field holds it: the tracker's own answer
   * (`Tracker.rankSource`), made from what it last read. Asking it sends nothing as the person.
   */
  rank: () => Promise<RankSource>;
}

/**
 * Moves one issue of one Jira Cloud project, as the person whose credential each call is given.
 * It holds no credential of its own: the one in the config is never passed to it.
 *
 * It asks Jira for exactly these, and holds no code for any other:
 *   GET  /rest/api/3/myself                                  who is this credential?
 *   GET  /rest/api/3/issue/{key}?fields=...                  the issue, before and after
 *   GET  /rest/api/3/issue/{key}/transitions?expand=transitions.fields   what the workflow offers this person
 *   POST /rest/api/3/issue/{key}/transitions                 make one of them
 *   PUT  /rest/api/3/issue/{key}                             a stage's label on or off; a defect's priority
 *   GET  /rest/api/3/issue/{key}/editmeta                    the priorities this person may set
 *   PUT  /rest/agile/1.0/issue/rank                          put it before or after another
 * So it cannot create or delete anything, assign anyone, or edit a summary or a description. Every
 * address is the configured site's, made here from a checked key: nothing Jira sends is ever asked for.
 */
export class JiraMoves implements TrackerMoves {
  readonly #config: JiraTrackerConfig;
  readonly #fetch: typeof fetch;
  readonly #rank: () => Promise<RankSource>;
  readonly #stages: Map<string, Stage>;
  readonly #blocked: Set<string>;

  /** Refuses to be built unless the config switches moves on. */
  constructor(config: JiraTrackerConfig, options: JiraMovesOptions) {
    if (config.moves?.enabled !== true) {
      throw new JiraConfigError('Moving work is off: set tracker.moves.enabled to true to allow it.');
    }
    this.#config = config;
    this.#fetch = options.fetch ?? fetch;
    this.#rank = options.rank;
    this.#stages = new Map(
      Object.entries(config.statusMap).map(([name, stage]) => [name.toLowerCase(), stage]),
    );
    this.#blocked = new Set(config.blockedStatuses.map((name) => name.toLowerCase()));
  }

  tokenCredential(account: { email: string; token: string }): PersonCredential {
    return apiTokenCredential(account.email, account.token);
  }

  async whoAmI(as: PersonCredential): Promise<TrackerAccount> {
    const answer = await this.#ask(as, 'GET', '/rest/api/3/myself');
    // Jira saying no to this, in either way, is Jira not taking the credential.
    if (answer.status === 401 || answer.status === 403) throw new MoveRefusedError('reconnect_needed');
    const myself = parse(MyselfSchema, this.#ok(answer).body);
    return {
      accountId: myself.accountId,
      displayName: oneLine(myself.displayName, 200) || 'your Jira account',
      email: myself.emailAddress === undefined || myself.emailAddress === '' ? null : myself.emailAddress,
    };
  }

  async moveToStage(
    key: string,
    to: { stage: Stage; transitionId?: string },
    as: PersonCredential,
  ): Promise<IssueNow> {
    const own = this.#ownKey(key);
    const target = to.stage;
    if (!(STAGES as readonly string[]).includes(target)) throw new MoveRefusedError('stage_not_on_board');
    if (to.transitionId !== undefined && !TRANSITION_ID.test(to.transitionId)) {
      throw new MoveRefusedError('no_such_move', { url: this.#browseUrl(own) });
    }
    const url = this.#browseUrl(own);
    const issue = await this.#issue(own, as);
    const kind = this.#kind(issue);
    // Several stories shown as one slice: which story a card stands for can change, so moving
    // "the slice" would move a story nobody named. Their sub-tasks are still tasks.
    if (kind === null || (kind === 'slice' && this.#config.platformStories)) {
      throw new MoveRefusedError('not_movable', { url });
    }
    const statusStage = this.#statusStage(issue);
    if (statusStage === undefined) throw new MoveRefusedError('unmapped_stage', { url });
    const labels = labelsOf(issue);
    const setting = kind === 'slice' ? this.#config.stageLabels : undefined;
    const current = refineStage(statusStage, labels, setting);
    if (!moveAllowed(current, target)) throw new MoveRefusedError('stage_not_on_board');

    // The label that says the target, where one is configured: for a story only.
    const label = (LABEL_STAGES as readonly Stage[]).includes(target)
      ? setting?.[target as LabelStage]
      : undefined;
    /** Whether, in a status of this stage, the right labels alone would show the target. */
    const fits = (stage: Stage): boolean => {
      if (stage === target) return true;
      if (label === undefined) return false;
      if (target === 'closed') return stage === 'released';
      return isNotStarted(stage) && stageIndex(stage) <= stageIndex(target);
    };

    let after = statusStage;
    let moved: Transition | null = null;
    // A blocked status is shown at a stage it is not really at: leaving it is always a transition.
    if (!fits(statusStage) || this.#isBlocked(issue)) {
      const offered = (await this.#transitions(own, as)).filter((transition) => fits(transition.stage));
      // A status that is the stage itself is the move; one that only a label would finish is the fallback.
      const direct = offered.filter((transition) => transition.stage === target);
      const candidates = direct.length > 0 ? direct : offered;
      const doable = candidates.filter((transition) => !transition.needsMore);
      let chosen: Transition | undefined;
      if (to.transitionId !== undefined) {
        chosen = candidates.find((transition) => transition.id === to.transitionId);
        if (!chosen) throw new MoveRefusedError('no_such_move', { url });
        if (chosen.needsMore) throw new MoveRefusedError('move_in_jira', { url });
      } else {
        if (candidates.length === 0) throw new MoveRefusedError('no_such_move', { url });
        if (doable.length === 0) throw new MoveRefusedError('move_in_jira', { url });
        if (doable.length > 1) {
          throw new MoveRefusedError('choose_transition', {
            url,
            choices: doable.slice(0, MAX_MOVE_CHOICES).map(
              (transition): MoveChoice => ({
                id: transition.id,
                name: transition.name,
                toStatus: transition.toStatus,
              }),
            ),
          });
        }
        chosen = doable[0];
      }
      if (!chosen) throw new MoveRefusedError('no_such_move', { url });
      this.#done(
        await this.#ask(as, 'POST', `/rest/api/3/issue/${encodeURIComponent(own)}/transitions`, {
          transition: { id: chosen.id },
        }),
        url,
      );
      moved = chosen;
      after = chosen.stage;
    }

    // Labels have a say only on a story that has not started, or is released (see refineStage):
    // anywhere else they are left exactly as they are.
    if (setting !== undefined && (isNotStarted(after) || after === 'released')) {
      const wanted = after === target ? undefined : label;
      const carried = new Map(labels.map((name) => [name.toLowerCase(), name]));
      const operations: Array<{ add: string } | { remove: string }> = [];
      if (wanted !== undefined && !carried.has(wanted.toLowerCase())) operations.push({ add: wanted });
      for (const stage of LABEL_STAGES) {
        const other = setting[stage];
        if (other === undefined || (wanted !== undefined && same(other, wanted))) continue;
        // Removed by the name it is carried under: Jira's labels keep their letter case.
        const held = carried.get(other.toLowerCase());
        if (held !== undefined) operations.push({ remove: held });
      }
      if (operations.length > 0) {
        try {
          this.#done(
            await this.#ask(as, 'PUT', `/rest/api/3/issue/${encodeURIComponent(own)}`, {
              update: { labels: operations },
            }),
            url,
          );
        } catch (error) {
          // The status has already changed: say so, exactly, and say what was not done.
          if (moved === null) throw error;
          throw new MoveRefusedError('move_partial', {
            url,
            why: whyOf(error),
            partial: {
              done: `The status was changed to "${moved.toStatus}".`,
              notDone:
                wanted !== undefined && (LABEL_STAGES as readonly Stage[]).includes(target)
                  ? `The label that says ${STAGE_WORDS[target as LabelStage]} was not set, so the boards do not show it there yet.`
                  : 'The labels that say another stage were not taken off, so the boards may still show it there.',
            },
          });
        }
      }
    }
    return this.#now(await this.#issue(own, as));
  }

  async rank(
    key: string,
    where: { before: string } | { after: string },
    as: PersonCredential,
  ): Promise<IssueNow> {
    const own = this.#ownKey(key);
    const other = this.#ownKey('before' in where ? where.before : where.after);
    if (other === own) throw new MoveRefusedError('bad_issue_key');
    const source = await this.#rank();
    // Our own adapter's words on why, never Jira's: bounded all the same.
    if (source.from === null) {
      throw new MoveRefusedError('rank_unavailable', { why: oneLine(source.why, 200) });
    }
    if (!RANK_FIELD_ID.test(source.from)) throw new MoveRefusedError('rank_unavailable');
    const answer = await this.#ask(as, 'PUT', '/rest/agile/1.0/issue/rank', {
      issues: [own],
      ...('before' in where ? { rankBeforeIssue: other } : { rankAfterIssue: other }),
      rankCustomFieldId: Number(source.from.slice('customfield_'.length)),
    });
    // 207 is how the agile API says "not all of them": with one issue asked for, that is none.
    if (answer.status === 207) {
      throw new MoveRefusedError('jira_conflict', { url: this.#browseUrl(own), why: 'Jira answered 207' });
    }
    this.#done(answer, this.#browseUrl(own));
    return this.#now(await this.#issue(own, as, source.from), source.from);
  }

  async priorities(
    key: string,
    as: PersonCredential,
  ): Promise<{ current: string | null; allowed: string[] }> {
    const own = this.#ownKey(key);
    const issue = await this.#defect(own, as);
    const allowed = await this.#allowedPriorities(own, as);
    return { current: priorityOf(issue), allowed: allowed.map((priority) => priority.name) };
  }

  async setPriority(key: string, priority: string, as: PersonCredential): Promise<IssueNow> {
    const own = this.#ownKey(key);
    await this.#defect(own, as);
    // Exactly one of the names Jira lists for this issue and this person, or nothing is sent.
    const chosen =
      typeof priority === 'string'
        ? (await this.#allowedPriorities(own, as)).find((allowed) => allowed.name === priority)
        : undefined;
    if (!chosen) throw new MoveRefusedError('priority_not_allowed');
    this.#done(
      await this.#ask(as, 'PUT', `/rest/api/3/issue/${encodeURIComponent(own)}`, {
        fields: { priority: { id: chosen.id } },
      }),
      this.#browseUrl(own),
    );
    return this.#now(await this.#issue(own, as));
  }

  /** The key in Jira's own letter case. One that is not a key of the configured project is refused here. */
  #ownKey(key: unknown): string {
    const match = typeof key === 'string' ? key.match(KEY) : null;
    if (!match || !same(match[1] ?? '', this.#config.projectKey)) throw new MoveRefusedError('bad_issue_key');
    return (key as string).toUpperCase();
  }

  #browseUrl(key: string): string | null {
    let url: string;
    try {
      url = new URL(`/browse/${encodeURIComponent(key)}`, this.#config.baseUrl).toString();
    } catch {
      return null;
    }
    return isLinkUrl(url) ? url : null;
  }

  /** The issue as the person sees it. One Jira answers for under another key was moved: it is not ours. */
  async #issue(own: string, as: PersonCredential, rankField?: string): Promise<Issue> {
    const fields = ['issuetype', 'status', 'labels', 'priority', ...(rankField ? [rankField] : [])];
    const path = `/rest/api/3/issue/${encodeURIComponent(own)}?fields=${encodeURIComponent(fields.join(','))}`;
    const issue = parse(IssueSchema, this.#ok(await this.#ask(as, 'GET', path), this.#browseUrl(own)).body);
    if (issue.key.toUpperCase() !== own) throw new MoveRefusedError('issue_not_found');
    return issue;
  }

  async #defect(own: string, as: PersonCredential): Promise<Issue> {
    const issue = await this.#issue(own, as);
    if (this.#kind(issue) !== 'defect') throw new MoveRefusedError('not_a_defect');
    return issue;
  }

  #kind(issue: Issue): Kind | null {
    const type = NamedSchema.safeParse(issue.fields.issuetype);
    if (!type.success) return null;
    const { issueTypes, defects } = this.#config;
    if (same(type.data.name, issueTypes.slice)) return 'slice';
    if (same(type.data.name, issueTypes.task)) return 'task';
    if (defects && same(type.data.name, defects.issueType)) return 'defect';
    return null;
  }

  #isBlocked(issue: Issue): boolean {
    return this.#blocked.has(statusOf(issue).toLowerCase());
  }

  /** As the tracker reads it: the mapped stage, or the one stage a blocked status is shown at. */
  #statusStage(issue: Issue): Stage | undefined {
    const status = statusOf(issue).toLowerCase();
    return this.#stages.get(status) ?? (this.#blocked.has(status) ? this.#config.blockedStage : undefined);
  }

  /** What the workflow offers this person from where the issue is, to a status that is mapped. */
  async #transitions(own: string, as: PersonCredential): Promise<Transition[]> {
    const path = `/rest/api/3/issue/${encodeURIComponent(own)}/transitions?expand=transitions.fields`;
    const answer = this.#ok(await this.#ask(as, 'GET', path), this.#browseUrl(own));
    const listed = parse(TransitionsSchema, answer.body).transitions.slice(0, MAX_TRANSITIONS);
    const found: Transition[] = [];
    for (const entry of listed) {
      const transition = TransitionSchema.safeParse(entry);
      if (!transition.success) continue;
      // Only a status the status map names: a blocked status stands for no place in the flow.
      const stage = this.#stages.get(transition.data.to.name.toLowerCase());
      if (stage === undefined) continue;
      const fields = Object.values(transition.data.fields ?? {});
      found.push({
        id: transition.data.id,
        name: oneLine(transition.data.name, MAX_MOVE_NAME),
        toStatus: oneLine(transition.data.to.name, MAX_MOVE_NAME),
        stage,
        // Any required field counts, whether or not it has a default: what the screen would ask
        // is not ours to answer.
        needsMore:
          transition.data.hasScreen === true ||
          fields.some((field) => (field as { required?: unknown } | null)?.required === true),
      });
    }
    return found;
  }

  async #allowedPriorities(own: string, as: PersonCredential): Promise<Array<{ id: string; name: string }>> {
    const path = `/rest/api/3/issue/${encodeURIComponent(own)}/editmeta`;
    const meta = parse(EditMetaSchema, this.#ok(await this.#ask(as, 'GET', path), this.#browseUrl(own)).body);
    // No priority among what this person may edit: nothing is allowed.
    const field = AllowedSchema.safeParse(meta.fields.priority);
    if (!field.success) return [];
    const allowed: Array<{ id: string; name: string }> = [];
    for (const entry of field.data.allowedValues.slice(0, MAX_PRIORITIES)) {
      const priority = PrioritySchema.safeParse(entry);
      // A name that would not be shown as it is cannot be chosen by it.
      if (
        !priority.success ||
        priority.data.name.length < 1 ||
        priority.data.name.length > MAX_PRIORITY_NAME
      ) {
        continue;
      }
      if (oneLine(priority.data.name, MAX_PRIORITY_NAME) !== priority.data.name) continue;
      allowed.push(priority.data);
    }
    return allowed;
  }

  #now(issue: Issue, rankField?: string): IssueNow {
    const statusStage = this.#statusStage(issue);
    const setting = this.#kind(issue) === 'slice' ? this.#config.stageLabels : undefined;
    const status = oneLine(statusOf(issue), MAX_MOVE_NAME);
    return {
      key: issue.key.toUpperCase(),
      stage: statusStage === undefined ? null : refineStage(statusStage, labelsOf(issue), setting),
      status: status === '' ? null : status,
      priority: priorityOf(issue),
      rank: rankField ? rankOf(issue.fields[rankField]) : null,
    };
  }

  /** A read that worked, or the refusal its status stands for. */
  #ok(answer: Answer, url: string | null = null): Answer {
    if (answer.status === 200) return answer;
    throw this.#refused(answer.status, url);
  }

  /** A write that worked: Jira answers these with 204, and sometimes 200. */
  #done(answer: Answer, url: string | null): void {
    if (answer.status === 204 || answer.status === 200) return;
    throw this.#refused(answer.status, url);
  }

  /**
   * What a failing status means, in our words. Nothing Jira wrote is read for this: its text is
   * about its own workflow and fields, and is not ours to show.
   */
  #refused(status: number, url: string | null): Error {
    const why = `Jira answered ${status}`;
    const code: MoveRefusal | null =
      status === 401
        ? 'reconnect_needed'
        : status === 403
          ? 'not_allowed_by_jira'
          : status === 404
            ? 'issue_not_found'
            : status === 400 || status === 409 || status === 422
              ? 'jira_conflict'
              : null;
    if (code === null) return new PortUnavailableError('tracker', new Error(why));
    return new MoveRefusedError(code, { url, why });
  }

  /**
   * One request to the configured site, as the person. The address is the configured origin and a
   * path made in this file; redirects are refused, so the credential cannot be sent on elsewhere.
   */
  async #ask(
    as: PersonCredential,
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
  ): Promise<Answer> {
    let authorization: string;
    try {
      authorization = await as.authorization();
    } catch {
      // Why is not said: what a credential fails with may hold part of it.
      throw new MoveRefusedError('reconnect_needed');
    }
    if (typeof authorization !== 'string' || !AUTHORIZATION.test(authorization)) {
      throw new MoveRefusedError('reconnect_needed');
    }
    let response: Response;
    try {
      response = await this.#fetch(`${this.#config.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: authorization,
          Accept: 'application/json',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.#config.timeoutMs),
        // The person's credential goes to the configured site and nowhere else.
        redirect: 'error',
      });
    } catch (error) {
      throw new PortUnavailableError(
        'tracker',
        new Error(`Jira could not be reached: ${describeFailure(error)}`),
      );
    }
    if (response.status !== 200) {
      // Whatever came with it is not read: a failure's text is Jira's, and a success here has none.
      await response.body?.cancel().catch(() => undefined);
      return { status: response.status, body: undefined };
    }
    return { status: 200, body: await readJson(response, MAX_ANSWER_BYTES) };
  }
}

const statusOf = (issue: Issue): string => {
  const status = NamedSchema.safeParse(issue.fields.status);
  return status.success ? status.data.name.trim() : '';
};

function labelsOf(issue: Issue): string[] {
  const labels = issue.fields.labels;
  if (!Array.isArray(labels)) return [];
  return labels.slice(0, MAX_LABELS).filter((label): label is string => typeof label === 'string');
}

function priorityOf(issue: Issue): string | null {
  const priority = NamedSchema.safeParse(issue.fields.priority);
  if (!priority.success) return null;
  const name = oneLine(priority.data.name, MAX_PRIORITY_NAME);
  return name === '' ? null : name;
}

/** Our own few words on why a request failed: a status, or that Jira could not be reached. */
function whyOf(error: unknown): string | null {
  if (error instanceof MoveRefusedError) return error.why;
  if (error instanceof PortUnavailableError && error.cause instanceof Error) {
    return oneLine(error.cause.message, 200);
  }
  return null;
}
