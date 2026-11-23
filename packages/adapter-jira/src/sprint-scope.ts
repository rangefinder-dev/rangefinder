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
const MAX_SPRINT_NAME = 80;
const MAX_BOARD_NAME = 100;

/** One sprint as the board lists it. Only the id ever reaches a query; the name is only ever shown. */
const BoardSprintSchema = z.object({
  id: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  state: z.string().max(100),
  name: z.unknown().optional(),
  endDate: z.unknown().optional(),
  completeDate: z.unknown().optional(),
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
}

export interface SprintScopeAnswer {
  /** The condition to add to a query that lists stories, or null when nothing can be in scope. */
  clause: string | null;
  /** Closed sprints oldest first, then active, then future. */
  sprints: SprintInScope[];
  problems: TrackerProblem[];
}

const stateOf = (sprint: BoardSprint): SprintState | null => {
  const state = sprint.state.toLowerCase();
  return state === 'closed' || state === 'active' || state === 'future' ? state : null;
};

/** When a closed sprint ended: when it was completed, else its planned end, else never (the oldest). */
function endedMs(sprint: BoardSprint): number {
  for (const value of [sprint.completeDate, sprint.endDate]) {
    const time = typeof value === 'string' ? Date.parse(value) : Number.NaN;
    if (Number.isFinite(time)) return time;
  }
  return Number.NEGATIVE_INFINITY;
}

const olderFirst = (a: BoardSprint, b: BoardSprint): number => {
  const [x, y] = [endedMs(a), endedMs(b)];
  // Ids are given out in order, so among equals the higher id is taken for the later sprint.
  return x === y ? a.id - b.id : x < y ? -1 : 1;
};

/**
 * The sprints in scope among those a board lists: every active and future one, and the `closed`
 * closed ones that ended last. Closed sprints come first, oldest first, then active, then future,
 * each by id. A sprint listed twice counts once, and one in a state not asked about is left out.
 */
export function chooseSprints(sprints: readonly BoardSprint[], closed: number): BoardSprint[] {
  const seen = new Set<number>();
  const byState: Record<SprintState, BoardSprint[]> = { closed: [], active: [], future: [] };
  for (const sprint of sprints) {
    const state = stateOf(sprint);
    if (state === null || seen.has(sprint.id)) continue;
    seen.add(sprint.id);
    byState[state].push(sprint);
  }
  const recent = closed > 0 ? byState.closed.sort(olderFirst).slice(-closed) : [];
  const byId = (a: BoardSprint, b: BoardSprint) => a.id - b.id;
  return [...recent, ...byState.active.sort(byId), ...byState.future.sort(byId)];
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

/** Jira's text on one line of plain text, cut to length: it is shown in a terminal. */
function plain(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const line = value
    .slice(0, max * 4)
    // Characters that reorder or hide text are dropped; control characters become a space.
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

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
   * For `rangefinder check`: the board, by name where Jira gives it, and the sprints in scope by
   * name and state. Every name is made plain and cut, and only so many sprints are named.
   */
  async notes(): Promise<string[]> {
    const { board, orJql } = this.#settings;
    const answer = await this.resolve();
    const name = await this.#boardName();
    const lines = [`Scope by sprints: board ${board}${name ? `, "${name}"` : ''} (tracker.scope.sprints).`];
    const named = answer.sprints
      .slice(0, MAX_SPRINTS_NAMED)
      .map((sprint) => `${plain(sprint.name, MAX_SPRINT_NAME) || `sprint ${sprint.id}`} (${sprint.state})`);
    const more = answer.sprints.length - named.length;
    lines.push(
      named.length === 0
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
    let open: { sprints: BoardSprint[]; cut: boolean };
    // With none wanted, the closed sprints are not asked for: an old board has hundreds.
    let ended: { sprints: BoardSprint[]; cut: boolean } = { sprints: [], cut: false };
    try {
      open = await this.#list(['active', 'future'], deadline);
      if (closed > 0) ended = await this.#list(['closed'], deadline);
    } catch (error) {
      throw unreadable(board, error);
    }
    if (open.cut) {
      problems.push({
        code: 'sprint_scope',
        message: `Only the first ${open.sprints.length} active and future sprints of board ${board} were read: Jira has more, and work that is only in the rest is not shown.`,
      });
    }
    // Which sprints closed last cannot be told from a part of them, and Jira does not say what
    // order it lists them in. So none is chosen: old work shown as recent would be a guess.
    if (ended.cut) {
      problems.push({
        code: 'sprint_scope',
        message: `Board ${board} has more closed sprints than the ${ended.sprints.length} that were read, so which of them closed last is not known and no closed sprint is in scope: work that is only in a closed sprint is not shown. Active and future sprints are not affected.`,
      });
    }
    const chosen = chooseSprints([...open.sprints, ...(ended.cut ? [] : ended.sprints)], closed);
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
    const sprints = chosen.map((sprint) => ({
      id: sprint.id,
      name: typeof sprint.name === 'string' ? sprint.name.slice(0, MAX_SPRINT_NAME * 4) : '',
      // chooseSprints keeps only the three states.
      state: stateOf(sprint) as SprintState,
    }));
    return { clause, sprints, problems };
  }

  /**
   * The board's sprints in these states, page by page, each once. `cut` when the pages allowed ran
   * out before Jira said there were no more: the sprints read are then only a part.
   */
  async #list(
    states: readonly SprintState[],
    deadline: number,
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
