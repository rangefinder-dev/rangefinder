import { stageLabel } from '@rangefinder-dev/board-summary';
import { type Deps, movesOf, releaseSettings } from '@rangefinder-dev/compose';
import {
  type CapitalisationResponse,
  CapitalisationResponseSchema,
  type CheckpointResponse,
  CheckpointResponseSchema,
  capitalisation,
  checkpointView,
  compareRank,
  DEFAULT_HISTORY_WEEKS,
  type Defect,
  type DoraMeasure,
  doraMeasures,
  FLAG_NOTE_MARKER,
  type FlowColumnNow,
  type FlowMeasures,
  type FlowResponse,
  FlowResponseSchema,
  type Forecast,
  flagState,
  flowMeasures,
  forecast,
  fortnightView,
  historyWindow,
  isReleased,
  MAX_HISTORY_ITEMS,
  MAX_HISTORY_WEEKS,
  passedOverView,
  type ReleaseDecision,
  type ReleaseVersion,
  type Report,
  type ReportResponse,
  ReportSchema,
  type RitualsResponse,
  RitualsResponseSchema,
  type Rung,
  reportPeriod,
  type Slice,
  type SpecDecision,
  type SpecQuestion,
  type StageHistory,
  StageHistorySchema,
  stageIndex,
  undecidedByWeek,
} from '@rangefinder-dev/core';
import {
  type NoteReader,
  notesOnce,
  PortUnavailableError,
  readsDeployments,
  tenantConsole,
} from '@rangefinder-dev/ports';
import { RELEASE_DECISION_MARKER, readDecisions } from '@rangefinder-dev/release';
import { buildReport, type ReportBlocked, type ReportInput } from '@rangefinder-dev/reporting';
import { readSpecification, SPEC_LOG_MARKER, SPEC_MARKER } from '@rangefinder-dev/specify';
import { z } from 'zod';
import { buildBoard } from './board.js';
import { gateComments } from './gates.js';
import { DECISION_MARKER, EXPECTATION_MARKER, readDecisionNote } from './learn.js';
import { compareSliceKeys, inBatches, listTeams } from './slices.js';
import { toilByWeek } from './toil.js';

/**
 * Flow measures and the five-part report (docs/reporting.md): what is read for them, and how
 * often. Everything here reads. Nothing is asked of a model and nothing is written anywhere:
 * every sentence of the report is made by a rule in `@rangefinder-dev/reporting`.
 *
 * The rule this file keeps: nothing is said with confidence unless what is behind it was read.
 * A team no ticket names, a history that holds nothing of a team, a tracker that reads no
 * defects, a period that begins before the history read: each is said, never papered over.
 *
 * What it costs the tracker, at most, once in REPORTING_KEPT_MS for each team looked at and
 * whatever period is asked for: the names of the teams; one reading of the history (bounded and
 * held by the tracker itself); the Team board's own reading for the counts against limits; one
 * list of slices with those released in the window; one list of defects. For a report, and then
 * once for each ticket, feature and release in those five minutes however many periods are asked
 * for: the notes of at most MAX_REPORT_TICKET_READS tickets for one report, a feature for each of
 * at most MAX_FEATURE_READS, the list of releases, and the tickets of at most MAX_DUE_RELEASES.
 */

/** How long a team's readings are held before the tracker is asked again. */
export const REPORTING_KEPT_MS = 5 * 60_000;
/** The most tickets whose notes are read for one report: those nearest to release first. */
export const MAX_REPORT_TICKET_READS = 40;
/** The most releases looked at for a decision not yet recorded: the soonest first. */
export const MAX_DUE_RELEASES = 5;
/** A release is "due in the period ahead" when its date is within this many days after the report's end. */
export const DUE_AHEAD_DAYS = 14;
/** How many slices the forecast is given for. */
export const FORECAST_SLICES = 10;
/** How many reports one person may have built in REPORTING_KEPT_MS. One already built is read freely. */
export const REPORT_BUDGET = 120;
const MAX_FEATURE_READS = 10;
const READS_AT_ONCE = 4;
/** How many readings of each kind are held. Past it the oldest is let go: never all of them. */
const MAX_HELD = 500;
const MAX_PEOPLE = 5000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ReportingOptions {
  /** The clock what is held is held by. Tests pass one. */
  now?: (() => number) | undefined;
  /** How long a reading is held. Tests pass their own; 0 holds nothing. */
  keptMs?: number | undefined;
  /** How many readings of each kind are held. Tests pass a small one. */
  maxHeld?: number | undefined;
  /** How many reports one person may have built in the time a reading is held. */
  budget?: number | undefined;
  /** What makes the report from what was read. Tests pass one that makes a report that does not fit. */
  build?: ((input: ReportInput) => Report) | undefined;
  logError?: ((error: unknown) => void) | undefined;
}

/** A request that cannot be answered as asked, said in a word. */
export class ReportingRequestError extends Error {
  constructor(
    readonly code: 'bad_period' | 'too_many_reports' | 'report_invalid',
    readonly status: 400 | 429 | 500,
  ) {
    super(code);
    this.name = 'ReportingRequestError';
  }
}

type ReportingDeps = Pick<Deps, 'tracker' | 'config' | 'clock'> &
  Pick<Partial<Deps>, 'releases' | 'flags' | 'deployments'>;

/** What both the measures and the report start from, read once for a team. */
interface Base {
  now: Date;
  /** The start of the window the history was read for. */
  since: Date;
  /** The day a person set for the history to begin (`reporting.historyFrom`), or null. */
  historyFrom: string | null;
  /** Set when nothing is known for the team: why. Nothing else was then read, or nothing of it is used. */
  unknown: string | null;
  history: StageHistory[] | null;
  defectsRead: boolean;
  flow: FlowMeasures | null;
  columns: FlowColumnNow[] | null;
  blocked: ReportBlocked[];
  blockedMore: number;
  /** The slices in flight and those released in the window, or null when they could not be listed. */
  slices: Slice[] | null;
  defects: Defect[];
  forecast: Forecast | null;
  queue: Slice[];
  queueMore: number;
  dora: DoraMeasure[];
  /** What makes the figures less than whole: said beside them. */
  caveats: string[];
  missing: string[];
}

/** What one ticket's notes say, read once for its specification, its release decisions and its flag. */
interface TicketNotes {
  spec: { openQuestions: SpecQuestion[]; decisions: SpecDecision[] } | 'unreadable' | null;
  decisions: ReleaseDecision[] | 'unreadable';
  rung: Rung | null | 'unreadable';
  /** With the release module on: whether a Learn decision is kept, and when the earliest still kept was made. */
  learn: { decidedAt: number | null } | 'unreadable' | null;
}

const HISTORY_MISSING =
  'The history of the tracker could not be read, so the flow measures, the forecast and what was delivered are not known. Run `rangefinder check` for the cause.';
const NO_HISTORY =
  'This tracker gives no history of changes, so the flow measures, the forecast and what was delivered are not known.';
const HistoryItemsSchema = z.array(StageHistorySchema).max(MAX_HISTORY_ITEMS);
const day = (at: Date): string => at.toISOString().slice(0, 10);
const plain = (name: string): string => name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').slice(0, 100);

/** Readings held for a time, each by a key. Past its size the oldest is let go, and only that one. */
class Held<T> {
  readonly #entries = new Map<string, { until: number; value: Promise<T> }>();
  readonly #keptMs: number;
  readonly #now: () => number;
  readonly #max: number;

  constructor(keptMs: number, now: () => number, max: number) {
    this.#keptMs = keptMs;
    this.#now = now;
    this.#max = max;
  }

  get(key: string, make: () => Promise<T>): Promise<T> {
    if (this.#keptMs <= 0) return make();
    const now = this.#now();
    const known = this.#entries.get(key);
    if (known && now < known.until) return known.value;
    const value = make();
    const entry = { until: now + this.#keptMs, value };
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    while (this.#entries.size > this.#max) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
    // A failure is never held: the next asking reads again.
    value.catch(() => {
      if (this.#entries.get(key) === entry) this.#entries.delete(key);
    });
    return value;
  }

  has(key: string): boolean {
    const known = this.#entries.get(key);
    return known !== undefined && this.#keptMs > 0 && this.#now() < known.until;
  }
}

/** Everything held for one tracker. */
interface Holds {
  teams: Held<string[]>;
  base: Held<Base>;
  report: Held<ReportResponse>;
  notes: Held<TicketNotes>;
  features: Held<string | null>;
  versions: Held<ReleaseVersion[]>;
  tickets: Held<{ slices: string[]; cut: boolean } | null>;
  /** The history read for a checkpoint that reaches back further than the page does, by team and its first day. */
  checkpointHistory: Held<{ history: StageHistory[] | null; since: Date; missing: string[] }>;
  /** The history and slices of every team, for what a team's page cannot see of its own. */
  everyone: Held<{ history: StageHistory[] | null; slices: Slice[] | null; missing: string[] }>;
}

export class Reporting {
  readonly #now: () => number;
  readonly #keptMs: number;
  readonly #maxHeld: number;
  readonly #budget: number;
  readonly #build: (input: ReportInput) => Report;
  readonly #logError: (error: unknown) => void;
  /** By the tracker in use, so that a change of settings never answers from another tracker's reading. */
  #held = new WeakMap<object, Holds>();
  /** When each person last had a report built, to hold them to the budget. */
  readonly #built = new Map<string, number[]>();

  constructor(options: ReportingOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#keptMs = options.keptMs ?? REPORTING_KEPT_MS;
    this.#maxHeld = options.maxHeld ?? MAX_HELD;
    this.#budget = options.budget ?? REPORT_BUDGET;
    this.#build = options.build ?? buildReport;
    this.#logError = options.logError ?? ((error: unknown) => tenantConsole.error(error));
  }

  /**
   * Lets go of everything held: called when something was recorded or moved from the app, so that
   * a report never goes on saying what is no longer so.
   */
  forget(): void {
    this.#held = new WeakMap();
  }

  #holds(tracker: object): Holds {
    let holds = this.#held.get(tracker);
    if (!holds) {
      const held = <T>(): Held<T> => new Held<T>(this.#keptMs, this.#now, this.#maxHeld);
      holds = {
        teams: held(),
        base: held(),
        report: held(),
        notes: held(),
        features: held(),
        versions: held(),
        tickets: held(),
        everyone: held(),
        checkpointHistory: held(),
      };
      this.#held.set(tracker, holds);
    }
    return holds;
  }

  /** The flow measures for one team, or for every team when `team` is null. */
  async flow(deps: ReportingDeps, team: string | null): Promise<FlowResponse> {
    const base = await this.#base(deps, team);
    const response: FlowResponse = {
      team: team === null ? null : team.slice(0, 200),
      generatedAt: base.now.toISOString(),
      ...(base.historyFrom === null ? {} : { historyFrom: base.historyFrom }),
      flow: base.flow,
      columns: base.columns,
      countBy: deps.config.board.countBy,
      dora: base.dora,
      forecast: base.forecast,
      queue: base.queue.map((slice) => ({
        key: slice.key.slice(0, 100),
        title: slice.title.slice(0, 300),
        stage: slice.stage,
        url: slice.url,
      })),
      notes: bounded(base.caveats),
      missing: bounded(base.missing),
    };
    return this.#checked(FlowResponseSchema, response, 'the measures');
  }

  /**
   * Where the days in progress went, by slice, feature and kind of work: made from the history the
   * measures already read, so it costs the tracker nothing more. Advice only, never by person.
   */
  async capitalisation(deps: ReportingDeps, team: string | null): Promise<CapitalisationResponse> {
    const base = await this.#base(deps, team);
    const window = historyWindow(
      base.now,
      deps.config.reporting?.weeks ?? DEFAULT_HISTORY_WEEKS,
      base.historyFrom,
    );
    const features = new Map<string, string | null>();
    for (const slice of base.slices ?? []) features.set(slice.key, slice.featureKey);
    const from = window.from !== null && window.from > base.since ? window.from : base.since;
    return this.#checked(
      CapitalisationResponseSchema,
      {
        team: team === null ? null : team.slice(0, 200),
        generatedAt: base.now.toISOString(),
        capitalisation:
          base.unknown !== null || base.history === null
            ? null
            : capitalisation({
                history: base.history,
                featureOf: (key) => features.get(key),
                from,
                to: base.now,
              }),
        missing: bounded(base.missing),
      },
      'the capitalisation report',
    );
  }

  /**
   * The rituals' two views for a team, or for every team: the fortnight and the slices passed over.
   * Made from the history the measures already read, so the fortnight costs the tracker nothing
   * more. Passed-over slices are slices no team owns yet, which a team's own history does not
   * hold: a team's page reads the history and the slices of every team once, held with the rest.
   */
  async rituals(deps: ReportingDeps, team: string | null): Promise<RitualsResponse> {
    const base = await this.#base(deps, team);
    const missing = [...base.missing];
    const response = (parts: Pick<RitualsResponse, 'fortnight' | 'passedOver'>): RitualsResponse =>
      this.#checked(
        RitualsResponseSchema,
        {
          team: team === null ? null : team.slice(0, 200),
          generatedAt: base.now.toISOString(),
          ...(base.historyFrom === null ? {} : { historyFrom: base.historyFrom }),
          ...parts,
          missing: bounded(missing),
        },
        'the rituals',
      );
    if (base.unknown !== null || base.history === null)
      return response({ fortnight: null, passedOver: null });
    const { config } = deps;
    const window = historyWindow(
      base.now,
      config.reporting?.weeks ?? DEFAULT_HISTORY_WEEKS,
      base.historyFrom,
    );
    const titles = new Map<string, { title: string; url: string | null }>();
    for (const slice of base.slices ?? []) titles.set(slice.key, { title: slice.title, url: slice.url });
    for (const defect of base.defects) titles.set(defect.key, { title: defect.title, url: defect.url });
    const fortnight = fortnightView({
      history: base.history,
      now: base.now,
      titles,
      defectsRead: base.defectsRead,
      reading: { weeks: base.flow?.weeks.length ?? window.wholeWeeks, tickets: base.history.length },
      notBefore: window.from ?? undefined,
    });

    // --- passed over: needs the slices no team owns yet, which only the history of every team holds ---
    let passedOver: RitualsResponse['passedOver'] = null;
    const everyone =
      team === null
        ? { history: base.history, slices: base.slices, missing: [] as string[] }
        : await this.#holds(deps.tracker).everyone.get('*', () => this.#everyone(deps, base));
    missing.push(...everyone.missing);
    if (everyone.history !== null && everyone.slices !== null) {
      passedOver = passedOverView({
        history: everyone.history,
        slices: everyone.slices,
        team,
        now: base.now,
        since: base.since,
      });
    }
    return response({ fortnight, passedOver });
  }

  /** The history and the slices of every team, read once: for a team's page, which holds only its own. */
  async #everyone(
    deps: ReportingDeps,
    base: Base,
  ): Promise<{ history: StageHistory[] | null; slices: Slice[] | null; missing: string[] }> {
    const { tracker } = deps;
    const missing: string[] = [];
    let history: StageHistory[] | null = null;
    if (tracker.stageHistory) {
      history = await this.#reading(
        missing,
        'The history of every team could not be read, so the slices that were passed over are not known.',
        async () => {
          const list = await tracker.stageHistory?.({}, { since: base.since });
          const items = HistoryItemsSchema.safeParse(list?.items);
          if (!items.success) {
            throw new PortUnavailableError(
              'tracker',
              new Error('The tracker gave a history that is not one'),
            );
          }
          return items.data;
        },
      );
    }
    const windowDays = Math.max(1, Math.ceil((base.now.getTime() - base.since.getTime()) / DAY_MS) + 1);
    const listed = await this.#reading(
      missing,
      'The slices of every team could not be listed, so the slices that were passed over are not known.',
      () => tracker.listSlices({ released: { withinDays: windowDays } }),
    );
    return { history, slices: listed?.slices ?? null, missing };
  }

  /**
   * The six-week checkpoint: the six whole weeks from `adoption` beside the six before, for a team
   * or for every team. Worked out from the history the page already reads when that reaches back
   * far enough; otherwise from one more history read, held, reaching back as far as is allowed.
   */
  async checkpoint(
    deps: ReportingDeps,
    team: string | null,
    adoption: string | undefined,
  ): Promise<CheckpointResponse> {
    // Refused before anything is read: a day that is not one, or that has not come.
    const at =
      adoption !== undefined && /^\d{4}-\d{2}-\d{2}$/.test(adoption)
        ? Date.parse(`${adoption}T00:00:00.000Z`)
        : Number.NaN;
    if (
      !Number.isFinite(at) ||
      new Date(at).toISOString().slice(0, 10) !== adoption ||
      at > deps.clock.now().getTime()
    ) {
      throw new ReportingRequestError('bad_period', 400);
    }
    const day0 = adoption as string;
    const base = await this.#base(deps, team);
    const missing = [...base.missing];
    const response = (checkpoint: CheckpointResponse['checkpoint']): CheckpointResponse =>
      this.#checked(
        CheckpointResponseSchema,
        {
          team: team === null ? null : team.slice(0, 200),
          generatedAt: base.now.toISOString(),
          ...(base.historyFrom === null ? {} : { historyFrom: base.historyFrom }),
          checkpoint,
          missing: bounded(missing),
        },
        'the checkpoint',
      );
    if (base.unknown !== null) return response(null);
    const { config, tracker } = deps;
    // The first of the six weeks: the first Monday on or after the day. The six before reach back six weeks more.
    const monday = Date.parse(`${day0}T00:00:00.000Z`);
    const weekday = (new Date(monday).getUTCDay() + 6) % 7;
    const first = weekday === 0 ? monday : monday + (7 - weekday) * DAY_MS;
    const needed = first - 6 * 7 * DAY_MS;
    let history = base.history;
    let readSince = base.since;
    // Wider only where it would reach further back than the page's own window: the limit of weeks and
    // `reporting.historyFrom` may already make the two the same.
    const widest = historyWindow(base.now, MAX_HISTORY_WEEKS, base.historyFrom).since;
    if (
      base.history !== null &&
      base.since.getTime() > needed &&
      widest.getTime() < base.since.getTime() &&
      tracker.stageHistory
    ) {
      const wider = await this.#holds(tracker).checkpointHistory.get(team === null ? '*' : `=${team}`, () =>
        this.#checkpointHistory(deps, team),
      );
      missing.push(...wider.missing);
      if (wider.history !== null) {
        history = wider.history;
        readSince = wider.since;
      }
    }
    if (history === null) return response(null);
    const checkpoint = checkpointView({
      history,
      adoption: day0,
      now: base.now,
      limits: config.board.limits,
      countBy: config.board.countBy,
      defectsRead: base.defectsRead,
      readSince,
      historyFrom: base.historyFrom === null ? undefined : new Date(`${base.historyFrom}T00:00:00.000Z`),
    });
    return response(checkpoint);
  }

  /** The history for a checkpoint that reaches back past the page's own weeks: as far as the limit allows. */
  async #checkpointHistory(
    deps: ReportingDeps,
    team: string | null,
  ): Promise<{ history: StageHistory[] | null; since: Date; missing: string[] }> {
    const now = deps.clock.now();
    const window = historyWindow(now, MAX_HISTORY_WEEKS, deps.config.reporting?.historyFrom ?? null);
    const missing: string[] = [];
    const history = await this.#reading(
      missing,
      'The history reaching back six weeks before the date could not be read, so the checkpoint is made from the weeks the page reads.',
      async () => {
        const list = await deps.tracker.stageHistory?.(team === null ? {} : { owningTeam: team }, {
          since: window.since,
        });
        const items = HistoryItemsSchema.safeParse(list?.items);
        if (!items.success) {
          throw new PortUnavailableError('tracker', new Error('The tracker gave a history that is not one'));
        }
        return items.data;
      },
    );
    return { history, since: window.since, missing };
  }

  /**
   * The five-part report for a period: by default the last whole week. `person` is who asked, by
   * their id: one person may have only so many built in the time a reading is held.
   */
  async report(
    deps: ReportingDeps,
    team: string | null,
    since?: string,
    person = '',
  ): Promise<ReportResponse> {
    // Refused before anything is read.
    if (reportPeriod(deps.clock.now(), since) === null) throw new ReportingRequestError('bad_period', 400);
    const holds = this.#holds(deps.tracker);
    const key = `${team === null ? '*' : `=${team}`}\u0001${since ?? ''}`;
    if (!holds.report.has(key)) this.#spend(person);
    return holds.report.get(key, () => this.#report(deps, team, since));
  }

  /** Counts one build against the person's budget, or refuses it. */
  #spend(person: string): void {
    const now = this.#now();
    const window = Math.max(this.#keptMs, 1);
    const recent = (this.#built.get(person) ?? []).filter((at) => now - at < window);
    if (recent.length >= this.#budget) {
      this.#built.set(person, recent);
      throw new ReportingRequestError('too_many_reports', 429);
    }
    recent.push(now);
    this.#built.delete(person);
    this.#built.set(person, recent);
    while (this.#built.size > MAX_PEOPLE) {
      const oldest = this.#built.keys().next().value;
      if (oldest === undefined) break;
      this.#built.delete(oldest);
    }
  }

  /**
   * What is about to be sent, checked against its own shape first. One that does not fit is an
   * error that says so, with where it did not fit in the log: never an answer a page cannot read.
   */
  #checked<T>(schema: z.ZodType<T>, value: T, what: string): T {
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
    const where = [...new Set(parsed.error.issues.map((issue) => issue.path.join('.')))].slice(0, 10);
    this.#logError(new Error(`Reporting: ${what} did not fit its shape: ${where.join(', ')}`));
    throw new ReportingRequestError('report_invalid', 500);
  }

  /** Runs a reading; an outage costs that reading alone, is logged, and is said in `missing`. */
  async #reading<T>(missing: string[], words: string, read: () => Promise<T>): Promise<T | null> {
    try {
      return await read();
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      // What the tracker said goes to the log, never to the page.
      this.#logError(error);
      missing.push(words);
      return null;
    }
  }

  /** The teams that exist, by name. Read before anything is read for a team. */
  #teams(deps: ReportingDeps): Promise<string[]> {
    return this.#holds(deps.tracker).teams.get('teams', async () => (await listTeams(deps)).teams);
  }

  #base(deps: ReportingDeps, team: string | null): Promise<Base> {
    return this.#holds(deps.tracker).base.get(team === null ? '*' : `=${team}`, async () => {
      const { tracker, config, clock } = deps;
      const now = clock.now();
      const weeks = config.reporting?.weeks ?? DEFAULT_HISTORY_WEEKS;
      // A day a person set after a change to a team: the window begins there, never earlier than the weeks allow.
      const historyFrom = config.reporting?.historyFrom ?? null;
      const window = historyWindow(now, weeks, historyFrom);
      const since = window.since;
      const who = team === null ? {} : { owningTeam: team };
      const missing: string[] = [];
      const caveats: string[] = [];
      const nothing = (unknown: string | null): Base => ({
        now,
        since,
        historyFrom,
        unknown,
        history: null,
        defectsRead: false,
        flow: null,
        columns: null,
        blocked: [],
        blockedMore: 0,
        slices: null,
        defects: [],
        forecast: null,
        queue: [],
        queueMore: 0,
        dora: doraMeasures(null, { since, until: now }),
        caveats: [],
        missing: unknown === null ? missing : [unknown],
      });

      // A team name is checked against the teams there are before anything is read for it: a name
      // no ticket carries would otherwise read as a team with nothing to show.
      let teams: string[] = [];
      if (team !== null) {
        const listed = await this.#reading(
          missing,
          'The teams could not be listed, so nothing is said for this team.',
          () => this.#teams(deps),
        );
        if (listed === null) return nothing(null);
        teams = listed;
        if (!teams.includes(team)) {
          const near = teams.find((name) => name.toLowerCase() === team.toLowerCase());
          return nothing(
            `Nothing is known for the team "${plain(team)}": no ticket carries that name.${near === undefined ? '' : ` Team names are matched exactly, and there is a team "${plain(near)}".`} ${teamsThereAre(teams)}`,
          );
        }
      }

      let history: StageHistory[] | null = null;
      let defectsRead = tracker.readsDefects ? tracker.readsDefects() : Boolean(tracker.listDefects);
      if (window.wholeWeeks === 0) {
        // Nothing to measure yet: the tracker is not asked for a history it would not be used for.
        missing.push(
          `reporting.historyFrom is ${historyFrom}, in the week now under way: no whole week has passed since, so the flow measures, the forecast and what was delivered are not known yet.`,
        );
      } else if (!tracker.stageHistory) missing.push(NO_HISTORY);
      else {
        const read = await this.#reading(missing, HISTORY_MISSING, async () => {
          const list = await tracker.stageHistory?.(who, { since });
          if (!list) return null;
          // A history that is not one is the history not being read: never a measure made from it.
          const items = HistoryItemsSchema.safeParse(list.items);
          if (!items.success) {
            throw new PortUnavailableError(
              'tracker',
              new Error('The tracker gave a history that is not one'),
            );
          }
          return { ...list, items: items.data };
        });
        if (read) {
          history = read.items;
          defectsRead = read.defectsRead === true;
          caveats.push(...(Array.isArray(read.notes) ? read.notes : []));
        }
      }
      // The history holds none of this team's tickets: that is not the team having done nothing.
      if (team !== null && history !== null && history.length === 0) {
        return nothing(
          `The history read holds no ticket of the team "${plain(team)}" in its ${weeks} weeks, so nothing is known of what it delivered or has in progress. ${teamsThereAre(teams)}`,
        );
      }
      let flow: FlowMeasures | null = null;
      if (history !== null) {
        try {
          flow = flowMeasures({
            history,
            since,
            now,
            limits: config.board.limits,
            countBy: config.board.countBy,
            defectsRead,
            notBefore: window.from ?? undefined,
          });
        } catch (error) {
          this.#logError(error);
          missing.push(HISTORY_MISSING);
          history = null;
        }
      }

      // The Team board's own reading, so that the counts here are exactly the board's. Source
      // control and flags are left out of it: nothing here needs what they would be asked for.
      const board = await this.#reading(
        missing,
        'The Team board could not be read, so its counts against its limits and what is blocked are not in this.',
        () => buildBoard({ tracker, config, clock, sourceControl: null }, team, { logError: this.#logError }),
      );
      const columns: FlowColumnNow[] | null = board
        ? board.summary.columns.map((column) => ({
            stage: column.stage,
            count: column.count,
            limit: column.limit,
            state: column.state,
            ...(column.defects ? { defects: column.defects } : {}),
          }))
        : null;
      const blocked: ReportBlocked[] = (board?.summary.blocked ?? []).map((one) => ({
        key: one.key,
        title: one.title,
        stage: one.stage,
        defect: one.defect !== undefined,
        url: one.defect?.url ?? null,
        blockers: one.blockers.map((blocker) => ({ key: blocker.key, title: blocker.title })),
        more: one.blockersMore,
      }));

      // One list for every period that may be asked for: the work in flight, and what was released
      // in the whole of the window the history was read for.
      const windowDays = Math.max(1, Math.ceil((now.getTime() - since.getTime()) / DAY_MS) + 1);
      const listed = await this.#reading(
        missing,
        'The slices could not be listed, so the forecast names none and what was delivered is not known.',
        () => tracker.listSlices({ ...who, released: { withinDays: windowDays } }),
      );
      for (const problem of listed?.problems ?? []) {
        if (problem.code === 'too_many_released' || problem.code === 'released_unavailable') {
          missing.push(problem.message);
        } else if (problem.code !== 'rank_unavailable') caveats.push(problem.message);
      }
      const slices = listed?.slices ?? null;
      // What comes next: committed work not yet released, nearest to release first, and within a
      // stage in the tracker's order of priority where it has one.
      const from = stageIndex('committed');
      const waiting = (slices ?? [])
        .filter((slice) => !isReleased(slice.stage) && stageIndex(slice.stage) >= from)
        .sort(
          (a, b) =>
            stageIndex(b.stage) - stageIndex(a.stage) ||
            compareRank(a.rank, b.rank) ||
            compareSliceKeys(a.key, b.key),
        );
      const queue = waiting.slice(0, FORECAST_SLICES);
      const weekly = (flow?.throughput.released.weeks ?? []).filter((n): n is number => n !== null);
      const made = flow === null ? null : forecast({ weekly, count: queue.length, from: now });

      let defects: Defect[] = [];
      if (defectsRead && tracker.listDefects) {
        const read = await this.#reading(
          missing,
          'The defects could not be listed, so none is named in the report.',
          () => tracker.listDefects?.(who) ?? Promise.resolve(null),
        );
        defects = read?.defects ?? [];
      }

      // The DORA measures are of deployments: read from GitHub or GitLab where the config says so,
      // else the tracker's released fix versions where a fix version means a deployment.
      let deployments = null;
      if (deps.deployments) {
        const source = deps.deployments;
        const read = await this.#reading(missing, 'The deployments could not be read.', () =>
          source.listDeployments({ since }),
        );
        if (read) {
          deployments = read.deployments;
          caveats.push(...read.notes);
          // What a person recorded is not overridden without saying so.
          if (
            readsDeployments(source) &&
            deps.releases &&
            releaseSettings(deps.config).deploymentMeaning === 'deployment'
          ) {
            caveats.push(
              `Fix versions marked released in the tracker are not counted as deployments here: deployments are read from ${source.source} instead.`,
            );
          }
        }
      }

      return {
        now,
        since,
        historyFrom,
        unknown: null,
        history,
        defectsRead,
        flow,
        columns,
        blocked,
        blockedMore: board?.summary.blockedMore ?? 0,
        slices,
        defects,
        forecast: made,
        queue,
        queueMore: waiting.length - queue.length,
        dora: doraMeasures(deployments, { since, until: now }),
        caveats,
        missing,
      };
    });
  }

  /** One ticket's notes: one reading of the ticket, held, whatever reports ask for it. */
  #ticket(deps: ReportingDeps, key: string, specifyOn: boolean, releaseOn: boolean): Promise<TicketNotes> {
    const learnOn = deps.config.modules.release === true;
    return this.#holds(deps.tracker).notes.get(key, async () => {
      const markers = [
        ...(specifyOn ? [SPEC_MARKER, SPEC_LOG_MARKER] : []),
        ...(releaseOn ? [RELEASE_DECISION_MARKER, FLAG_NOTE_MARKER] : []),
        ...(learnOn ? [EXPECTATION_MARKER, DECISION_MARKER] : []),
      ];
      const reader: NoteReader = notesOnce(deps.tracker, markers);
      const notes: TicketNotes = { spec: null, decisions: [], rung: null, learn: null };
      if (learnOn) {
        const decided = await readDecisionNote({ tracker: reader }, key);
        const first = decided.note?.decisions.at(-1)?.at;
        notes.learn =
          decided.problem !== null
            ? 'unreadable'
            : { decidedAt: first === undefined ? null : Date.parse(first) };
      }
      if (specifyOn) {
        const kept = await readSpecification(reader, key);
        if (kept.state === 'kept') {
          notes.spec = { openQuestions: kept.spec.openQuestions, decisions: kept.spec.decisions };
        } else if (kept.state !== 'none') notes.spec = 'unreadable';
      }
      if (releaseOn) {
        const held = await readDecisions(reader, key);
        notes.decisions = held.unreadable ? 'unreadable' : held.decisions;
        if (deps.flags) {
          const flag = await deps.flags.read(key, reader);
          notes.rung = flag.unreadable ? 'unreadable' : (flagState(flag.steps)?.rung ?? null);
        }
      }
      return notes;
    });
  }

  async #report(deps: ReportingDeps, team: string | null, asked?: string): Promise<ReportResponse> {
    const { tracker, config } = deps;
    const base = await this.#base(deps, team);
    const holds = this.#holds(tracker);
    const missing = [...base.missing];
    // The period is of the moment the data was read, and never begins before the history read.
    const wanted = reportPeriod(base.now, asked) ?? reportPeriod(base.now, undefined);
    if (!wanted) throw new ReportingRequestError('bad_period', 400);
    let period = wanted;
    let periodNote: string | null = null;
    if (wanted.since.getTime() < base.since.getTime()) {
      period = { since: base.since, until: wanted.until };
      periodNote = `The period asked for began on ${day(wanted.since)}. The history is read from ${day(base.since)} (reporting.weeks is ${config.reporting?.weeks ?? DEFAULT_HISTORY_WEEKS}${base.historyFrom === null ? '' : `, and reporting.historyFrom is ${base.historyFrom}`}), so this report covers the time from then.`;
    }
    const slices = base.slices ?? [];
    const byKey = new Map(slices.map((slice) => [slice.key, slice]));
    const within = (at: string): boolean => {
      const ms = Date.parse(at);
      return ms >= period.since.getTime() && ms < period.until.getTime();
    };

    // The slices the history says were released in the period, and that the tracker still lists.
    const delivered =
      base.slices === null
        ? []
        : (base.history ?? []).flatMap((item) => {
            if (item.kind !== 'slice' || !byKey.has(item.key)) return [];
            const out = item.transitions.find((step, index) => index > 0 && isReleased(step.stage));
            return out && within(out.at) ? [item.key] : [];
          });

    const featureKeys = [...new Set(delivered.flatMap((key) => byKey.get(key)?.featureKey ?? []))].slice(
      0,
      MAX_FEATURE_READS,
    );
    const featureTitles = new Map<string, string>();
    await this.#reading(
      missing,
      'The features of the slices delivered could not be read: they are named by their keys.',
      async () => {
        const found = await inBatches(featureKeys, READS_AT_ONCE, (key) =>
          holds.features.get(key, async () => (await tracker.getFeature(key))?.title ?? null),
        );
        found.forEach((title, index) => {
          if (title !== null) featureTitles.set(featureKeys[index] as string, title);
        });
      },
    );

    const specifyOn = config.modules.specify === true;
    const releaseOn = config.modules.release === true && Boolean(deps.releases);
    const releaseNotes: string[] = [];

    // --- the releases that are due, and the slices each holds ---
    const due: Array<{ version: ReleaseVersion; slices: string[]; cut: boolean }> = [];
    if (releaseOn && deps.releases && base.unknown === null) {
      const releases = deps.releases;
      const from = day(period.since);
      const to = day(new Date(period.until.getTime() + DUE_AHEAD_DAYS * DAY_MS));
      await this.#reading(
        missing,
        'The releases could not be read, so no release decision is asked for.',
        async () => {
          const versions = await holds.versions.get(
            'versions',
            async () => (await releases.listVersions()).versions,
          );
          const dated = versions
            .filter((version) => !version.released && version.releaseDate !== null)
            .filter(
              (version) => (version.releaseDate as string) >= from && (version.releaseDate as string) <= to,
            )
            .sort((a, b) => ((a.releaseDate as string) < (b.releaseDate as string) ? -1 : 1));
          if (dated.length > MAX_DUE_RELEASES) {
            releaseNotes.push(
              `${dated.length} releases are due by ${to}; only the ${MAX_DUE_RELEASES} soonest were looked at for a decision, so ${dated.length - MAX_DUE_RELEASES} were not.`,
            );
          }
          for (const version of dated.slice(0, MAX_DUE_RELEASES)) {
            const tickets = await holds.tickets.get(version.id, async () => {
              const list = await releases.listTickets(version.id);
              return list === null
                ? null
                : {
                    slices: list.tickets
                      .filter((ticket) => ticket.kind === 'slice')
                      .map((ticket) => ticket.key),
                    cut: list.cut,
                  };
            });
            if (!tickets) continue;
            // On one team's report, the slices of the release that are that team's.
            due.push({
              version,
              slices: tickets.slices.filter((key) => byKey.has(key)),
              cut: tickets.cut,
            });
          }
        },
      );
    }

    // --- the notes on the tickets: specifications, release decisions, flags. One reading each. ---
    const specs = new Map<string, { openQuestions: SpecQuestion[]; decisions: SpecDecision[] }>();
    const unreadable: string[] = [];
    const decisions = new Map<string, ReleaseDecision[]>();
    const rungs = new Map<string, Rung | null | 'unreadable'>();
    let notRead = 0;
    /** How many tickets' notes this report has asked for: the Learn count below shares the bound. */
    let ticketsAsked = 0;
    if ((specifyOn || releaseOn) && base.unknown === null) {
      const started = stageIndex('being-sliced');
      const candidates = [
        ...new Set([
          // Those a release decision would be held on first, then what went out, then what is
          // nearest to release: where a question or a decision matters soonest.
          ...due.flatMap((one) => one.slices),
          ...delivered,
          ...slices
            .filter((slice) => !isReleased(slice.stage) && stageIndex(slice.stage) >= started)
            .sort((a, b) => stageIndex(b.stage) - stageIndex(a.stage) || compareSliceKeys(a.key, b.key))
            .map((slice) => slice.key),
        ]),
      ];
      const looked = candidates.slice(0, MAX_REPORT_TICKET_READS);
      notRead = candidates.length - looked.length;
      ticketsAsked = looked.length;
      const wasDelivered = new Set(delivered);
      let read = 0;
      try {
        await inBatches(looked, READS_AT_ONCE, async (key) => {
          const notes = await this.#ticket(deps, key, specifyOn, releaseOn);
          if (notes.spec === 'unreadable') unreadable.push(key);
          else if (notes.spec !== null) specs.set(key, notes.spec);
          if (notes.decisions === 'unreadable') unreadable.push(key);
          else if (notes.decisions.length > 0) decisions.set(key, notes.decisions);
          if (releaseOn && wasDelivered.has(key)) rungs.set(key, notes.rung);
          read += 1;
        });
      } catch (error) {
        if (!(error instanceof PortUnavailableError)) throw error;
        this.#logError(error);
        missing.push(
          `The notes on ${looked.length - read} of ${looked.length} tickets could not be read, so their open questions, decisions and flags are not in this report.`,
        );
      }
      // A flag that was not read is not "nothing recorded": it is not known.
      for (const key of delivered) if (!rungs.has(key)) rungs.set(key, 'unreadable');
    }

    const report = this.#build({
      now: base.now,
      period,
      periodNote,
      unknown: base.unknown,
      team,
      slices,
      featureTitles,
      defects: base.defects,
      // Without the list of slices, what the history says was released cannot be named.
      history: base.slices === null ? null : base.history,
      flow: base.flow,
      forecast: base.forecast ? { made: base.forecast, queue: base.queue.map((slice) => slice.key) } : null,
      columns: base.columns,
      countBy: config.board.countBy,
      blocked: base.blocked,
      blockedMore: base.blockedMore,
      queueMore: base.queueMore,
      defectsRead: base.defectsRead,
      stageLabel,
      caveats: base.caveats,
      specify: specifyOn
        ? { read: specs, notRead, unreadable: [...new Set(unreadable)].sort(compareSliceKeys) }
        : null,
      release: releaseOn
        ? { flagLevel: releaseSettings(config).flagLevel, rungs, decisions, due, notes: releaseNotes }
        : null,
      missing: [...new Set(base.unknown === null ? missing : [])],
    });
    // With moves on: the gate comments of the weeks the period touches, by gate. Never by person.
    if (movesOf(config) && base.unknown === null) {
      try {
        const counted = await gateComments(deps, team, { movesOn: true });
        const from = new Date(period.since.getTime() - 7 * DAY_MS).toISOString().slice(0, 10);
        // A week is touched if it began before the period ended: by the instant, not the day, so that
        // on the Monday a period ends (partway through) the week that began that morning is counted.
        const until = period.until.getTime();
        report.gateComments = {
          gates: counted.gates,
          weeks: counted.weeks.filter(
            (week) => week.week > from && Date.parse(`${week.week}T00:00:00.000Z`) < until,
          ),
          notes: counted.notes,
        };
      } catch (error) {
        if (!(error instanceof PortUnavailableError)) throw error;
        this.#logError(error);
        report.missing = [
          ...report.missing,
          'The gate logs could not be read, so gate comments are not counted here.',
        ].slice(0, 20);
      }
    }
    // With the release module on: released and not yet decided, at the end of each week of the
    // period. From the history already read and the notes of the tickets, each read once and
    // held: nothing more is asked of the tracker's lists, and the bound on tickets read is shared.
    if (config.modules.release === true && base.unknown === null && base.history !== null) {
      // Only the slices the tracker still lists: a ticket it no longer gives has no notes to read.
      const listed = new Set(slices.map((slice) => slice.key));
      const stood = base.history.flatMap((item) => {
        if (item.kind !== 'slice' || !listed.has(item.key)) return [];
        const last = item.transitions.at(-1)?.stage;
        if (last !== 'released' && last !== 'closed') return [];
        let releasedAt: number | null = null;
        let closedAt: number | null = null;
        for (const move of item.transitions) {
          const at = Date.parse(move.at);
          if (!Number.isFinite(at)) continue;
          if (move.stage === 'released') releasedAt = at;
          if (move.stage === 'closed') closedAt = at;
        }
        return [
          {
            key: item.key,
            releasedAt,
            leftAt: last === 'closed' ? closedAt : null,
            closed: last === 'closed',
          },
        ];
      });
      const room = Math.max(0, MAX_REPORT_TICKET_READS - ticketsAsked);
      const held = this.#holds(deps.tracker).notes;
      const looked = stood.filter((one, at) => held.has(one.key) || at < room);
      const items: Array<{ releasedAt: number | null; decidedAt: number | null; leftAt: number | null }> = [];
      let unknown = stood.length - looked.length;
      try {
        await inBatches(looked, READS_AT_ONCE, async (one) => {
          const notes = await this.#ticket(deps, one.key, specifyOn, releaseOn);
          // Closed with no record of when: there is no week it can be placed in.
          if (notes.learn === null || notes.learn === 'unreadable' || (one.closed && one.leftAt === null)) {
            unknown += 1;
            return;
          }
          items.push({ releasedAt: one.releasedAt, decidedAt: notes.learn.decidedAt, leftAt: one.leftAt });
        });
        report.releasedNotDecided = {
          weeks: undecidedByWeek(items, period).slice(-60),
          notes: [
            'Slices in Released with no Learn decision at the end of each week of the period, from the history read; a week still under way is counted as it stands now. A count for the team, never by person.',
            ...(unknown > 0
              ? [
                  `${unknown} released slice${unknown === 1 ? ' is' : 's are'} left out: ${unknown === 1 ? 'its' : 'their'} notes were not read or could not be read, or when ${unknown === 1 ? 'it was' : 'they were'} closed is not known.`,
                ]
              : []),
          ],
        };
      } catch (error) {
        if (!(error instanceof PortUnavailableError)) throw error;
        this.#logError(error);
        report.missing = [
          ...report.missing,
          'The notes of the released slices could not be read, so released and not decided is not counted here.',
        ].slice(0, 20);
      }
    }
    // With Operate on, where the tracker recognises toil items: how often toil happened again in
    // each week of the period. Counts only. A tracker that fails costs this line, never the report.
    if (config.modules.operate === true && base.unknown === null && deps.tracker.listToil) {
      try {
        const toil = await toilByWeek(deps, team, period);
        if (toil) report.toil = toil;
      } catch (error) {
        if (!(error instanceof PortUnavailableError)) throw error;
        this.#logError(error);
        report.missing = [
          ...report.missing,
          'The toil items could not be read, so toil occurrences are not counted here.',
        ].slice(0, 20);
      }
    }
    if (base.historyFrom !== null) report.historyFrom = base.historyFrom;
    return { report: this.#checked(ReportSchema, report, 'the report') };
  }
}

const teamsThereAre = (teams: readonly string[]): string =>
  teams.length === 0
    ? 'The tracker names no team at all.'
    : `The teams that exist: ${teams.slice(0, 30).map(plain).join(', ')}${teams.length > 30 ? ` and ${teams.length - 30} more` : ''}.`;

const bounded = (notes: readonly string[]): string[] =>
  [...new Set(notes)].slice(0, 20).map((note) => note.slice(0, 600));
