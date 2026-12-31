import type { Deps } from '@rangefinder-dev/compose';
import {
  AUTHORITY_MARKER,
  compareRank,
  DISMISSED_VERSION,
  type DismissedSuggestionsNote,
  DismissedSuggestionsNoteSchema,
  type DismissedSuggestionsRequest,
  dismissedSuggestionsNoteLines,
  type Feature,
  type FeatureSlicingResponse,
  FUND_VERSION,
  type FundNote,
  FundNoteSchema,
  type FundRequest,
  type FundToReadAgain,
  fundNoteLines,
  isInDelivery,
  isReleased,
  MAX_DISMISSED,
  MAX_EARLIER_DISMISSED,
  MAX_EARLIER_FUNDS,
  MAX_EARLIER_ROUGH_COUNTS,
  MAX_EARLIER_SLICE_CARDS,
  MAX_FEATURE_NOTES_READ,
  MAX_FEATURE_SLICES,
  MAX_SLICE_CARDS_READ,
  neededByAgainstForecast,
  neededByOfSlice,
  normaliseSuggestionName,
  type PlatformPrefixes,
  ROUGH_COUNT_VERSION,
  type RoughCountNote,
  RoughCountNoteSchema,
  type RoughCountRequest,
  roughCountNoteLines,
  SIZE_WORDS,
  SLICE_CARD_VERSION,
  type Slice,
  type SliceCardBrief,
  type SliceCardNote,
  SliceCardNoteSchema,
  type SliceCardRequest,
  type SliceCardResponse,
  type SliceCardShown,
  type SliceCardsResponse,
  sliceCardNoteLines,
  TIER_WORDS,
  type User,
} from '@rangefinder-dev/core';
import {
  notesOnce,
  oneAtATime,
  PortUnavailableError,
  readStructuredNote,
  structuredNoteText,
} from '@rangefinder-dev/ports';
import { recordGate } from './gate-log.js';
import { type Kept, personName, readKept } from './learn.js';
import { POSITION_WHY_MARKER, positionWhysFor } from './position-why.js';
import { releaseNeededByOf } from './release-records.js';
import type { Reporting } from './reporting.js';
import { compareSliceKeys, inBatches } from './slices.js';

/*
 * Slicing: the slice card. One note of its own kind on the slice's ticket holding its tier and
 * why, its needed-by point, its size and what was deferred. Written through the same writer as
 * every other note: only where tracker.writes is on, as a signed-in person's explicit act, and
 * for a slice shown from several stories in the same way as its other notes. Writing another
 * deletes nothing: the last few earlier versions stay in the note. A note that cannot be read is
 * never written over.
 */

export const SLICE_CARD_MARKER = 'slice-card';

const EARLIEST_DROPPED = 'The earliest of the earlier versions is no longer kept.';
const AT_ONCE = 4;

/** A request about slicing that cannot be done as asked. */
export class SlicingRequestError extends Error {
  constructor(
    readonly code:
      | 'slice_not_found'
      | 'feature_not_found'
      | 'writes_off'
      | 'note_unreadable'
      | 'not_kept'
      | 'bad_request',
    readonly status: 400 | 404 | 409 | 502,
    readonly reason?: string,
  ) {
    super(code);
    this.name = 'SlicingRequestError';
  }
}

const parseCard = (text: string): SliceCardNote | null => {
  const read = SliceCardNoteSchema.safeParse(readStructuredNote(text));
  return read.success ? read.data : null;
};

export const readSliceCardNote = (
  deps: { tracker: Pick<Deps['tracker'], 'getNote'> },
  sliceKey: string,
): Promise<Kept<SliceCardNote>> =>
  readKept(deps, sliceKey, SLICE_CARD_MARKER, 'the slice card of this slice', parseCard);

/**
 * The same dependencies, with each ticket's comments read once for the notes a board or the
 * roadmap shows beside a slice (its card and the why of its position), however many parts of one
 * request ask. For one read-only request: it must never outlive a write.
 */
export function withCardNotesOnce<D extends Pick<Deps, 'tracker'>>(deps: D): D {
  const once = notesOnce(deps.tracker, [POSITION_WHY_MARKER, SLICE_CARD_MARKER, AUTHORITY_MARKER]);
  const slices = new Map<string, ReturnType<Deps['tracker']['getSlice']>>();
  const tracker = new Proxy(deps.tracker, {
    get(target, property) {
      if (property === 'getNote') return once.getNote.bind(once);
      // The slice itself is read once too, however many parts of the request ask for it.
      if (property === 'getSlice') {
        return (key: string) => {
          let held = slices.get(key);
          if (!held) {
            held = target.getSlice(key);
            slices.set(key, held);
            held.catch(() => slices.delete(key));
          }
          return held;
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { ...deps, tracker };
}

const brief = (note: SliceCardNote): SliceCardBrief => ({
  ...(note.tier ? { tier: note.tier } : {}),
  ...(note.tierWhy ? { tierWhy: note.tierWhy } : {}),
  ...(note.neededBy ? { neededBy: note.neededBy } : {}),
  ...(note.size ? { size: note.size } : {}),
  ...(note.deferred && note.deferred.length > 0 ? { deferred: note.deferred } : {}),
});

const shown = (note: SliceCardNote): SliceCardShown => ({
  ...brief(note),
  by: note.by,
  at: note.at,
  earlier: note.earlier ?? [],
});

async function sliceOrFail(deps: Pick<Deps, 'tracker'>, key: string): Promise<Slice> {
  const slice = await deps.tracker.getSlice(key);
  if (!slice) throw new SlicingRequestError('slice_not_found', 404);
  return slice;
}

type CardDeps = Pick<Deps, 'tracker' | 'trackerWriter' | 'clock' | 'config' | 'releaseRecords'>;

/** A slice's forecast as Reporting gives it: the day half of the trials had it out, and the day 85 in a hundred had. */
export interface SliceForecast {
  likelyBy: string | null;
  safelyBy: string | null;
}

/**
 * Reporting's forecast for each slice named, taken from the forecast of the slice's OWN team
 * (every team together for a slice with no team): the one a team's roadmap shows for it. So a
 * slice is held against the same dates wherever it is looked at. One reading of Reporting for
 * each team among the slices, each held by Reporting for five minutes; nothing is forecast
 * here. With Reporting off, or failing, or a slice it does not forecast, the slice is not in
 * the map: nothing is known of it, and that is what is then said.
 */
export async function ownForecasts(
  deps: Pick<Deps, 'tracker' | 'config' | 'clock'>,
  reporting: Reporting | null,
  slices: ReadonlyArray<Pick<Slice, 'key' | 'owningTeam'>>,
): Promise<Map<string, SliceForecast>> {
  const found = new Map<string, SliceForecast>();
  if (reporting === null) return found;
  const byTeam = new Map<string | null, Set<string>>();
  for (const slice of slices) {
    const team = slice.owningTeam ?? null;
    byTeam.set(team, (byTeam.get(team) ?? new Set()).add(slice.key));
  }
  for (const [team, keys] of byTeam) {
    try {
      const flow = await reporting.flow(deps as Parameters<Reporting['flow']>[0], team);
      if (flow.forecast === null || flow.forecast.why !== null) continue;
      flow.queue.forEach((slice, at) => {
        const item = flow.forecast?.items[at];
        if (item && item.p50 !== null && keys.has(slice.key)) {
          found.set(slice.key, { likelyBy: item.p50, safelyBy: item.p85 });
        }
      });
    } catch {
      // Advice only: a forecast that cannot be had says nothing.
    }
  }
  return found;
}

const todayOf = (deps: Pick<Deps, 'clock'>): string => deps.clock.now().toISOString().slice(0, 10);

async function page(
  deps: CardDeps,
  slice: Slice,
  reporting: Reporting | null,
  kept?: Kept<SliceCardNote>,
): Promise<SliceCardResponse> {
  const held = kept ?? (await readSliceCardNote(deps, slice.key));
  // The needed-by point belongs to the release that holds the slice; the card's is used where
  // there is no release, and the card's earlier one is said as an exception.
  const releaseDates = await releaseNeededByOf(deps);
  const release = releaseDates.byKey.get(slice.key) ?? null;
  const point = neededByOfSlice({ card: held.note?.neededBy ?? null, release });
  const neededBy = point.effective ? { name: point.effective.name, date: point.effective.date } : undefined;
  // Held against the forecast of the slice's own team, as that team's roadmap holds it. Once a
  // slice is out there is nothing left to be late for.
  const said =
    neededBy && !isReleased(slice.stage)
      ? neededByAgainstForecast(
          neededBy,
          isInDelivery(slice.stage) ? (await ownForecasts(deps, reporting, [slice])).get(slice.key) : null,
          todayOf(deps),
          slice.owningTeam ?? undefined,
        )
      : null;
  return {
    canWrite: deps.trackerWriter !== null,
    card: held.note ? shown(held.note) : null,
    neededBySaid: said?.words ?? null,
    neededByRelease: release,
    neededByException: point.exception,
    notices: [
      ...(held.problem ? [held.problem] : []),
      ...(releaseDates.problem ? [releaseDates.problem] : []),
    ],
  };
}

/** What a slice's page shows of its card. Reads only. */
export async function readSliceCard(
  deps: CardDeps,
  sliceKey: string,
  reporting: Reporting | null = null,
): Promise<SliceCardResponse> {
  return page(deps, await sliceOrFail(deps, sliceKey), reporting);
}

const trimmed = (request: SliceCardRequest) => ({
  ...(request.tier ? { tier: request.tier } : {}),
  ...(request.tierWhy ? { tierWhy: request.tierWhy.trim() } : {}),
  ...(request.size ? { size: request.size } : {}),
  ...(request.deferred && request.deferred.length > 0
    ? { deferred: request.deferred.map((one) => ({ what: one.what.trim(), to: one.to.trim() })) }
    : {}),
});

/** What a card says, in the one line the gate log keeps. */
function cardLogLine(note: SliceCardNote): string {
  const parts = [
    ...(note.tier ? [TIER_WORDS[note.tier].toLowerCase()] : []),
    ...(note.neededBy ? [`needed by ${note.neededBy.date} for ${note.neededBy.name}`] : []),
    ...(note.size ? [SIZE_WORDS[note.size].toLowerCase()] : []),
    ...(note.deferred ? [`${note.deferred.length} deferred`] : []),
  ];
  return `Slice card written: ${parts.length === 0 ? 'nothing said' : parts.join(', ')}`.slice(0, 280);
}

/**
 * One person's explicit act: this is the slice's card as it is to stand. Replaces the slice's
 * note of this kind, keeping the last few versions before it. A must-have with no why is kept
 * as it is and says "no reason given": the why is asked for and never blocks. A note that cannot
 * be read is never written over: where the tracker can tell it apart the new one goes beside it,
 * and otherwise the act is refused.
 */
export async function writeSliceCard(
  deps: CardDeps,
  sliceKey: string,
  request: SliceCardRequest,
  user: User,
  reporting: Reporting | null = null,
): Promise<SliceCardResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  const writer = deps.trackerWriter;
  if (!writer) throw new SlicingRequestError('writes_off', 409);
  return oneAtATime(`${SLICE_CARD_MARKER}\u0001${slice.key}`, async () => {
    deps.tracker.forgetNotes?.();
    const kept = await readSliceCardNote(deps, slice.key);
    if (kept.blocked) throw new SlicingRequestError('note_unreadable', 409, kept.problem ?? undefined);
    const { version: _v, sliceKey: _k, earlier: before, ...last } = kept.note ?? ({} as SliceCardNote);
    const note: SliceCardNote = SliceCardNoteSchema.parse({
      version: SLICE_CARD_VERSION,
      sliceKey: kept.note?.sliceKey ?? slice.key,
      ...trimmed(request),
      // A needed-by written before it was worked out from the release stays as it was written: it
      // can no longer be set here, and writing the card again does not lose it.
      ...(kept.note?.neededBy ? { neededBy: kept.note.neededBy } : {}),
      by: personName(user),
      at: deps.clock.now().toISOString(),
      ...(kept.note ? { earlier: [last, ...(before ?? [])].slice(0, MAX_EARLIER_SLICE_CARDS) } : {}),
    });
    const words = sliceCardNoteLines({ ...note, sliceKey: slice.key });
    let written: Awaited<ReturnType<typeof writer.upsertNote>>;
    try {
      written = await writer.upsertNote(slice.key, {
        marker: SLICE_CARD_MARKER,
        text: structuredNoteText(words.summary, note, words.more),
        actor: user,
        ...(kept.spare.length > 0 ? { spare: kept.spare } : {}),
      });
    } finally {
      deps.tracker.forget?.();
    }
    if (written === null) throw new SlicingRequestError('slice_not_found', 404);
    // What is answered is what the ticket now holds; and it must be this act's.
    const back = await readSliceCardNote(deps, slice.key);
    if (back.note?.at !== note.at || back.note.by !== note.by) {
      throw new SlicingRequestError(
        'not_kept',
        502,
        'The slice card could not be read back from the ticket as it was written. Read the page again before trying once more.',
      );
    }
    await recordGate(deps, slice.key, cardLogLine(note), user);
    const answer = await page(deps, slice, reporting, back);
    const dropped = (before ?? []).length >= MAX_EARLIER_SLICE_CARDS;
    return dropped ? { ...answer, notices: [...answer.notices, EARLIEST_DROPPED].slice(0, 8) } : answer;
  });
}

/** The cards of the slices named, each read once, a few at a time. A slice that cannot be read has none. */
export async function sliceCardNotesOf(
  deps: Pick<Deps, 'tracker'>,
  keys: readonly string[],
): Promise<Map<string, SliceCardNote>> {
  const found = new Map<string, SliceCardNote>();
  const read = await inBatches(keys, AT_ONCE, async (key) => {
    try {
      return (await readSliceCardNote(deps, key)).note;
    } catch (error) {
      if (error instanceof PortUnavailableError) return null;
      throw error;
    }
  });
  keys.forEach((key, index) => {
    const note = read[index];
    if (note) found.set(key, note);
  });
  return found;
}

/**
 * What a board shows of its slices' notes: the cards and the position whys, from ONE reading of
 * each slice's ticket. At most MAX_SLICE_CARDS_READ slices are read, in the order asked, and the
 * rest are counted. Nobody is named beside a card. Where a card has a needed-by point and
 * Reporting forecasts the slice later than that, it is said.
 */
export async function sliceCardsFor(
  deps: Pick<Deps, 'tracker' | 'config' | 'clock' | 'releaseRecords'>,
  keys: readonly string[],
  options: { team: string | null; reporting: Reporting | null },
): Promise<SliceCardsResponse> {
  const wanted = [...new Set(keys)];
  const looked = wanted.slice(0, MAX_SLICE_CARDS_READ);
  const once = withCardNotesOnce(deps);
  const [notes, whys] = await Promise.all([sliceCardNotesOf(once, looked), positionWhysFor(once, looked)]);
  const releaseDates = await releaseNeededByOf(deps);
  const points = new Map(
    looked.map((key) => [
      key,
      neededByOfSlice({
        card: notes.get(key)?.neededBy ?? null,
        release: releaseDates.byKey.get(key) ?? null,
      }),
    ]),
  );
  const dated = looked.filter((key) => points.get(key)?.effective != null);
  const neededByRelease: Record<string, { release: string; name: string; date: string }> = {};
  const neededByException: Record<string, string> = {};
  for (const key of looked) {
    const release = releaseDates.byKey.get(key);
    if (release) neededByRelease[key] = release;
    const exception = points.get(key)?.exception;
    if (exception) neededByException[key] = exception;
  }
  const neededBySaid: Record<string, string> = {};
  const atRisk: string[] = [];
  if (dated.length > 0) {
    // Whose each slice is, and where it stands: one list of the slices the board shows, read
    // only when a card has a needed-by point. A slice the list does not hold is not compared.
    let listed: Slice[] = [];
    try {
      listed = (await deps.tracker.listSlices(options.team === null ? {} : { owningTeam: options.team }))
        .slices;
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
    }
    const sliceOf = new Map(listed.map((slice) => [slice.key, slice]));
    const building = dated.flatMap((key) => {
      const slice = sliceOf.get(key);
      return slice && isInDelivery(slice.stage) ? [slice] : [];
    });
    const forecasts = await ownForecasts(deps, options.reporting, building);
    for (const key of dated) {
      const effective = points.get(key)?.effective;
      const neededBy = effective ? { name: effective.name, date: effective.date } : undefined;
      const slice = sliceOf.get(key);
      if (!neededBy || (slice && isReleased(slice.stage))) continue;
      // On one team's board the forecast is that team's own, so whose it is need not be said.
      const whose = options.team === null ? (slice?.owningTeam ?? undefined) : undefined;
      const said = neededByAgainstForecast(neededBy, forecasts.get(key), todayOf(deps), whose);
      if (said === null) continue;
      neededBySaid[key] = said.words;
      if (said.state !== 'not-compared') atRisk.push(key);
    }
  }
  return {
    cards: Object.fromEntries([...notes].map(([key, note]) => [key, brief(note)])),
    whys: whys.whys,
    neededBySaid,
    neededByRelease,
    neededByException,
    atRisk,
    notRead: wanted.length - looked.length,
  };
}

/*
 * Notes on a feature's own ticket: its rough count of slices, from a rough slicing. Written
 * through the writer's note on a feature, as the feature's shape is: only where tracker.writes
 * is on and the tracker keeps notes on a feature, as a signed-in person's explicit act. Earlier
 * values stay in the note. A note that cannot be read is never written over.
 */

export const ROUGH_COUNT_MARKER = 'rough-count';

const FEATURE_UNREADABLE = (what: string): string =>
  `There is a note on the feature's ticket holding ${what} that Rangefinder could not read: it was written by a newer version, or it is damaged. It is left as it is, and nothing is written over it.`;

interface KeptOnFeature<T> {
  note: T | null;
  problem: string | null;
  /** True when a note is there that cannot be read: a write is then refused. */
  blocked: boolean;
}

/** One note of a kind on a feature's ticket, read by the rule every such note goes by. */
async function readFeatureKept<T extends { featureKey: string }>(
  deps: Pick<Deps, 'tracker'>,
  featureKey: string,
  marker: string,
  what: string,
  parse: (data: unknown) => T | null,
): Promise<KeptOnFeature<T>> {
  const held = (await deps.tracker.getFeatureNote?.(featureKey, marker)) ?? null;
  if (!held) return { note: null, problem: null, blocked: false };
  const note = parse(readStructuredNote(held.text));
  if (!note || note.featureKey !== featureKey) {
    return { note: null, problem: FEATURE_UNREADABLE(what), blocked: true };
  }
  return { note, problem: null, blocked: false };
}

const parseRoughCount = (data: unknown): RoughCountNote | null => {
  const read = RoughCountNoteSchema.safeParse(data);
  return read.success ? read.data : null;
};

export const readRoughCountNote = (deps: Pick<Deps, 'tracker'>, featureKey: string) =>
  readFeatureKept(deps, featureKey, ROUGH_COUNT_MARKER, 'its rough count of slices', parseRoughCount);

export const FUND_MARKER = 'fund';

const parseFund = (data: unknown): FundNote | null => {
  const read = FundNoteSchema.safeParse(data);
  return read.success ? read.data : null;
};

export const readFundNote = (deps: Pick<Deps, 'tracker'>, featureKey: string) =>
  readFeatureKept(deps, featureKey, FUND_MARKER, 'how it was funded', parseFund);

export const DISMISSED_MARKER = 'dismissed-suggestions';

const parseDismissed = (data: unknown): DismissedSuggestionsNote | null => {
  const read = DismissedSuggestionsNoteSchema.safeParse(data);
  return read.success ? read.data : null;
};

export const readDismissedNote = (deps: Pick<Deps, 'tracker'>, featureKey: string) =>
  readFeatureKept(deps, featureKey, DISMISSED_MARKER, 'the suggested slices dismissed', parseDismissed);

/**
 * The fund note of a slice's feature, for the Learn section of the slice's page: read again at
 * each Learn checkpoint. Undefined for a slice with no feature, a feature with no fund note, or
 * a reading that fails: it stands beside the decision, never in its way. Nobody is named.
 */
export async function fundToReadAgain(
  deps: Pick<Deps, 'tracker'>,
  slice: Pick<Slice, 'featureKey'>,
): Promise<FundToReadAgain | undefined> {
  if (slice.featureKey === null || !deps.tracker.getFeatureNote) return undefined;
  try {
    const kept = await readFundNote(deps, slice.featureKey);
    if (!kept.note) return undefined;
    const feature = await deps.tracker.getFeature(slice.featureKey);
    return {
      featureKey: slice.featureKey,
      featureTitle: (feature?.title ?? '').slice(0, 500),
      range: kept.note.range,
      assumptions: kept.note.assumptions,
      stopConditions: kept.note.stopConditions,
    };
  } catch (error) {
    if (error instanceof PortUnavailableError) return undefined;
    throw error;
  }
}

async function featureOrFail(deps: Pick<Deps, 'tracker'>, key: string): Promise<Feature> {
  const feature = await deps.tracker.getFeature(key);
  if (!feature) throw new SlicingRequestError('feature_not_found', 404);
  return feature;
}

type FeatureDeps = Pick<Deps, 'tracker' | 'trackerWriter' | 'clock' | 'config'>;

const canWriteFeature = (deps: Pick<Deps, 'tracker' | 'trackerWriter'>): boolean =>
  deps.trackerWriter?.upsertFeatureNote !== undefined && deps.tracker.getFeatureNote !== undefined;

/**
 * The feature's slices as its page lists them: those the boards read (in flight, and released
 * lately), those with a place in the tracker's order first and in that order, the rest by key.
 * Read-only, and nothing of who works on a slice is in it.
 */
async function featureSlices(
  deps: Pick<Deps, 'tracker' | 'config'>,
  featureKey: string,
): Promise<Pick<FeatureSlicingResponse, 'slices' | 'slicesNotShown'>> {
  const { slices } = await deps.tracker.listSlices({
    released: { withinDays: deps.config.board.releasedWithinDays },
  });
  const own = slices
    .filter((slice) => slice.featureKey === featureKey)
    .sort(
      (a, b) =>
        Number((a.rank ?? null) === null) - Number((b.rank ?? null) === null) ||
        compareRank(a.rank ?? null, b.rank ?? null) ||
        compareSliceKeys(a.key, b.key),
    );
  return {
    slices: own.slice(0, MAX_FEATURE_SLICES).map((slice) => ({
      key: slice.key,
      title: slice.title.slice(0, 500),
      stage: slice.stage,
      ranked: (slice.rank ?? null) !== null,
      ...(slice.kind ? { kind: slice.kind } : {}),
    })),
    slicesNotShown: Math.max(0, own.length - MAX_FEATURE_SLICES),
  };
}

async function featurePage(deps: FeatureDeps, feature: Feature): Promise<FeatureSlicingResponse> {
  const [rough, fund, dismissed, listed] = await Promise.all([
    readRoughCountNote(deps, feature.key),
    readFundNote(deps, feature.key),
    readDismissedNote(deps, feature.key),
    featureSlices(deps, feature.key),
  ]);
  return {
    canWrite: canWriteFeature(deps),
    feature: {
      key: feature.key,
      title: feature.title.slice(0, 500),
      ...(feature.owningTeam ? { owningTeam: feature.owningTeam.slice(0, 200) } : {}),
    },
    ...listed,
    fund: fund.note
      ? {
          range: fund.note.range,
          assumptions: fund.note.assumptions,
          stopConditions: fund.note.stopConditions,
          by: fund.note.by,
          at: fund.note.at,
          earlier: fund.note.earlier ?? [],
        }
      : null,
    roughCount: rough.note
      ? {
          low: rough.note.low,
          high: rough.note.high,
          by: rough.note.by,
          at: rough.note.at,
          earlier: rough.note.earlier ?? [],
        }
      : null,
    dismissed: dismissed.note?.names ?? [],
    notices: [rough.problem, fund.problem, dismissed.problem].filter((one): one is string => one !== null),
  };
}

/** What a feature's page shows of its slicing. Reads only. */
export async function readFeatureSlicing(
  deps: FeatureDeps,
  featureKey: string,
): Promise<FeatureSlicingResponse> {
  return featurePage(deps, await featureOrFail(deps, featureKey));
}

/**
 * Writes one note on a feature's ticket in place of the one read, one act at a time, and reads
 * it back: what is answered is what the ticket holds, and it must be this act's.
 */
async function writeFeatureNote<T extends { featureKey: string; at: string; by: string }>(
  deps: FeatureDeps,
  feature: Feature,
  user: User,
  kind: {
    marker: string;
    read: (deps: Pick<Deps, 'tracker'>, key: string) => Promise<KeptOnFeature<T>>;
    make: (kept: T | null, who: { by: string; at: string }) => T;
    words: (note: T) => { summary: string; more: string[] };
  },
): Promise<{ before: T | null; note: T }> {
  const writer = deps.trackerWriter;
  if (!writer?.upsertFeatureNote || !deps.tracker.getFeatureNote) {
    throw new SlicingRequestError('writes_off', 409);
  }
  const write = writer.upsertFeatureNote.bind(writer);
  return oneAtATime(`${kind.marker}\u0001${feature.key}`, async () => {
    deps.tracker.forgetNotes?.();
    const kept = await kind.read(deps, feature.key);
    if (kept.blocked) throw new SlicingRequestError('note_unreadable', 409, kept.problem ?? undefined);
    const note = kind.make(kept.note, { by: personName(user), at: deps.clock.now().toISOString() });
    const words = kind.words(note);
    let written: Awaited<ReturnType<typeof write>>;
    try {
      written = await write(feature.key, {
        marker: kind.marker,
        text: structuredNoteText(words.summary, note, words.more),
        actor: user,
      });
    } finally {
      deps.tracker.forget?.();
    }
    if (written === null) throw new SlicingRequestError('feature_not_found', 404);
    const back = await kind.read(deps, feature.key);
    if (back.note?.at !== note.at || back.note.by !== note.by) {
      throw new SlicingRequestError(
        'not_kept',
        502,
        'The note could not be read back from the feature’s ticket as it was written. Read the page again before trying once more.',
      );
    }
    return { before: kept.note, note };
  });
}

const EARLIEST_VALUE_DROPPED = 'The earliest of the earlier values is no longer kept.';

/**
 * One person's explicit act: this is the feature's rough count of slices, from a rough slicing.
 * Kept with who and when; the values before it stay in the note, the last few.
 */
export async function writeRoughCount(
  deps: FeatureDeps,
  featureKey: string,
  request: RoughCountRequest,
  user: User,
): Promise<FeatureSlicingResponse> {
  const feature = await featureOrFail(deps, featureKey);
  const { before } = await writeFeatureNote<RoughCountNote>(deps, feature, user, {
    marker: ROUGH_COUNT_MARKER,
    read: readRoughCountNote,
    make: (kept, who) =>
      RoughCountNoteSchema.parse({
        version: ROUGH_COUNT_VERSION,
        featureKey: feature.key,
        low: request.low,
        high: request.high,
        ...who,
        ...(kept
          ? {
              earlier: [
                { low: kept.low, high: kept.high, by: kept.by, at: kept.at },
                ...(kept.earlier ?? []),
              ].slice(0, MAX_EARLIER_ROUGH_COUNTS),
            }
          : {}),
      }),
    words: roughCountNoteLines,
  });
  const answer = await featurePage(deps, feature);
  const dropped = (before?.earlier ?? []).length >= MAX_EARLIER_ROUGH_COUNTS;
  return dropped ? { ...answer, notices: [...answer.notices, EARLIEST_VALUE_DROPPED].slice(0, 8) } : answer;
}

const EARLIEST_FUND_DROPPED = 'The earliest of the earlier versions is no longer kept.';

/**
 * One person's explicit act: this is how the feature was funded, as a range, with its
 * assumptions and stop conditions. Free text: no money figure is asked for or read. Kept with
 * who and when; the versions before it stay in the note, the last few.
 */
export async function writeFund(
  deps: FeatureDeps,
  featureKey: string,
  request: FundRequest,
  user: User,
): Promise<FeatureSlicingResponse> {
  const feature = await featureOrFail(deps, featureKey);
  const { before } = await writeFeatureNote<FundNote>(deps, feature, user, {
    marker: FUND_MARKER,
    read: readFundNote,
    make: (kept, who) =>
      FundNoteSchema.parse({
        version: FUND_VERSION,
        featureKey: feature.key,
        range: request.range.trim(),
        assumptions: request.assumptions.map((one) => one.trim()),
        stopConditions: request.stopConditions.map((one) => one.trim()),
        ...who,
        ...(kept
          ? {
              earlier: [
                {
                  range: kept.range,
                  assumptions: kept.assumptions,
                  stopConditions: kept.stopConditions,
                  by: kept.by,
                  at: kept.at,
                },
                ...(kept.earlier ?? []),
              ].slice(0, MAX_EARLIER_FUNDS),
            }
          : {}),
      }),
    words: fundNoteLines,
  });
  const answer = await featurePage(deps, feature);
  const dropped = (before?.earlier ?? []).length >= MAX_EARLIER_FUNDS;
  return dropped ? { ...answer, notices: [...answer.notices, EARLIEST_FUND_DROPPED].slice(0, 8) } : answer;
}

const OLDEST_DISMISSED_LET_GO = 'The oldest dismissed suggestion was let go to make room.';

/**
 * One person's explicit act: dismiss suggested slices by name, or bring dismissed ones back. The
 * names are kept normalised, on the feature's own ticket, so the dismissal holds on every device
 * and nothing is kept by Rangefinder. Kept with who and when; the lists before it stay in the
 * note, the last few. An act that changes nothing writes nothing.
 */
export async function writeDismissed(
  deps: FeatureDeps,
  featureKey: string,
  request: DismissedSuggestionsRequest,
  user: User,
): Promise<FeatureSlicingResponse> {
  const feature = await featureOrFail(deps, featureKey);
  const dismiss = [...new Set(request.dismiss.map(normaliseSuggestionName))];
  const restore = new Set(request.restore.map(normaliseSuggestionName));
  const next = (kept: DismissedSuggestionsNote | null): string[] => {
    const names = (kept?.names ?? []).filter((one) => !restore.has(one));
    for (const one of dismiss) if (!names.includes(one)) names.push(one);
    return names;
  };
  // Read once to see whether the act changes anything: if not, nothing is written.
  if (!deps.trackerWriter?.upsertFeatureNote || !deps.tracker.getFeatureNote) {
    throw new SlicingRequestError('writes_off', 409);
  }
  const first = await readDismissedNote(deps, feature.key);
  if (first.blocked) throw new SlicingRequestError('note_unreadable', 409, first.problem ?? undefined);
  const already = first.note?.names ?? [];
  const wanted = next(first.note);
  if (wanted.length === already.length && wanted.every((one, at) => one === already[at])) {
    return featurePage(deps, feature);
  }
  let letGo = false;
  const { before } = await writeFeatureNote<DismissedSuggestionsNote>(deps, feature, user, {
    marker: DISMISSED_MARKER,
    read: readDismissedNote,
    make: (kept, who) => {
      const all = next(kept);
      letGo = all.length > MAX_DISMISSED;
      return DismissedSuggestionsNoteSchema.parse({
        version: DISMISSED_VERSION,
        featureKey: feature.key,
        names: all.slice(-MAX_DISMISSED),
        ...who,
        ...(kept
          ? {
              earlier: [{ names: kept.names, by: kept.by, at: kept.at }, ...(kept.earlier ?? [])].slice(
                0,
                MAX_EARLIER_DISMISSED,
              ),
            }
          : {}),
      });
    },
    words: dismissedSuggestionsNoteLines,
  });
  const answer = await featurePage(deps, feature);
  const notices = [
    ...(letGo ? [OLDEST_DISMISSED_LET_GO] : []),
    ...((before?.earlier ?? []).length >= MAX_EARLIER_DISMISSED ? [EARLIEST_LIST_DROPPED] : []),
  ];
  return notices.length > 0 ? { ...answer, notices: [...answer.notices, ...notices].slice(0, 8) } : answer;
}

const EARLIEST_LIST_DROPPED = 'The earliest of the earlier lists is no longer kept.';

/**
 * The rough counts of the features named, for the roadmap's Later band: at most
 * MAX_FEATURE_NOTES_READ are read, in the order asked, a few at a time. A feature with none,
 * whose note does not read, or that could not be reached, is not in the map.
 */
export async function roughCountsOf(
  deps: Pick<Deps, 'tracker'>,
  featureKeys: readonly string[],
): Promise<{ counts: Map<string, { low: number; high: number }>; notRead: number }> {
  const wanted = [...new Set(featureKeys)];
  const looked = deps.tracker.getFeatureNote ? wanted.slice(0, MAX_FEATURE_NOTES_READ) : [];
  const counts = new Map<string, { low: number; high: number }>();
  const read = await inBatches(looked, AT_ONCE, async (key) => {
    try {
      return (await readRoughCountNote(deps, key)).note;
    } catch (error) {
      if (error instanceof PortUnavailableError) return null;
      throw error;
    }
  });
  looked.forEach((key, index) => {
    const note = read[index];
    if (note) counts.set(key, { low: note.low, high: note.high });
  });
  return { counts, notRead: deps.tracker.getFeatureNote ? wanted.length - looked.length : 0 };
}

/**
 * The slices released in each whole week of Reporting's history for a team: the very figures its
 * forecast is made from. Null where Reporting is off, has no history, or fails.
 */
export async function weeklyReleased(
  deps: Pick<Deps, 'tracker' | 'config' | 'clock'>,
  team: string | null,
  reporting: Reporting | null,
): Promise<number[] | null> {
  if (reporting === null) return null;
  try {
    const flow = await reporting.flow(deps as Parameters<Reporting['flow']>[0], team);
    if (flow.flow === null) return null;
    return flow.flow.throughput.released.weeks.filter((n): n is number => n !== null);
  } catch {
    return null;
  }
}

/** The title prefixes that name a platform, where the tracker is set to show such stories together: taken off before a title is held to the name form. */
export function titlePlatforms(config: Pick<Deps['config'], 'tracker'>): PlatformPrefixes[] {
  const set = (
    config.tracker as { platformStories?: { platforms?: Record<string, { prefixes?: string[] }> } }
  ).platformStories?.platforms;
  return Object.entries(set ?? {}).map(([platform, held]) => ({ platform, prefixes: held.prefixes ?? [] }));
}
