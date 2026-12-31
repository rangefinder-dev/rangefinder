import {
  historySince,
  isReleased,
  MAX_HISTORY_TRANSITIONS,
  MAX_HISTORY_WEEKS,
  STAGES,
  type Stage,
  type StageHistory,
  stageIndex,
} from '@rangefinder-dev/core';
import {
  PortUnavailableError,
  type StageHistoryList,
  type StageHistoryOptions,
  type StageHistoryQuery,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { issueTypesOf, type JiraTrackerConfig, sliceIssueTypes, workKindOf } from './config.js';
import { parseAnswer } from './http.js';
import type { StoryGroupingAnswer } from './platform-stories.js';

/**
 * When stories and defects entered each stage, from Jira's own record of changes.
 *
 * What it costs Jira, at most: four searches (stories in flight, stories released in the window,
 * and the same two for defects where `tracker.defects` is set), each of no more than
 * MAX_HISTORY_ISSUES_PER_SEARCH tickets in pages of a hundred; then the changes of those tickets,
 * asked for a hundred tickets at a time and only for the status (and labels, where
 * `tracker.stageLabels` is set), following no more than MAX_CHANGELOG_PAGES pages for each
 * hundred. One reading is held for HISTORY_KEPT_MS and serves every team and every page, so
 * a ticket is never read once for each request.
 *
 * The request and answer shapes of the changes are from memory of Jira Cloud's "bulk fetch
 * changelogs" (POST /rest/api/3/changelog/bulkfetch) and are NOT verified against a real site. An
 * answer in any other shape is an outage, never a history that is quietly wrong.
 *
 * Nothing here reads or keeps who made a change.
 */

/** The most tickets one of the searches reads. Past it the most recently changed are kept, and the list says so. */
export const MAX_HISTORY_ISSUES_PER_SEARCH = 300;
/** How many tickets' changes are asked for in one request. */
export const CHANGELOG_BATCH = 100;
/** The most pages of changes followed for one batch of tickets. */
export const MAX_CHANGELOG_PAGES = 10;
/** How long a reading is held. */
export const HISTORY_KEPT_MS = 5 * 60_000;
/** The whole reading may take this many times the request timeout, and no longer. */
const HISTORY_BUDGET = 8;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_STATUS_NAME = 100;
const MAX_TEAM_NAME = 200;
const MAX_NOTES = 20;
const MAX_HELD = 4;
/** No change in a tracker is older than this: a time before it is not a time. */
const EARLIEST_TIME = Date.UTC(1990, 0, 1);

const HistoryIssueSchema = z.object({
  /** Jira's own number for the ticket: what the changes are answered by. */
  id: z.string().min(1).max(40),
  key: z.string().min(1).max(100),
  fields: z.record(z.string(), z.unknown()).default({}),
});
export type HistoryIssue = z.infer<typeof HistoryIssueSchema>;

const ChangeSchema = z.object({
  /** Believed to be milliseconds since 1970; seconds and an ISO time are read too. */
  created: z.union([z.number(), z.string().max(40)]),
  items: z
    .array(
      z.object({
        field: z.string().max(200).optional(),
        fieldId: z.string().max(200).optional(),
        /** The ids of the values, where Jira gives them: for a status, what it is matched by. */
        from: z.string().max(200).nullable().optional(),
        to: z.string().max(200).nullable().optional(),
        fromString: z.string().max(20_000).nullable().optional(),
        toString: z.string().max(20_000).nullable().optional(),
      }),
    )
    .max(1000)
    .default([]),
});
const ChangelogPageSchema = z.object({
  issueChangeLogs: z
    .array(
      z.object({
        issueId: z.union([z.string().min(1).max(40), z.number()]).transform(String),
        changeHistories: z.array(ChangeSchema).max(20_000).default([]),
      }),
    )
    .max(20_000),
  nextPageToken: z.string().min(1).max(2000).nullable().optional(),
});
type Change = z.infer<typeof ChangeSchema>;

export interface JiraHistoryDeps {
  config: JiraTrackerConfig;
  now: () => number;
  /** One request to the configured site, as the tracker makes every request. */
  request(method: 'POST', path: string, body: unknown): Promise<unknown>;
  /** The tracker's own search, page by page, bounded as every search of it is. */
  search(jql: string, fields: string[], limit: number, visit: (issue: unknown) => boolean): Promise<void>;
  /**
   * The stage a status and labels stand for, by the tracker's own rule. Labels only refine a story.
   * A blocked status has none here: being blocked is not a place in the flow.
   */
  stageOf(status: string, labels: readonly string[], kind: 'slice' | 'defect'): Stage | undefined;
  /** Whether an item of this type with these labels is something else (an incident, a toil item) and so left out. */
  leftOut?(type: string, labels: unknown): boolean;
  isIgnored(status: string): boolean;
  /** Whether a status is one of `tracker.blockedStatuses`. */
  isBlocked(status: string): boolean;
  /**
   * The names the site's statuses have now, by id, so that a change made under a former name is
   * still matched. Rejects as the tracker does; the history then goes by the names in the changes.
   */
  statusNames(): Promise<ReadonlyMap<string, string>>;
  teamOf(fields: Record<string, unknown>): string | null;
  /** The conditions `tracker.scope` adds to a list of stories, leaving its sprints out. */
  scopeClauses(): string[];
  /** What the grouping of platform stories says of each key, from the reading the boards share. */
  groupings(keys: readonly string[]): Promise<StoryGroupingAnswer>;
}

interface Reading {
  items: StageHistory[];
  notes: string[];
}

/** A history Jira sent that cannot be one: an outage, said as such, never a wrong answer and never a crash. */
function malformed(why: string): PortUnavailableError {
  return new PortUnavailableError(
    'tracker',
    new Error(`The history could not be read: Jira answered with ${why}`),
  );
}

const jqlString = (value: string): string => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const named = (value: unknown): string => text((value as { name?: unknown } | null | undefined)?.name);
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
/** A status name as it may be said in a note: one bounded line. */
const said = (status: string): string =>
  status
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    .trim()
    .slice(0, MAX_STATUS_NAME);

/** A Jira time: ISO, with an offset written with or without a colon. NaN when it is none. */
function jiraTime(value: unknown): number {
  if (typeof value !== 'string' || value.length > 40) return Number.NaN;
  return Date.parse(value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
}

/** When a change was made. A number below a hundred thousand million is taken to be seconds. */
function changeTime(created: Change['created']): number {
  if (typeof created === 'string') return jiraTime(created);
  if (!Number.isFinite(created) || created <= 0) return Number.NaN;
  return created < 1e11 ? created * 1000 : created;
}

const labelsOf = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((label): label is string => typeof label === 'string') : [];
const splitLabels = (value: string | null | undefined): string[] =>
  (value ?? '').split(/\s+/).filter(Boolean);
const compareKeys = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });

export class JiraHistory {
  readonly #deps: JiraHistoryDeps;
  #held = new Map<number, { until: number; at: number; reading: Promise<Reading> }>();

  constructor(deps: JiraHistoryDeps) {
    this.#deps = deps;
  }

  /** Drops what is held, so the next asking reads Jira again. */
  forget(): void {
    this.#held.clear();
  }

  async read(query: StageHistoryQuery, options: StageHistoryOptions): Promise<StageHistoryList> {
    const now = this.#deps.now();
    const earliest = historySince(new Date(now), MAX_HISTORY_WEEKS).getTime();
    const asked = options.since.getTime();
    const since = Number.isFinite(asked) ? Math.min(now, Math.max(asked, earliest)) : earliest;
    // Jira is asked in whole days, so that is what a reading is held by.
    const days = Math.max(1, Math.ceil((now - since) / DAY_MS));
    const held = this.#held.get(days);
    let reading = held && now < held.until ? held.reading : null;
    // When the reading answered with was made: now, unless it is one held from before.
    const readAt = reading && held ? held.at : now;
    if (!reading) {
      reading = this.#read(days);
      const entry = { until: now + HISTORY_KEPT_MS, at: now, reading };
      if (this.#held.size >= MAX_HELD) this.#held.clear();
      this.#held.set(days, entry);
      // A failure is never held: the next asking tries again.
      reading.catch(() => {
        if (this.#held.get(days) === entry) this.#held.delete(days);
      });
    }
    const { items, notes } = await reading;
    return {
      items: structuredClone(
        query.owningTeam === undefined ? items : items.filter((item) => item.owningTeam === query.owningTeam),
      ),
      since: new Date(since).toISOString(),
      notes: [...notes],
      defectsRead: this.#deps.config.defects !== undefined,
      readAt: new Date(readAt).toISOString(),
      heldForMs: HISTORY_KEPT_MS,
    };
  }

  async #read(days: number): Promise<Reading> {
    const { config, now } = this.#deps;
    const deadline = now() + config.timeoutMs * HISTORY_BUDGET;
    const notes: string[] = [];
    const note = (words: string): void => {
      if (notes.length < MAX_NOTES && !notes.includes(words)) notes.push(words);
    };
    const released = Object.entries(config.statusMap)
      .filter(([, stage]) => isReleased(stage))
      .map(([name]) => jqlString(name));
    const fields = ['status', 'issuetype', 'created', 'updated', 'labels'];
    if (config.owningTeamField) fields.push(config.owningTeamField);

    const found = new Map<string, { issue: HistoryIssue; kind: 'slice' | 'defect' }>();
    // Which of the tickets read as slices is a spike or enabling work: said at the end, on its history.
    const work = new Map<string, 'spike' | 'enabling'>();
    const list = async (kind: 'slice' | 'defect', type: string, what: string): Promise<void> => {
      const own = [`project = ${jqlString(config.projectKey)}`, `issuetype = ${jqlString(type)}`];
      // Whatever narrows the stories narrows their history, except sprints; nothing narrows defects.
      const scope = kind === 'slice' ? this.#deps.scopeClauses() : [];
      const notIn = [...released, ...config.ignoreStatuses.map(jqlString)];
      const searches: Array<{ clauses: string[]; words: string }> = [
        {
          clauses: notIn.length > 0 ? [`status NOT IN (${notIn.join(', ')})`] : [],
          words: `${what} in flight`,
        },
      ];
      if (released.length > 0) {
        searches.push({
          clauses: [`status IN (${released.join(', ')})`, `updated >= "-${days}d"`],
          words: `released ${what} changed in the window`,
        });
      }
      for (const { clauses, words } of searches) {
        let looked = 0;
        let beyond = false;
        await this.#deps.search(
          `${[...own, ...clauses, ...scope].join(' AND ')} ORDER BY updated DESC, key ASC`,
          fields,
          // One past the cap, and that one only counted: it is how "exactly the cap" is told from "more".
          MAX_HISTORY_ISSUES_PER_SEARCH + 1,
          (raw) => {
            if (looked >= MAX_HISTORY_ISSUES_PER_SEARCH) {
              beyond = true;
              return false;
            }
            looked += 1;
            const issue = parseAnswer(HistoryIssueSchema, raw);
            // Checked again here: an answer looser than the question lists nothing it should not.
            const key = issue.key.toUpperCase();
            if (!key.startsWith(`${config.projectKey.toUpperCase()}-`)) return true;
            if (named(issue.fields.issuetype).toLowerCase() !== type.toLowerCase()) return true;
            if ((issue.fields.issuetype as { subtask?: unknown } | undefined)?.subtask === true) return true;
            // An incident or a toil item is that and nothing else: no slice's history and no defect's.
            if (this.#deps.leftOut?.(named(issue.fields.issuetype), issue.fields.labels)) return true;
            // A spike or enabling work says so, by its type or a label, so that a report counts it apart.
            const said =
              kind === 'slice'
                ? workKindOf(config, named(issue.fields.issuetype), issue.fields.labels)
                : undefined;
            if (said && !found.has(key)) work.set(key, said);
            if (!found.has(key)) found.set(key, { issue: { ...issue, key }, kind });
            return true;
          },
        );
        if (beyond) {
          note(
            `Only the ${MAX_HISTORY_ISSUES_PER_SEARCH} ${words} most recently changed were read: there are more, and the rest are not in the history.`,
          );
        }
        if (now() > deadline) throw tookTooLong();
      }
    };
    await list('slice', issueTypesOf(config).slice, 'stories');
    // Work of a type of its own (a spike, enabling work) is read as the stories are, under the same scope.
    for (const type of sliceIssueTypes(config).slice(1))
      await list('slice', type, `issues of the type ${type}`);
    if (config.defects) await list('defect', config.defects.issueType, 'defects');

    // --- the changes, a hundred tickets at a time ---
    const all = [...found.values()];
    const byId = new Map(all.map((one) => [one.issue.id, one]));
    const changes = new Map<string, Change[]>();
    let unread = 0;
    const fieldIds = config.stageLabels ? ['status', 'labels'] : ['status'];
    for (let from = 0; from < all.length; from += CHANGELOG_BATCH) {
      const batch = all.slice(from, from + CHANGELOG_BATCH);
      const got = new Map<string, Change[]>();
      let token: string | undefined;
      let whole = false;
      for (let page = 0; page < MAX_CHANGELOG_PAGES; page += 1) {
        if (now() > deadline) throw tookTooLong();
        const body = await this.#deps.request('POST', '/rest/api/3/changelog/bulkfetch', {
          issueIdsOrKeys: batch.map((one) => one.issue.id),
          fieldIds,
          maxResults: 1000,
          ...(token ? { nextPageToken: token } : {}),
        });
        const answer = parseAnswer(ChangelogPageSchema, body);
        for (const log of answer.issueChangeLogs) {
          // Changes of a ticket that was not asked about are passed over.
          if (!byId.has(log.issueId)) continue;
          got.set(log.issueId, [...(got.get(log.issueId) ?? []), ...log.changeHistories]);
        }
        if (!answer.nextPageToken) {
          whole = true;
          break;
        }
        token = answer.nextPageToken;
      }
      // Changes that were not read to their end could be missing a move: none of the batch is used.
      if (!whole) {
        unread += batch.length;
        for (const one of batch) found.delete(one.issue.key);
        continue;
      }
      for (const [id, list_] of got) changes.set(id, list_);
    }
    if (unread > 0) {
      note(
        `${plural(unread, 'ticket is', 'tickets are')} left out: their changes ran to more pages than are followed (${MAX_CHANGELOG_PAGES} for each ${CHANGELOG_BATCH} tickets).`,
      );
    }

    // --- each ticket's history ---
    let names: ReadonlyMap<string, string> = new Map();
    try {
      names = await this.#deps.statusNames();
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      note(
        "The site's list of statuses could not be read, so a status in the history is matched by the name it had when the change was made: one renamed since may not be mapped.",
      );
    }
    const latest = now() + 2 * DAY_MS;
    const past = new Map<string, number>();
    const standing = new Map<string, number>();
    const histories = new Map<string, StageHistory>();
    for (const { issue, kind } of found.values()) {
      const made = this.#history(issue, kind, changes.get(issue.id) ?? [], names, latest);
      if ('standing' in made) {
        standing.set(made.standing, (standing.get(made.standing) ?? 0) + 1);
        continue;
      }
      histories.set(issue.key, made.history);
      if (made.past !== null) past.set(made.past, (past.get(made.past) ?? 0) + 1);
    }
    const why = (status: string): string =>
      this.#deps.isIgnored(status)
        ? 'a status in tracker.ignoreStatuses'
        : 'a status that is not mapped to a stage in tracker.statusMap';
    const byName = ([a]: [string, number], [b]: [string, number]): number => (a < b ? -1 : 1);
    for (const [status, count] of [...standing].sort(byName)) {
      note(
        `${plural(count, 'ticket stands', 'tickets stand')} in "${said(status)}", ${why(status)}, and ${count === 1 ? 'is' : 'are'} left out of the history.`,
      );
    }
    for (const [status, count] of [...past].sort(byName)) {
      note(
        `${plural(count, 'ticket has in its past', 'tickets have in their past')} "${said(status)}", ${why(status)}: ${count === 1 ? 'it is' : 'they are'} counted only from the first stage that is known after it, so ${count === 1 ? 'its' : 'their'} earlier time is missing from cycle time, throughput and work in progress.`,
      );
    }

    const items = config.platformStories ? await this.#grouped(histories, note) : [...histories.values()];
    items.sort((a, b) => compareKeys(a.key, b.key));
    // Counted apart from slices by whatever reads the history: the kind says which it is.
    for (const item of items) {
      const said = work.get(item.key);
      if (said && item.kind === 'slice') item.kind = said;
    }
    return { items, notes };
  }

  /**
   * One ticket's history. A status is matched by its id where the change gives one, so one renamed
   * since is still mapped. A blocked status is not a stage: the ticket keeps the stage it had, and
   * the spell is recorded. A status with no stage is never guessed: where the ticket stands in one
   * it is left out (`standing`); where one is in its past, the record starts from the first stage
   * known after it, marked as one whose beginning is not known (`past` names the status).
   */
  #history(
    issue: HistoryIssue,
    kind: 'slice' | 'defect',
    raw: readonly Change[],
    names: ReadonlyMap<string, string>,
    latest: number,
  ): { history: StageHistory; past: string | null } | { standing: string } {
    const { stageOf, isIgnored, isBlocked, teamOf, config } = this.#deps;
    const sane = (at: number): boolean => Number.isFinite(at) && at >= EARLIEST_TIME && at <= latest;
    const moves = raw
      .map((change, index) => ({ at: changeTime(change.created), items: change.items, index }))
      .sort((a, b) => a.at - b.at || a.index - b.index);
    if (moves.some((move) => !sane(move.at))) throw malformed('a change time that could not be one');
    type Item = (typeof moves)[number]['items'][number];
    const is = (item: Item, field: string): boolean =>
      (item.fieldId ?? item.field ?? '').toLowerCase() === field;
    /** The status a change names, by the name its id has now where it gives an id. */
    const statusOf = (id: string | null | undefined, name: string | null | undefined): string =>
      (id ? names.get(id) : undefined) ?? name ?? '';
    const nowStatus = named(issue.fields.status);
    const nowLabels = labelsOf(issue.fields.labels);
    // Where it began: what the first change says it was changed from, or, with no change, where it is.
    const firstStatus = moves.flatMap((move) => move.items).find((item) => is(item, 'status'));
    const firstLabels = moves.flatMap((move) => move.items).find((item) => is(item, 'labels'));
    let status = firstStatus ? statusOf(firstStatus.from, firstStatus.fromString) : nowStatus;
    let labels = firstLabels ? splitLabels(firstLabels.fromString) : nowLabels;
    const created = jiraTime(issue.fields.created);
    const updated = jiraTime(issue.fields.updated);
    // A time that is there and cannot be read is not a time to guess round.
    if (issue.fields.created !== undefined && issue.fields.created !== null && !sane(created)) {
      throw malformed('a ticket whose time of creation could not be one');
    }
    let steps: Array<{ stage: Stage; at: number }> = [];
    let spells: Array<{ from: number; to: number | null }> = [];
    let blockedSince: number | null = null;
    let past: string | null = null;
    let known = true;
    const stand = (at: number): void => {
      if (isBlocked(status)) {
        blockedSince ??= at;
        // Blocked with nothing before it to keep: it stands where the config says a blocked ticket stands.
        if (steps.length === 0) steps.push({ stage: config.blockedStage, at });
        known = true;
        return;
      }
      if (blockedSince !== null) {
        spells.push({ from: blockedSince, to: at });
        blockedSince = null;
      }
      const stage = isIgnored(status) ? undefined : stageOf(status, labels, kind);
      if (!stage) {
        // Nothing before this can be trusted to be whole: the record starts again after it.
        past ??= status;
        steps = [];
        spells = [];
        known = false;
        return;
      }
      known = true;
      if (steps.at(-1)?.stage !== stage) steps.push({ stage, at });
    };
    const began = Number.isFinite(created) ? created : (moves[0]?.at ?? updated);
    if (!sane(began)) throw malformed('a ticket with no time that could be one');
    stand(began);
    for (const move of moves) {
      for (const item of move.items) {
        if (is(item, 'status')) status = statusOf(item.to, item.toString);
        else if (is(item, 'labels')) labels = splitLabels(item.toString);
      }
      // Never before what it follows: a history is in order of time.
      stand(Math.max(move.at, steps.at(-1)?.at ?? move.at));
    }
    // Where it stands now has the last word: if the changes do not end there, that is its latest move.
    if (status.toLowerCase() !== nowStatus.toLowerCase()) {
      status = nowStatus;
      labels = nowLabels;
      const at = sane(updated) ? updated : (steps.at(-1)?.at ?? began);
      stand(Math.max(at, steps.at(-1)?.at ?? at));
    }
    if (!known || steps.length === 0) return { standing: status };
    if (blockedSince !== null) spells.push({ from: blockedSince, to: null });
    const cut = steps.length > MAX_HISTORY_TRANSITIONS;
    const team = teamOf(issue.fields);
    const time = (at: number): string => new Date(at).toISOString();
    return {
      past,
      history: {
        key: issue.key,
        kind,
        owningTeam: team !== null && team.length <= MAX_TEAM_NAME ? team : null,
        transitions: steps
          .slice(-MAX_HISTORY_TRANSITIONS)
          .map((step) => ({ stage: step.stage, at: time(step.at) })),
        // Only where some status means blocked: otherwise whether it was blocked is not known.
        ...(config.blockedStatuses.length > 0
          ? {
              blocked: spells
                .slice(-MAX_HISTORY_TRANSITIONS)
                .map((spell) => ({ from: time(spell.from), to: spell.to === null ? null : time(spell.to) })),
            }
          : {}),
        ...(cut || past !== null || !Number.isFinite(created) ? { partial: true } : {}),
      },
    };
  }

  /**
   * Where stories for the same piece of work are shown as one slice, their histories become one:
   * the slice stands, at every moment, where the least advanced of its stories then stood (the rule
   * the boards show it by), and `firstEntered` says when the first of them reached each stage.
   */
  async #grouped(
    histories: Map<string, StageHistory>,
    note: (words: string) => void,
  ): Promise<StageHistory[]> {
    const stories = [...histories.values()].filter((item) => item.kind === 'slice').map((item) => item.key);
    const answer = await this.#deps.groupings(stories);
    const out: StageHistory[] = [...histories.values()].filter((item) => item.kind === 'defect');
    const leftOut = new Set<string>();
    let unknown = false;
    for (const [index, key] of stories.entries()) {
      const grouping = answer.groupings[index];
      const own = histories.get(key);
      if (!own) continue;
      if (!grouping || grouping.kind === 'single') {
        out.push(own);
      } else if (grouping.kind === 'member') {
        // Shown under its slice. If the slice's lead story was not read, the slice cannot be made.
        if (!histories.has(grouping.slice)) leftOut.add(grouping.slice);
      } else if (grouping.kind !== 'group') {
        unknown = true;
        out.push(own);
      } else {
        const members = grouping.members.flatMap((member) => histories.get(member.key) ?? []);
        if (members.length < grouping.members.length) leftOut.add(grouping.slice);
        else out.push(joined(grouping.slice, own.owningTeam, members));
      }
    }
    if (leftOut.size > 0) {
      note(
        `${plural(leftOut.size, 'slice shown from several stories is', 'slices shown from several stories are')} left out: not every story of ${leftOut.size === 1 ? 'it' : 'them'} could be read (one was released before the window, or is in a status with no stage).`,
      );
    }
    if (unknown) {
      note(
        'Which stories are shown together as one slice could not be read just now, so some stories are in the history one by one.',
      );
    }
    return out;
  }
}

/** The history of a slice shown from several stories. */
function joined(key: string, owningTeam: string | null, members: readonly StageHistory[]): StageHistory {
  const events = members
    .flatMap((member, who) =>
      member.transitions.map((step, index) => ({ who, stage: step.stage, at: Date.parse(step.at), index })),
    )
    .sort((a, b) => a.at - b.at || a.who - b.who || a.index - b.index);
  const standing: Array<Stage | null> = members.map(() => null);
  const transitions: StageHistory['transitions'] = [];
  const firstEntered: Partial<Record<Stage, string>> = {};
  for (const event of events) {
    // A story appearing beside others that are already under way: the slice was not sent back.
    const joins = event.index === 0 && standing.some((stage) => stage !== null);
    standing[event.who] = event.stage;
    const at = new Date(event.at).toISOString();
    firstEntered[event.stage] ??= at;
    let least: Stage | null = null;
    for (const stage of standing) {
      if (stage !== null && (least === null || stageIndex(stage) < stageIndex(least))) least = stage;
    }
    const before = transitions.at(-1)?.stage;
    if (least === null || before === least) continue;
    const back = before !== undefined && stageIndex(least) < stageIndex(before);
    transitions.push({ stage: least, at, ...(joins && back ? { joined: true as const } : {}) });
  }
  const cut = transitions.length > MAX_HISTORY_TRANSITIONS;
  return {
    key,
    kind: 'slice',
    owningTeam,
    transitions: transitions.slice(-MAX_HISTORY_TRANSITIONS),
    // In board order, so that the same stories always make the same record.
    firstEntered: Object.fromEntries(
      STAGES.flatMap((stage) => (firstEntered[stage] ? [[stage, firstEntered[stage]]] : [])),
    ),
    ...(cut || members.some((member) => member.partial) ? { partial: true } : {}),
  };
}

function tookTooLong(): PortUnavailableError {
  return new PortUnavailableError('tracker', new Error('Jira took too long to give the history'));
}
