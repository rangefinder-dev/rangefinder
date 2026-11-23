import type { TrackerProblem } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { z } from 'zod';
import type { JiraScope } from './config.js';
import { describeFailure, parseAnswer, readJson } from './http.js';

/**
 * `tracker.scope.sprints`: the list narrowed to a board's sprints that matter now. JQL can say "open
 * sprints" and cannot say "the last two closed sprints", so the board is asked for its sprints, the
 * ones in scope are chosen here, and the query names them by id.
 *
 * The agile API's shapes are written from memory of Jira Software Cloud and are NOT verified
 * against a real site: docs/jira.md, "Not yet proved", lists what is assumed.
 */

export type SprintSettings = NonNullable<JiraScope['sprints']>;
export type SprintState = 'closed' | 'active' | 'future';

const SPRINTS_PER_PAGE = 50;
/** How many pages of one listing are followed: a thousand sprints, at the size asked for. */
const MAX_SPRINT_PAGES = 20;
/** No page of fifty sprints comes near this; anything larger is not read. */
const MAX_SPRINT_BYTES = 2_000_000;
/** All the pages of one reading may take this many times the single-request timeout, as a search may. */
const READING_BUDGET = 4;
/** Sprints start and close days apart, so a reading this old is still right nearly always. */
export const SPRINTS_KEPT_MS = 5 * 60_000;
/** How many sprints `check` names; the rest are counted. */
const MAX_SPRINTS_NAMED = 30;
const MAX_SPRINT_NAME = 60;
/**
 * The most characters of names in the line that names the sprints. The CLI cuts a line of a
 * tracker's at 2,000 characters, and a cut there would lose "and N more" from the end: so the line
 * is bounded here, where what is left out can still be counted.
 */
const MAX_SPRINTS_LINE = 1_500;
const MAX_BOARD_NAME = 100;

/** One sprint as the board lists it. Only the id ever reaches a query; the name is only ever shown. */
const BoardSprintSchema = z.object({
  id: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  state: z.string().max(100),
  name: z.unknown().optional(),
  endDate: z.unknown().optional(),
  completeDate: z.unknown().optional(),
  /** The board the sprint was made on. A board also lists sprints of other boards that hold its work. */
  originBoardId: z.unknown().optional(),
});
export type BoardSprint = z.infer<typeof BoardSprintSchema>;

const SprintPageSchema = z.object({
  // Far more than is asked for: a page larger than this is not an answer to the question.
  values: z.array(BoardSprintSchema).max(1000),
  isLast: z.boolean().optional(),
});
const BoardSchema = z.object({ name: z.unknown().optional() });

export interface SprintInScope {
  id: number;
  /** As Jira gave it: untrusted, and made plain before it is shown. */
  name: string;
  state: SprintState;
  /** The board the sprint was made on, when Jira says and it is not the board asked. */
  fromBoard?: number;
}

export interface SprintScopeAnswer {
  /** The condition to add to a query that lists stories, or null when nothing can be in scope. */
  clause: string | null;
  /** Closed sprints oldest first, then active, then future. */
  sprints: SprintInScope[];
  problems: TrackerProblem[];
}

/**
 * The sprints as one list call sees them. The answer is asked for once and serves every query of
 * the call and its problems; it changes only when Jira refuses a query that names a sprint, and
 * the board is then read again, once.
 */
export interface SprintCall {
  /** Null without `tracker.scope.sprints`. */
  answer: SprintScopeAnswer | null;
  retried: boolean;
}

const stateOf = (sprint: BoardSprint): SprintState | null => {
  const state = sprint.state.toLowerCase();
  return state === 'closed' || state === 'active' || state === 'future' ? state : null;
};

/** A time as Jira gives it: text, or milliseconds since 1970 as a number. NaN when it is neither. */
function timeMs(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : Number.NaN;
  return typeof value === 'string' ? Date.parse(value) : Number.NaN;
}

/**
 * When a closed sprint ended: when it was completed, else its planned end, else never (the oldest).
 * A planned end still to come is not when a sprint that is already closed ended: it counts as
 * ended now, so that it does not sort ahead of every sprint that says when it was completed.
 */
function endedMs(sprint: BoardSprint, now: number): number {
  const completed = timeMs(sprint.completeDate);
  if (Number.isFinite(completed)) return completed;
  const planned = timeMs(sprint.endDate);
  return Number.isFinite(planned) ? Math.min(planned, now) : Number.NEGATIVE_INFINITY;
}

/** The board a sprint was made on, or null when the answer does not say. */
function originOf(sprint: BoardSprint): number | null {
  const origin = sprint.originBoardId;
  return typeof origin === 'number' && Number.isSafeInteger(origin) && origin > 0 ? origin : null;
}

export interface SprintChoice {
  /** Closed sprints oldest first, then active, then future, each by id. */
  chosen: BoardSprint[];
  /** Closed sprints left out that give no date at all: taken for the oldest, which they may not be. */
  undated: number;
}

/**
 * The sprints in scope among those a board lists: every active and future one, and the `closed`
 * closed ones that ended last. A sprint listed twice counts once, and one in a state not asked
 * about is left out.
 *
 * A board lists sprints made on other boards too, when they hold its work. The active and future
 * ones stay: that work is this board's. The last closed sprints are chosen among the board's own,
 * or another team's cadence would push this team's out. Where no sprint listed says which board it
 * was made on, there is nothing to tell them apart by, and all closed sprints are chosen among.
 */
export function chooseSprints(
  sprints: readonly BoardSprint[],
  { board, closed, now }: { board: number; closed: number; now: number },
): SprintChoice {
  const seen = new Set<number>();
  const byState: Record<SprintState, BoardSprint[]> = { closed: [], active: [], future: [] };
  for (const sprint of sprints) {
    const state = stateOf(sprint);
    if (state === null || seen.has(sprint.id)) continue;
    seen.add(sprint.id);
    byState[state].push(sprint);
  }
  const origins = sprints.some((sprint) => originOf(sprint) !== null);
  const own = origins ? byState.closed.filter((sprint) => originOf(sprint) === board) : byState.closed;
  const ended = new Map(own.map((sprint) => [sprint, endedMs(sprint, now)]));
  const when = (sprint: BoardSprint) => ended.get(sprint) ?? Number.NEGATIVE_INFINITY;
  // Ids are given out in order, so among equals the higher id is taken for the later sprint.
  own.sort((a, b) => (when(a) === when(b) ? a.id - b.id : when(a) < when(b) ? -1 : 1));
  const recent = closed > 0 ? own.slice(-closed) : [];
  // With none wanted, none was left out for want of a date.
  const undated =
    closed > 0
      ? own.slice(0, -closed).filter((sprint) => when(sprint) === Number.NEGATIVE_INFINITY).length
      : 0;
  const byId = (a: BoardSprint, b: BoardSprint) => a.id - b.id;
  return { chosen: [...recent, ...byState.active.sort(byId), ...byState.future.sort(byId)], undated };
}

/**
 * The condition for these sprints, or null when there is neither a sprint nor an alternative, and
 * so nothing that could match. Sprints are named by id and never by name: a name is Jira's text,
 * and an id that is not a positive whole number is refused here whatever let it this far.
 */
export function sprintClause(ids: readonly number[], orJql?: string): string | null {
  for (const id of ids) {
    if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) {
      throw new Error('a sprint id must be a positive whole number');
    }
  }
  const sprints = ids.length > 0 ? `sprint in (${ids.join(', ')})` : null;
  // The operator's clause stands in parentheses of its own, so nothing in it can reach outside the
  // OR. The config has already refused anything that could close them early.
  if (orJql !== undefined) return sprints === null ? `(${orJql})` : `(${sprints} OR (${orJql}))`;
  return sprints;
}

/**
 * What cannot be seen and can hide or reorder text. There is no shared helper for this that an
 * adapter can reach, so this follows the two the repo has: every format character, as the title
 * helper in the ports package drops them (U+00AD, U+061C, the zero-width and direction marks, the
 * tag block), and the joiner and blank fillers the server's audit names beside them.
 */
// U+034F is a combining mark, and stands outside the class so that it is matched on its own.
const UNSEEN = /\p{Cf}|\u034f|[\u115f\u1160\u3164\uffa0]/gu;

/** Jira's text on one line of plain text, cut to length: it is shown in a terminal. */
function plain(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const line = value
    .slice(0, max * 4)
    // Characters that reorder or hide text are dropped; control characters become a space.
    .replace(UNSEEN, '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
  if (line.length <= max) return line;
  // Never half of a pair: the cut end is shown, and a lone half is no character.
  return `${line.slice(0, max).replace(/[\ud800-\udbff]$/, '')}…`;
}

const many = (n: number, one: string, more = `${one}s`): string => `${n} ${n === 1 ? one : more}`;

export interface SprintScopeHttp {
  baseUrl: string;
  authorization: string;
  fetch: typeof fetch;
  timeoutMs: number;
  now: () => number;
}

/** One tracker's sprints in scope: read from the board, and held for a few minutes. */
export class SprintScope {
  readonly #settings: SprintSettings;
  readonly #http: SprintScopeHttp;
  #held: { reading: Promise<SprintScopeAnswer>; until: number | null } | null = null;

  constructor(settings: SprintSettings, http: SprintScopeHttp) {
    this.#settings = settings;
    this.#http = http;
  }

  /**
   * The sprints in scope and the condition that names them. Callers that ask while the board is
   * being read share that reading, and it is kept for five minutes after, so a page made of several
   * lists is made from one answer and the board is not asked on every request. A reading that
   * failed is not kept: the next caller asks again.
   */
  resolve(): Promise<SprintScopeAnswer> {
    const held = this.#held;
    if (held && (held.until === null || this.#http.now() < held.until)) return held.reading;
    const entry: { reading: Promise<SprintScopeAnswer>; until: number | null } = {
      reading: this.#read(),
      until: null,
    };
    entry.reading = entry.reading.then(
      (answer) => {
        entry.until = this.#http.now() + SPRINTS_KEPT_MS;
        return answer;
      },
      (error: unknown) => {
        if (this.#held === entry) this.#held = null;
        throw error;
      },
    );
    this.#held = entry;
    return entry.reading;
  }

  /**
   * A fresh reading for a caller whose query, naming the sprints of `stale`, Jira has just refused:
   * a sprint deleted since the board was read is still named until the held answer runs out, and
   * Jira refuses a query that names a sprint it no longer has. The held answer is dropped only if
   * it is still the stale one, so callers refused together share one new reading.
   */
  async again(stale: SprintScopeAnswer): Promise<SprintScopeAnswer> {
    const held = this.#held;
    if (held && held.until !== null && (await held.reading) === stale && this.#held === held) {
      this.#held = null;
    }
    return await this.resolve();
  }

  /**
   * For `rangefinder check`: the board, by name where Jira gives it, and the sprints in scope by
   * name and state. Every name is made plain and cut, and only so many sprints are named.
   */
  async notes(): Promise<string[]> {
    const { board, orJql } = this.#settings;
    const answer = await this.resolve();
    const name = await this.#boardName();
    const lines = [`Scope by sprints: board ${board}${name ? `, "${name}"` : ''} (tracker.scope.sprints).`];
    const named: string[] = [];
    let length = 0;
    for (const sprint of answer.sprints.slice(0, MAX_SPRINTS_NAMED)) {
      // Between double quotes, as the board's name is, so it holds none of its own.
      const name = plain(sprint.name, MAX_SPRINT_NAME).replace(/"/g, "'");
      const state =
        sprint.fromBoard === undefined ? sprint.state : `${sprint.state}, from board ${sprint.fromBoard}`;
      const text = `${name ? `"${name}"` : `sprint ${sprint.id}`} (${state})`;
      if (length + text.length > MAX_SPRINTS_LINE) break;
      named.push(text);
      length += text.length + 2;
    }
    const more = answer.sprints.length - named.length;
    lines.push(
      answer.sprints.length === 0
        ? 'No sprint is in scope.'
        : `Sprints in scope: ${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}.`,
    );
    if (orJql !== undefined) lines.push('Also in scope: whatever matches tracker.scope.sprints.orJql.');
    return lines;
  }

  /** The board's name, or '' when it cannot be had: it is only for a person to recognise the board by. */
  async #boardName(): Promise<string> {
    try {
      const body = await this.#get(`/rest/agile/1.0/board/${this.#settings.board}`);
      // It goes between double quotes, so it holds none of its own.
      return plain(parseAnswer(BoardSchema, body).name, MAX_BOARD_NAME).replace(/"/g, "'");
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      return '';
    }
  }

  async #read(): Promise<SprintScopeAnswer> {
    const { board, closed, orJql } = this.#settings;
    const deadline = this.#http.now() + this.#http.timeoutMs * READING_BUDGET;
    const problems: TrackerProblem[] = [];
    // Sprints in a state that is none of the three, by id: counted once however often listed.
    const unknown = new Set<number>();
    let open: { sprints: BoardSprint[]; cut: boolean };
    // With none wanted, the closed sprints are not asked for: an old board has hundreds.
    let ended: { sprints: BoardSprint[]; cut: boolean } = { sprints: [], cut: false };
    try {
      open = await this.#list(['active', 'future'], deadline, unknown);
      if (closed > 0) ended = await this.#list(['closed'], deadline, unknown);
    } catch (error) {
      throw unreadable(board, error);
    }
    // The two cuts have a code of their own: nothing done to the sprints or to `closed` cures them.
    if (open.cut) {
      problems.push({
        code: 'sprint_scope_cut',
        message: `Only the first ${open.sprints.length} active and future sprints of board ${board} were read: Jira has more, and work that is only in the rest is not shown.`,
      });
    }
    // Which sprints closed last cannot be told from a part of them, and Jira does not say what
    // order it lists them in. So none is chosen: old work shown as recent would be a guess.
    if (ended.cut) {
      problems.push({
        code: 'sprint_scope_cut',
        message: `Board ${board} has more closed sprints than the ${ended.sprints.length} that were read, so which of them closed last is not known and no closed sprint is in scope: work that is only in a closed sprint is not shown. Active and future sprints are not affected.`,
      });
    }
    if (unknown.size > 0) {
      problems.push({
        code: 'sprint_scope',
        message: `${many(unknown.size, 'sprint')} of board ${board} ${unknown.size === 1 ? 'is' : 'are'} in a state that is not active, future or closed, and ${unknown.size === 1 ? 'was' : 'were'} left out: work that is only there is not shown.`,
      });
    }
    const { chosen, undated } = chooseSprints([...open.sprints, ...(ended.cut ? [] : ended.sprints)], {
      board,
      closed,
      now: this.#http.now(),
    });
    if (undated > 0) {
      problems.push({
        code: 'sprint_scope',
        message: `${many(undated, 'closed sprint')} of board ${board} ${undated === 1 ? 'gives' : 'give'} no completion or end date that could be read, so ${undated === 1 ? 'it was' : 'they were'} taken for the oldest and left out of the last ${closed} closed: if one of them closed lately, work that is only in it is not shown.`,
      });
    }
    const clause = sprintClause(
      chosen.map((sprint) => sprint.id),
      orJql,
    );
    if (clause === null) {
      problems.push({
        code: 'sprint_scope',
        message: ended.cut
          ? `No slices are listed: board ${board} (tracker.scope.sprints.board) has no active or future sprint, its closed sprints could not be told apart, and only work in those sprints is in scope.`
          : `No slices are listed: board ${board} (tracker.scope.sprints.board) has no active, future or recent closed sprint, and only work in those sprints is in scope.`,
      });
    }
    const sprints = chosen.map((sprint) => {
      const origin = originOf(sprint);
      return {
        id: sprint.id,
        name: typeof sprint.name === 'string' ? sprint.name.slice(0, MAX_SPRINT_NAME * 4) : '',
        // chooseSprints keeps only the three states.
        state: stateOf(sprint) as SprintState,
        ...(origin !== null && origin !== board ? { fromBoard: origin } : {}),
      };
    });
    return { clause, sprints, problems };
  }

  /**
   * The board's sprints in these states, page by page, each once; one in a state that is none of
   * the three is noted in `unknown` and left out. `cut` when the pages allowed ran
   * out before Jira said there were no more: the sprints read are then only a part.
   */
  async #list(
    states: readonly SprintState[],
    deadline: number,
    unknown: Set<number>,
  ): Promise<{ sprints: BoardSprint[]; cut: boolean }> {
    const sprints: BoardSprint[] = [];
    const seen = new Set<number>();
    let startAt = 0;
    for (let page = 0; page < MAX_SPRINT_PAGES; page += 1) {
      if (page > 0 && this.#http.now() > deadline) {
        throw new PortUnavailableError(
          'tracker',
          new Error("Jira took too long to list the board's sprints"),
        );
      }
      const query = new URLSearchParams({
        state: states.join(','),
        startAt: String(startAt),
        maxResults: String(SPRINTS_PER_PAGE),
      });
      const body = await this.#get(`/rest/agile/1.0/board/${this.#settings.board}/sprint?${query}`);
      const result = parseAnswer(SprintPageSchema, body);
      for (const sprint of result.values) {
        // Checked again here, so that an answer looser than the question cannot bring in a sprint
        // in a state that was not asked for.
        const state = stateOf(sprint);
        if (state === null) unknown.add(sprint.id);
        if (state === null || !states.includes(state) || seen.has(sprint.id)) continue;
        seen.add(sprint.id);
        sprints.push(sprint);
      }
      // An empty page is the end too, whatever it says: there is nothing to step past.
      if (result.isLast === true || result.values.length === 0) return { sprints, cut: false };
      startAt += result.values.length;
    }
    return { sprints, cut: true };
  }

  /** One GET to the configured site and nowhere else. A failure carries the status and none of the answer. */
  async #get(path: string): Promise<unknown> {
    const { baseUrl, authorization, timeoutMs } = this.#http;
    let response: Response;
    try {
      response = await this.#http.fetch(`${baseUrl}${path}`, {
        method: 'GET',
        headers: { Authorization: authorization, Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
        // Credentials go to the configured site and nowhere else.
        redirect: 'error',
      });
    } catch (error) {
      throw new PortUnavailableError(
        'tracker',
        new Error(`Jira could not be reached: ${describeFailure(error)}`),
      );
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new PortUnavailableError('tracker', new BoardAnswer(response.status));
    }
    return await readJson(response, MAX_SPRINT_BYTES);
  }
}

/** Jira answered the board request with a failure. Its words are not kept: they are not needed to fix it. */
class BoardAnswer extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Jira answered ${status}`);
    this.status = status;
  }
}

/** The same outage, naming the setting whose board could not be read and, where the status says, why. */
function unreadable(board: number, error: unknown): unknown {
  if (!(error instanceof PortUnavailableError)) return error;
  const cause = error.cause;
  let why = cause instanceof Error ? cause.message : 'the request failed';
  if (cause instanceof BoardAnswer) {
    if (cause.status === 404) {
      why +=
        ", so no board with that id was found. The id is the number in the board's address in Jira, after /boards/";
    } else if (cause.status === 403) why += ', so the account is not allowed to see that board';
    // Believed to be how Jira answers for a board without sprints; not checked against a real site.
    else if (cause.status === 400) why += ', which it does for a board that has no sprints (a Kanban board)';
  }
  return new PortUnavailableError(
    'tracker',
    new Error(`The sprints of board ${board} (tracker.scope.sprints.board) could not be read: ${why}`),
  );
}
