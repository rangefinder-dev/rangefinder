import { stageLabel } from '@rangefinder-dev/board-summary';
import { type Deps, releaseSettings } from '@rangefinder-dev/compose';
import {
  compareRank,
  DEFAULT_HISTORY_WEEKS,
  type Defect,
  type DoraMeasure,
  doraMeasures,
  FLAG_NOTE_MARKER,
  type FlowColumnNow,
  type FlowMeasures,
  type FlowResponse,
  type Forecast,
  flagState,
  flowMeasures,
  forecast,
  historySince,
  isReleased,
  type ReleaseDecision,
  type ReleaseVersion,
  type ReportResponse,
  type Rung,
  reportPeriod,
  type Slice,
  type SpecDecision,
  type SpecQuestion,
  type StageHistory,
  stageIndex,
} from '@rangefinder-dev/core';
import { type NoteReader, notesOnce, PortUnavailableError } from '@rangefinder-dev/ports';
import { RELEASE_DECISION_MARKER, readDecisions } from '@rangefinder-dev/release';
import { buildReport, type ReportBlocked } from '@rangefinder-dev/reporting';
import { readSpecification, SPEC_LOG_MARKER, SPEC_MARKER } from '@rangefinder-dev/specify';
import { buildBoard } from './board.js';
import { compareSliceKeys, inBatches } from './slices.js';

/**
 * Flow measures and the five-part report (docs/reporting.md): what is read for them, and how
 * often. Everything here reads. Nothing is asked of a model and nothing is written anywhere:
 * every sentence of the report is made by a rule in `@rangefinder-dev/reporting`.
 *
 * What a page costs the tracker, at most, once in REPORTING_KEPT_MS for each team looked at:
 * one reading of the history (bounded and held by the tracker itself), the Team board's own
 * reading for the counts against limits, one list of slices in flight, and for the report one
 * list with the slices released in its period, one list of defects, a feature for each of at most
 * MAX_FEATURE_READS, and, with the Specify or release module on, one reading of the notes of at
 * most MAX_REPORT_TICKET_READS tickets and the tickets of at most MAX_DUE_RELEASES releases.
 */

/** How long a team's measures and a report are held before the tracker is asked again. */
export const REPORTING_KEPT_MS = 5 * 60_000;
/** The most tickets whose notes are read for one report: those nearest to release first. */
export const MAX_REPORT_TICKET_READS = 40;
/** The most releases looked at for a decision not yet recorded: the soonest first. */
export const MAX_DUE_RELEASES = 5;
/** A release is "due in the period ahead" when its date is within this many days after the report's end. */
export const DUE_AHEAD_DAYS = 14;
/** How many slices the forecast is given for. */
export const FORECAST_SLICES = 10;
const MAX_FEATURE_READS = 10;
const READS_AT_ONCE = 4;
const MAX_HELD = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ReportingOptions {
  /** The clock what is held is held by. Tests pass one. */
  now?: (() => number) | undefined;
  /** How long a reading is held. Tests pass their own; 0 holds nothing. */
  keptMs?: number | undefined;
  logError?: ((error: unknown) => void) | undefined;
}

/** A request that cannot be answered as asked: the caller's mistake, said in a word. */
export class ReportingRequestError extends Error {
  constructor(readonly code: 'bad_period') {
    super(code);
    this.name = 'ReportingRequestError';
  }
}

type ReportingDeps = Pick<Deps, 'tracker' | 'config' | 'clock'> &
  Pick<Partial<Deps>, 'releases' | 'flags' | 'deployments'>;

/** What both the measures and the report start from, read once for a team. */
interface Base {
  now: Date;
  history: StageHistory[] | null;
  flow: FlowMeasures | null;
  columns: FlowColumnNow[] | null;
  blocked: ReportBlocked[];
  /** The slices in flight, or null when they could not be listed. */
  inFlight: Slice[] | null;
  forecast: Forecast | null;
  queue: Slice[];
  dora: DoraMeasure[];
  notes: string[];
  missing: string[];
}

const HISTORY_MISSING =
  'The history of the tracker could not be read, so the flow measures, the forecast and what was delivered are not known. Run `rangefinder check` for the cause.';
const NO_HISTORY =
  'This tracker gives no history of changes, so the flow measures, the forecast and what was delivered are not known.';

export class Reporting {
  readonly #now: () => number;
  readonly #keptMs: number;
  readonly #logError: (error: unknown) => void;
  /** By the tracker in use, so that a change of settings never answers from another tracker's reading. */
  readonly #held = new WeakMap<object, Map<string, { until: number; value: Promise<unknown> }>>();

  constructor(options: ReportingOptions = {}) {
    this.#now = options.now ?? Date.now;
    this.#keptMs = options.keptMs ?? REPORTING_KEPT_MS;
    this.#logError = options.logError ?? ((error: unknown) => console.error(error));
  }

  /** The flow measures for one team, or for every team when `team` is null. */
  async flow(deps: ReportingDeps, team: string | null): Promise<FlowResponse> {
    const base = await this.#base(deps, team);
    return {
      team,
      generatedAt: base.now.toISOString(),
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
      notes: bounded(base.notes),
      missing: bounded(base.missing),
    };
  }

  /** The five-part report for a period: by default, since the start of the last whole week. */
  async report(deps: ReportingDeps, team: string | null, since?: string): Promise<ReportResponse> {
    const period = reportPeriod(deps.clock.now(), since);
    if (!period) throw new ReportingRequestError('bad_period');
    return this.#once(
      deps.tracker,
      `report\u0001${team ?? ''}\u0001${team === null}\u0001${since ?? ''}`,
      () => this.#report(deps, team, period),
    );
  }

  #once<T>(tracker: object, key: string, make: () => Promise<T>): Promise<T> {
    if (this.#keptMs <= 0) return make();
    const now = this.#now();
    let held = this.#held.get(tracker);
    if (!held) {
      held = new Map();
      this.#held.set(tracker, held);
    }
    const known = held.get(key);
    if (known && now < known.until) return known.value as Promise<T>;
    const value = make();
    const entry = { until: now + this.#keptMs, value };
    if (held.size >= MAX_HELD) held.clear();
    held.set(key, entry);
    // A failure is never held: the next asking reads again.
    value.catch(() => {
      if (held.get(key) === entry) held.delete(key);
    });
    return value;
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

  #base(deps: ReportingDeps, team: string | null): Promise<Base> {
    return this.#once(deps.tracker, `base\u0001${team ?? ''}\u0001${team === null}`, async () => {
      const { tracker, config, clock } = deps;
      const now = clock.now();
      const since = historySince(now, config.reporting?.weeks ?? DEFAULT_HISTORY_WEEKS);
      const who = team === null ? {} : { owningTeam: team };
      const missing: string[] = [];
      const notes: string[] = [];

      let history: StageHistory[] | null = null;
      if (!tracker.stageHistory) missing.push(NO_HISTORY);
      else {
        const read = await this.#reading(
          missing,
          HISTORY_MISSING,
          () => tracker.stageHistory?.(who, { since }) ?? Promise.resolve(null),
        );
        if (read) {
          history = read.items;
          notes.push(...read.notes);
        }
      }
      const flow =
        history === null
          ? null
          : flowMeasures({ history, since, now, limits: config.board.limits, countBy: config.board.countBy });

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

      const listed = await this.#reading(
        missing,
        'The slices in flight could not be listed, so the forecast names none.',
        () => tracker.listSlices(who),
      );
      const inFlight = listed ? listed.slices.filter((slice) => !isReleased(slice.stage)) : null;
      for (const problem of listed?.problems ?? []) {
        if (problem.code !== 'rank_unavailable') notes.push(problem.message);
      }
      // What comes next: committed work not yet released, nearest to release first, and within a
      // stage in the tracker's order of priority where it has one.
      const from = stageIndex('committed');
      const queue = (inFlight ?? [])
        .filter((slice) => stageIndex(slice.stage) >= from)
        .sort(
          (a, b) =>
            stageIndex(b.stage) - stageIndex(a.stage) ||
            compareRank(a.rank, b.rank) ||
            compareSliceKeys(a.key, b.key),
        )
        .slice(0, FORECAST_SLICES);
      const weekly = (flow?.throughput.released.weeks ?? []).filter((n): n is number => n !== null);
      const made = flow === null ? null : forecast({ weekly, count: queue.length, from: now });

      // The DORA measures are of deployments. Nothing composes a source of them yet.
      let deployments = null;
      if (deps.deployments) {
        const source = deps.deployments;
        const read = await this.#reading(missing, 'The deployments could not be read.', () =>
          source.listDeployments({ since }),
        );
        if (read) {
          deployments = read.deployments;
          notes.push(...read.notes);
        }
      }
      const dora = doraMeasures(deployments, { since, until: now });

      return { now, history, flow, columns, blocked, inFlight, forecast: made, queue, dora, notes, missing };
    });
  }

  async #report(
    deps: ReportingDeps,
    team: string | null,
    period: { since: Date; until: Date },
  ): Promise<ReportResponse> {
    const { tracker, config } = deps;
    const base = await this.#base(deps, team);
    const missing = [...base.missing];
    const who = team === null ? {} : { owningTeam: team };
    const days = Math.max(1, Math.ceil((period.until.getTime() - period.since.getTime()) / DAY_MS) + 1);

    const listed = await this.#reading(
      missing,
      'The slices released in the period could not be listed, so what was delivered is not known.',
      () => tracker.listSlices({ ...who, released: { withinDays: days } }),
    );
    for (const problem of listed?.problems ?? []) {
      if (problem.code === 'too_many_released' || problem.code === 'released_unavailable') {
        missing.push(problem.message);
      }
    }
    const slices = listed?.slices ?? base.inFlight ?? [];
    const byKey = new Map(slices.map((slice) => [slice.key, slice]));

    // The slices the history says were first released in the period.
    const delivered =
      listed === null
        ? []
        : (base.history ?? []).flatMap((item) => {
            if (item.kind !== 'slice' || !byKey.has(item.key)) return [];
            const out = item.transitions.find((step) => isReleased(step.stage));
            if (!out) return [];
            const at = Date.parse(out.at);
            return at >= period.since.getTime() && at <= period.until.getTime() ? [item.key] : [];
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
        const found = await inBatches(featureKeys, READS_AT_ONCE, (key) => tracker.getFeature(key));
        for (const feature of found) if (feature) featureTitles.set(feature.key, feature.title);
      },
    );

    let defects: Defect[] = [];
    if (tracker.listDefects && base.flow !== null) {
      const read = await this.#reading(
        missing,
        'The defects could not be read, so none is named in this report.',
        () => tracker.listDefects?.(who) ?? Promise.resolve(null),
      );
      defects = read?.defects ?? [];
    }

    const specifyOn = config.modules.specify === true;
    const releaseOn = config.modules.release === true && Boolean(deps.releases);
    const releaseNotes: string[] = [];

    // --- the releases that are due, and the slices each holds ---
    const due: Array<{ version: ReleaseVersion; slices: string[]; cut: boolean }> = [];
    if (releaseOn && deps.releases) {
      const releases = deps.releases;
      const from = period.since.toISOString().slice(0, 10);
      const to = new Date(period.until.getTime() + DUE_AHEAD_DAYS * DAY_MS).toISOString().slice(0, 10);
      await this.#reading(
        missing,
        'The releases could not be read, so no release decision is asked for.',
        async () => {
          const { versions } = await releases.listVersions();
          const dated = versions
            .filter((version) => !version.released && version.releaseDate !== null)
            .filter(
              (version) => (version.releaseDate as string) >= from && (version.releaseDate as string) <= to,
            )
            .sort((a, b) => ((a.releaseDate as string) < (b.releaseDate as string) ? -1 : 1));
          if (dated.length > MAX_DUE_RELEASES) {
            releaseNotes.push(
              `${dated.length} releases are due by ${to}; only the ${MAX_DUE_RELEASES} soonest were looked at for a decision.`,
            );
          }
          for (const version of dated.slice(0, MAX_DUE_RELEASES)) {
            const tickets = await releases.listTickets(version.id);
            if (!tickets) continue;
            due.push({
              version,
              // On one team's report, the slices of the release that are that team's.
              slices: tickets.tickets
                .filter((ticket) => ticket.kind === 'slice' && byKey.has(ticket.key))
                .map((ticket) => ticket.key),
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
    if (specifyOn || releaseOn) {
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
      const markers = [
        ...(specifyOn ? [SPEC_MARKER, SPEC_LOG_MARKER] : []),
        ...(releaseOn ? [RELEASE_DECISION_MARKER, FLAG_NOTE_MARKER] : []),
      ];
      const reader: NoteReader = notesOnce(tracker, markers);
      const wasDelivered = new Set(delivered);
      let read = 0;
      try {
        await inBatches(looked, READS_AT_ONCE, async (key) => {
          if (specifyOn) {
            const kept = await readSpecification(reader, key);
            if (kept.state === 'kept') {
              specs.set(key, { openQuestions: kept.spec.openQuestions, decisions: kept.spec.decisions });
            } else if (kept.state !== 'none') unreadable.push(key);
          }
          if (releaseOn) {
            const held = await readDecisions(reader, key);
            if (held.unreadable) unreadable.push(key);
            else if (held.decisions.length > 0) decisions.set(key, held.decisions);
            if (wasDelivered.has(key) && deps.flags) {
              const flag = await deps.flags.read(key, reader);
              rungs.set(key, flag.unreadable ? 'unreadable' : (flagState(flag.steps)?.rung ?? null));
            }
          }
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

    const queue = base.queue.map((slice) => slice.key);
    return {
      report: buildReport({
        now: deps.clock.now(),
        period,
        team,
        slices,
        featureTitles,
        defects,
        // Without the list of slices, what the history says was released cannot be named.
        history: listed === null ? null : base.history,
        flow: base.flow,
        forecast: base.forecast ? { made: base.forecast, queue } : null,
        columns: base.columns,
        countBy: config.board.countBy,
        blocked: base.blocked,
        defectsRead: Boolean(tracker.listDefects),
        stageLabel,
        specify: specifyOn
          ? { read: specs, notRead, unreadable: [...new Set(unreadable)].sort(compareSliceKeys) }
          : null,
        release: releaseOn
          ? { flagLevel: releaseSettings(config).flagLevel, rungs, decisions, due, notes: releaseNotes }
          : null,
        missing: [...new Set([...missing, ...base.notes])],
      }),
    };
  }
}

const bounded = (notes: readonly string[]): string[] =>
  [...new Set(notes)].slice(0, 20).map((note) => note.slice(0, 600));
