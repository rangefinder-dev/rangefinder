import type { Deps } from '@rangefinder-dev/compose';
import {
  applyDecisionFactsAct,
  applyFeatureShapeAct,
  applyLinkCheckAct,
  applyShapeAct,
  type BoardLinkChecks,
  type BoardLinkReach,
  brief,
  DECISION_FACTS_MARKER,
  type DecisionFactsAct,
  type DecisionFactsNote,
  DecisionFactsNoteSchema,
  daysBetween,
  decisionFactsNoteLines,
  decisionRecordsNewestFirst,
  type Feature,
  type FeatureShapeAct,
  type FeatureShapeNote,
  FeatureShapeNoteSchema,
  type FeatureShapeResponse,
  featureShapeNoteLines,
  LINK_CHECKS_MARKER,
  type LinkCheckAct,
  type LinkChecksNote,
  LinkChecksNoteSchema,
  linkCheckDue,
  linkChecksNoteLines,
  linkChecksShown,
  MAX_SHAPES_READ,
  type ShapeAct,
  type ShapeForReady,
  type ShapeNote,
  ShapeNoteSchema,
  type ShapeResponse,
  type ShapesResponse,
  type Slice,
  shapeNoteLines,
  shapeReadyConditions,
  timeBoxStatus,
  type User,
} from '@rangefinder-dev/core';
import {
  newestReadable,
  oneAtATime,
  PortUnavailableError,
  readStructuredNote,
  recordedFor,
  structuredNoteText,
  type TrackerNote,
} from '@rangefinder-dev/ports';
import { recordGate } from './gate-log.js';
import type { LinkReach, LinkReader } from './link-reach.js';
import { inBatches } from './slices.js';

/*
 * Shape: what is kept of a slice's shaping, and of its feature's. On the slice, a note of its
 * own kind holding a link to the design and one to the solution design (or a line saying why
 * none is needed), the designer's and the technical lead's names, and the last few links that
 * were replaced. On the feature's own ticket, a note holding a link to its journey and links to
 * its decision records.
 *
 * Each is written through the same writer as every other note, so only where tracker.writes is
 * on, for the person who acted, one act at a time, and for a slice shown from several stories
 * in the same way as its other notes that are one thing at a time. A note that cannot be read
 * is never written over.
 *
 * A link is shown and never fetched. Nothing in this file, or anywhere, reads what one points
 * at: no request is made to a link's host and the document store is never asked about one.
 */

export const SHAPE_MARKER = 'shape';
export const FEATURE_SHAPE_MARKER = 'feature-shape';

const UNREADABLE =
  'There is a shape note on the ticket that Rangefinder could not read: it was written by a newer version, or it is damaged. It is left as it is, and nothing is written over it.';
const OF_ANOTHER =
  'The shape note on this ticket names another slice, so it is not this slice’s. It is left as it is, and nothing is written over it.';
const EARLIEST_DROPPED = 'The earliest of the earlier links is no longer kept.';
const NOT_KEPT =
  'The shape could not be read back from the ticket as it was written. Read the page again before trying once more.';
const AT_ONCE = 4;

/** A request about a shape that cannot be done as asked. */
export class ShapeRequestError extends Error {
  constructor(
    readonly code:
      | 'slice_not_found'
      | 'feature_not_found'
      | 'writes_off'
      | 'note_unreadable'
      | 'shape_refused'
      | 'not_kept',
    readonly status: 400 | 404 | 409 | 502,
    readonly reason?: string,
  ) {
    super(code);
    this.name = 'ShapeRequestError';
  }
}

const parseSlice = (text: string): ShapeNote | null => {
  const read = ShapeNoteSchema.safeParse(readStructuredNote(text));
  return read.success ? read.data : null;
};
const parseFeature = (text: string): FeatureShapeNote | null => {
  const read = FeatureShapeNoteSchema.safeParse(readStructuredNote(text));
  return read.success ? read.data : null;
};

interface Kept<T> {
  note: T | null;
  /** Why nothing is shown although a note is there. */
  problem: string | null;
  /** Notes of the kind that do not read, where the tracker knows each by an id: a write goes beside them. */
  spare: string[];
  /** True when a note is there that cannot be read and cannot be spared: a write is then refused. */
  blocked: boolean;
}

/**
 * A slice's shape note and its note of link checks, read in one reading of the ticket where the
 * tracker can read several notes at once. Nothing is read until one is asked for.
 */
function sliceNotesOnce(deps: Pick<Deps, 'tracker'>, sliceKey: string): FeatureNotes {
  let all: Promise<Record<string, TrackerNote | null>> | undefined;
  return async (marker) => {
    if (deps.tracker.getNotes) {
      all ??= deps.tracker.getNotes(sliceKey, [SHAPE_MARKER, LINK_CHECKS_MARKER]);
      return (await all)[marker] ?? null;
    }
    return deps.tracker.getNote(sliceKey, marker);
  };
}

async function readKept(
  deps: Pick<Deps, 'tracker'>,
  sliceKey: string,
  notes?: FeatureNotes,
): Promise<Kept<ShapeNote>> {
  const picked = newestReadable(
    notes ? await notes(SHAPE_MARKER) : await deps.tracker.getNote(sliceKey, SHAPE_MARKER),
    (text) => parseSlice(text) !== null,
  );
  const spare = picked.damaged.map((one) => one.id);
  const problem = picked.damaged.length > 0 ? UNREADABLE : null;
  if (!picked.note) return { note: null, problem, spare, blocked: false };
  const note = parseSlice(picked.note.text);
  // One note of the kind, and it does not read: it cannot be spared, so nothing is written.
  if (!note) return { note: null, problem: UNREADABLE, spare, blocked: true };
  if (!recordedFor(picked.note, sliceKey, note.sliceKey)) {
    return { note: null, problem: OF_ANOTHER, spare, blocked: true };
  }
  return { note, problem, spare, blocked: false };
}

/** A feature's notes by marker. */
type FeatureNotes = (marker: string) => Promise<TrackerNote | null>;

/**
 * The notes kept on a feature's own ticket (its shape, what is recorded of its decision
 * records, its link checks), read once for all three where the tracker can: one listing of the
 * ticket's comments however many of them are then asked for. Nothing is read until one is.
 */
function featureNotesOnce(deps: Pick<Deps, 'tracker'>, featureKey: string): FeatureNotes {
  const markers = [FEATURE_SHAPE_MARKER, DECISION_FACTS_MARKER, LINK_CHECKS_MARKER];
  let all: Promise<Record<string, TrackerNote | null>> | undefined;
  return async (marker) => {
    if (deps.tracker.getFeatureNotes) {
      all ??= deps.tracker.getFeatureNotes(featureKey, markers);
      return (await all)[marker] ?? null;
    }
    return (await deps.tracker.getFeatureNote?.(featureKey, marker)) ?? null;
  };
}

async function readKeptFeature(
  deps: Pick<Deps, 'tracker'>,
  featureKey: string,
  notes: FeatureNotes = featureNotesOnce(deps, featureKey),
): Promise<Kept<FeatureShapeNote>> {
  const held = await notes(FEATURE_SHAPE_MARKER);
  if (!held) return { note: null, problem: null, spare: [], blocked: false };
  const note = parseFeature(held.text);
  if (!note || note.featureKey !== featureKey) {
    return { note: null, problem: UNREADABLE, spare: [], blocked: true };
  }
  return { note, problem: null, spare: [], blocked: false };
}

/**
 * What the ready conditions read of a slice's shape: its note, null when it has none, and
 * `unreadable` when one is there that does not read. One reading of the slice's notes.
 */
export async function shapeForReady(
  deps: Pick<Deps, 'tracker'>,
  sliceKey: string,
): Promise<ShapeForReady | null | 'unreadable'> {
  const kept = await readKept(deps, sliceKey);
  return kept.note ?? (kept.problem ? 'unreadable' : null);
}

/**
 * The links kept for a slice and its feature, as text: each one's label and address. For a
 * model that is asked about the specification. Reads the two notes and nothing else: no link is
 * followed. A note that cannot be read, or a tracker that cannot be reached, gives no links.
 */
export async function shapeLinksFor(
  deps: Pick<Deps, 'tracker'>,
  slice: Pick<Slice, 'key' | 'featureKey'>,
): Promise<{
  decisionRecords: Array<{ url: string; label?: string | undefined }>;
  journey?: { url: string; label?: string | undefined };
  design?: { url: string; label?: string | undefined };
  solutionDesign?: { url: string; label?: string | undefined };
}> {
  const plain = (link: { url: string; label?: string | undefined }) => ({
    url: link.url,
    ...(link.label ? { label: link.label } : {}),
  });
  const quiet = async <T>(read: () => Promise<Kept<T>>): Promise<T | null> => {
    try {
      return (await read()).note;
    } catch (error) {
      if (error instanceof PortUnavailableError) return null;
      throw error;
    }
  };
  const own = await quiet(() => readKept(deps, slice.key));
  const featureKey = slice.featureKey;
  const feature = featureKey === null ? null : await quiet(() => readKeptFeature(deps, featureKey));
  return {
    decisionRecords: (feature?.decisionRecords ?? []).map(plain),
    ...(feature?.journey ? { journey: plain(feature.journey) } : {}),
    ...(own?.design ? { design: plain(own.design) } : {}),
    ...(own?.solutionDesign ? { solutionDesign: plain(own.solutionDesign) } : {}),
  };
}

const actorName = (user: User): string =>
  brief(user.name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' '), 80) || 'a signed-in person';

async function sliceOrFail(deps: Pick<Deps, 'tracker'>, key: string): Promise<Slice> {
  const slice = await deps.tracker.getSlice(key);
  if (!slice) throw new ShapeRequestError('slice_not_found', 404);
  return slice;
}

async function featureOrFail(deps: Pick<Deps, 'tracker'>, key: string): Promise<Feature> {
  const feature = await deps.tracker.getFeature(key);
  if (!feature) throw new ShapeRequestError('feature_not_found', 404);
  return feature;
}

function featurePage(
  deps: Pick<Deps, 'tracker' | 'trackerWriter'>,
  feature: Feature,
  kept: Kept<FeatureShapeNote>,
): FeatureShapeResponse {
  return {
    canWrite:
      deps.trackerWriter?.upsertFeatureNote !== undefined && deps.tracker.getFeatureNote !== undefined,
    feature: { key: feature.key, title: feature.title },
    shape: kept.note,
    notices: kept.problem ? [kept.problem] : [],
  };
}

const FACTS_UNREADABLE =
  'There is a note of decision records on this feature that Rangefinder could not read: it was written by a newer version, or it is damaged. It is left as it is, nothing is written over it, and the day and the decision of each record are not shown.';

/** What is recorded of the feature's decision records: the note beside its shape note. */
async function readKeptFacts(
  deps: Pick<Deps, 'tracker'>,
  featureKey: string,
  notes: FeatureNotes = featureNotesOnce(deps, featureKey),
): Promise<Kept<DecisionFactsNote>> {
  const held = await notes(DECISION_FACTS_MARKER);
  if (!held) return { note: null, problem: null, spare: [], blocked: false };
  const read = DecisionFactsNoteSchema.safeParse(readStructuredNote(held.text));
  if (!read.success || read.data.featureKey !== featureKey) {
    return { note: null, problem: FACTS_UNREADABLE, spare: [], blocked: true };
  }
  return { note: read.data, problem: null, spare: [], blocked: false };
}

/** The feature's page with what is recorded of its decision records beside its links. */
async function featurePageWithFacts(
  deps: Pick<Deps, 'tracker' | 'trackerWriter'>,
  feature: Feature,
  kept: Kept<FeatureShapeNote>,
  notes: FeatureNotes = featureNotesOnce(deps, feature.key),
): Promise<FeatureShapeResponse> {
  const answer = featurePage(deps, feature, kept);
  const links = kept.note?.decisionRecords ?? [];
  // Nothing more is read for a feature with no link at all: no note of checks, no note of records.
  if (links.length === 0 && !kept.note?.journey) return { ...answer, decisionRecords: [], checks: {} };
  const checks = await readKeptChecks(deps, 'feature', feature.key, notes);
  const facts = links.length > 0 ? await readKeptFacts(deps, feature.key, notes) : null;
  return {
    ...answer,
    decisionRecords: decisionRecordsNewestFirst(links, facts?.note?.facts ?? null),
    checks: linkChecksShown(checks.note),
    notices: [
      ...answer.notices,
      ...(facts?.problem ? [facts.problem] : []),
      ...(checks.problem ? [checks.problem] : []),
    ].slice(0, 5),
  };
}

/**
 * One person's explicit act: the day a linked decision record was decided, and its decision in
 * one line. Kept in a note of its own kind beside the feature's shape note, which is not
 * touched. Only for an address that is linked now.
 */
export async function actOnDecisionFacts(
  deps: Pick<Deps, 'tracker' | 'trackerWriter' | 'clock'>,
  featureKey: string,
  act: DecisionFactsAct,
  user: User,
): Promise<FeatureShapeResponse> {
  const feature = await featureOrFail(deps, featureKey);
  const writer = deps.trackerWriter;
  if (!writer?.upsertFeatureNote || !deps.tracker.getFeatureNote) {
    throw new ShapeRequestError('writes_off', 409);
  }
  const write = writer.upsertFeatureNote.bind(writer);
  return oneAtATime(`${DECISION_FACTS_MARKER}\u0001${feature.key}`, async () => {
    deps.tracker.forgetNotes?.();
    const shape = await readKeptFeature(deps, feature.key);
    const linked = (shape.note?.decisionRecords ?? []).map((one) => one.url);
    // Describing is for a record linked now. Taking away what was recorded is for any address.
    const takesAway = act.decidedOn === undefined && act.decision === undefined;
    if (!takesAway && !linked.includes(act.url)) {
      throw new ShapeRequestError(
        'shape_refused',
        400,
        'No decision record with that address is linked on this feature. Link it first.',
      );
    }
    const kept = await readKeptFacts(deps, feature.key);
    if (kept.blocked) throw new ShapeRequestError('note_unreadable', 409, kept.problem ?? FACTS_UNREADABLE);
    const done = applyDecisionFactsAct(
      kept.note,
      feature.key,
      act,
      { by: actorName(user), at: deps.clock.now().toISOString() },
      linked,
    );
    if (!done.ok) throw new ShapeRequestError('shape_refused', 400, done.reason);
    const words = decisionFactsNoteLines(done.note);
    let written: Awaited<ReturnType<typeof write>>;
    try {
      written = await write(feature.key, {
        marker: DECISION_FACTS_MARKER,
        text: structuredNoteText(words.summary, done.note, words.more),
        actor: user,
      });
    } finally {
      deps.tracker.forget?.();
    }
    if (written === null) throw new ShapeRequestError('feature_not_found', 404);
    const back = await readKeptFacts(deps, feature.key);
    if (back.note?.at !== done.note.at || back.note.by !== done.note.by) {
      throw new ShapeRequestError('not_kept', 502, NOT_KEPT);
    }
    const answer = await featurePageWithFacts(deps, feature, shape);
    return done.dropped
      ? {
          ...answer,
          notices: [...answer.notices, 'The earliest of the earlier entries is no longer kept.'].slice(0, 5),
        }
      : answer;
  });
}

const EARLIEST_CHECK_DROPPED = 'The earliest of the earlier checks is no longer kept.';
const CHECKS_UNREADABLE =
  'There is a note of link checks on the ticket that Rangefinder could not read: it was written by a newer version, or it is damaged. It is left as it is, nothing is written over it, and no check is shown.';

/** When the links kept on a slice's ticket, or a feature's, were last checked: the note beside the shape note. */
async function readKeptChecks(
  deps: Pick<Deps, 'tracker'>,
  kind: 'slice' | 'feature',
  key: string,
  notes: FeatureNotes = featureNotesOnce(deps, key),
  /** For a slice: its notes as read with its shape note, where they were. */
  sliceNotes?: FeatureNotes,
): Promise<Kept<LinkChecksNote>> {
  const parse = (text: string): LinkChecksNote | null => {
    const read = LinkChecksNoteSchema.safeParse(readStructuredNote(text));
    return read.success ? read.data : null;
  };
  if (kind === 'feature') {
    const held = await notes(LINK_CHECKS_MARKER);
    if (!held) return { note: null, problem: null, spare: [], blocked: false };
    const note = parse(held.text);
    if (!note || note.on !== key) return { note: null, problem: CHECKS_UNREADABLE, spare: [], blocked: true };
    return { note, problem: null, spare: [], blocked: false };
  }
  const picked = newestReadable(
    sliceNotes ? await sliceNotes(LINK_CHECKS_MARKER) : await deps.tracker.getNote(key, LINK_CHECKS_MARKER),
    (text) => parse(text) !== null,
  );
  const spare = picked.damaged.map((one) => one.id);
  const problem = picked.damaged.length > 0 ? CHECKS_UNREADABLE : null;
  if (!picked.note) return { note: null, problem, spare, blocked: false };
  const note = parse(picked.note.text);
  if (!note || !recordedFor(picked.note, key, note.on)) {
    return { note: null, problem: CHECKS_UNREADABLE, spare, blocked: true };
  }
  return { note, problem, spare, blocked: false };
}

/**
 * One person's explicit act: a linked document was checked against the code or the system on a
 * day. Only for a link the ticket holds now. Kept in a note of its own kind beside the shape
 * note, which is not touched. Rangefinder checks nothing itself: a link is never read.
 */
export async function recordLinkCheck(
  deps: Pick<Deps, 'tracker' | 'trackerWriter' | 'clock'>,
  kind: 'slice' | 'feature',
  key: string,
  act: LinkCheckAct,
  user: User,
): Promise<ShapeResponse | FeatureShapeResponse> {
  const writer = deps.trackerWriter;
  const slice = kind === 'slice' ? await sliceOrFail(deps, key) : null;
  const feature = kind === 'feature' ? await featureOrFail(deps, key) : null;
  const own = slice?.key ?? feature?.key ?? key;
  if (!writer || (kind === 'feature' && (!writer.upsertFeatureNote || !deps.tracker.getFeatureNote))) {
    throw new ShapeRequestError('writes_off', 409);
  }
  return oneAtATime(`${LINK_CHECKS_MARKER}\u0001${own}`, async () => {
    deps.tracker.forgetNotes?.();
    const sliceShape = slice ? await readKept(deps, own) : null;
    const featureShape = feature ? await readKeptFeature(deps, own) : null;
    const urls = [
      sliceShape?.note?.design?.url,
      sliceShape?.note?.solutionDesign?.url,
      featureShape?.note?.journey?.url,
      ...(featureShape?.note?.decisionRecords ?? []).map((one) => one.url),
    ].filter((url): url is string => url !== undefined);
    if (!urls.includes(act.url)) {
      throw new ShapeRequestError(
        'shape_refused',
        400,
        'No link with that address is kept here. Link it first.',
      );
    }
    const kept = await readKeptChecks(deps, kind, own);
    if (kept.blocked) throw new ShapeRequestError('note_unreadable', 409, kept.problem ?? CHECKS_UNREADABLE);
    // A check of a link no longer on the ticket is moved to the earlier history by this write.
    const done = applyLinkCheckAct(
      kept.note,
      kept.note?.on ?? own,
      act,
      { by: actorName(user), at: deps.clock.now().toISOString() },
      urls,
    );
    if (!done.ok) throw new ShapeRequestError('shape_refused', 400, done.reason);
    const words = linkChecksNoteLines(done.note);
    const input = {
      marker: LINK_CHECKS_MARKER,
      text: structuredNoteText(words.summary, done.note, words.more),
      actor: user,
    };
    let written: unknown;
    try {
      written =
        kind === 'feature'
          ? await writer.upsertFeatureNote?.(own, input)
          : await writer.upsertNote(own, {
              ...input,
              ...(kept.spare.length > 0 ? { spare: kept.spare } : {}),
            });
    } finally {
      deps.tracker.forget?.();
    }
    if (written === null || written === undefined) {
      throw new ShapeRequestError(kind === 'feature' ? 'feature_not_found' : 'slice_not_found', 404);
    }
    const back = await readKeptChecks(deps, kind, own);
    if (back.note?.at !== done.note.at || back.note.by !== done.note.by) {
      throw new ShapeRequestError('not_kept', 502, NOT_KEPT);
    }
    // An earlier check let go to make room is said, never dropped in silence.
    const said = <T extends { notices: string[] }>(answer: T): T =>
      done.dropped ? { ...answer, notices: [...answer.notices, EARLIEST_CHECK_DROPPED].slice(0, 5) } : answer;
    if (slice && sliceShape) {
      await recordGate(deps, own, `Shape: ${brief(done.did, 200)}`, user);
      return said(await page(deps, slice, sliceShape));
    }
    return said(await featurePageWithFacts(deps, feature as Feature, featureShape as Kept<FeatureShapeNote>));
  });
}

/** How many slices' and features' links one walk looks at. More are counted as not looked at. */
export const MAX_LINK_CHECK_SLICES = 30;
export const MAX_LINK_CHECK_FEATURES = 10;
const MAX_LINK_LINES = 40;

/**
 * For Walk the board: the linked documents never checked against the code or the system, or
 * last checked more than `days` days ago. The slices listed, in the order given, at most 30,
 * and their features, at most 10: the rest are counted as not looked at. A ticket whose notes
 * cannot be read is counted so too, never taken for one with nothing due. Advice only.
 */
export async function boardLinkChecks(
  deps: Pick<Deps, 'tracker' | 'clock'>,
  slices: readonly Pick<Slice, 'key' | 'featureKey'>[],
  days: number,
  /** Where links are read: which of them still answer. Left out: no link is read, as before. */
  reading?: { reader: LinkReader; maxLinks: number },
): Promise<BoardLinkChecks> {
  const today = deps.clock.now().toISOString().slice(0, 10);
  const looked = slices.slice(0, MAX_LINK_CHECK_SLICES);
  const featureKeys = [...new Set(looked.flatMap((slice) => (slice.featureKey ? [slice.featureKey] : [])))];
  const lookedFeatures = featureKeys.slice(0, MAX_LINK_CHECK_FEATURES);
  let notLookedAt = slices.length - looked.length + (featureKeys.length - lookedFeatures.length);
  const lines: BoardLinkChecks['lines'] = [];
  const fresh: BoardLinkChecks['fresh'] = [];
  const name = (link: { url: string; label?: string | undefined }): string => {
    if (link.label) return link.label.slice(0, 200);
    try {
      return new URL(link.url).host.slice(0, 200);
    } catch {
      return 'a link';
    }
  };
  const everyLink: { key: string; on: 'slice' | 'feature'; what: string; name: string; url: string }[] = [];
  const due = (
    key: string,
    on: 'slice' | 'feature',
    what: string,
    link: { url: string; label?: string | undefined; at: string } | undefined,
    checks: LinkChecksNote | null,
  ) => {
    if (!link) return;
    everyLink.push({ key, on, what, name: name(link), url: link.url });
    const checkedOn = checks?.checks.find((one) => one.url === link.url)?.checkedOn ?? null;
    const linkedOn = link.at.slice(0, 10);
    const state = linkCheckDue(checkedOn, today, days, linkedOn);
    if (state === null) return;
    const line = { key, on, what, name: name(link), checkedOn, linkedDaysAgo: daysBetween(linkedOn, today) };
    // Recorded within the window and never checked: new, and listed apart from what is overdue.
    (state === 'new' ? fresh : lines).push(line);
  };
  const one = async (kind: 'slice' | 'feature', key: string): Promise<void> => {
    try {
      if (kind === 'slice') {
        const notes = sliceNotesOnce(deps, key);
        const shape = await readKept(deps, key, notes);
        if (shape.problem && !shape.note) {
          notLookedAt += 1;
          return;
        }
        if (!shape.note?.design && !shape.note?.solutionDesign) return;
        const checks = await readKeptChecks(deps, 'slice', key, undefined, notes);
        if (checks.blocked) {
          notLookedAt += 1;
          return;
        }
        due(key, 'slice', 'design', shape.note.design, checks.note);
        due(key, 'slice', 'solution design', shape.note.solutionDesign, checks.note);
        return;
      }
      const notes = featureNotesOnce(deps, key);
      const shape = await readKeptFeature(deps, key, notes);
      if (shape.blocked) {
        notLookedAt += 1;
        return;
      }
      const records = shape.note?.decisionRecords ?? [];
      if (!shape.note?.journey && records.length === 0) return;
      const checks = await readKeptChecks(deps, 'feature', key, notes);
      if (checks.blocked) {
        notLookedAt += 1;
        return;
      }
      due(key, 'feature', 'journey', shape.note?.journey, checks.note);
      for (const record of records) due(key, 'feature', 'decision record', record, checks.note);
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      notLookedAt += 1;
    }
  };
  // In order, a few at a time: the lines come out in the order the slices were given.
  for (const key of looked.map((slice) => slice.key)) await one('slice', key);
  for (const key of lookedFeatures) await one('feature', key);
  const reach = reading ? await reachOf(reading, everyLink) : undefined;
  return {
    ...(reach ? { reach } : {}),
    days,
    lines: lines.slice(0, MAX_LINK_LINES),
    fresh: fresh.slice(0, MAX_LINK_LINES),
    more: Math.max(0, lines.length - MAX_LINK_LINES),
    freshMore: Math.max(0, fresh.length - MAX_LINK_LINES),
    notLookedAt,
  };
}

/** How many calls for links are open at once. */
const LINK_READ_CONCURRENCY = 4;

/**
 * Reads the distinct addresses among `links`, at most `maxLinks` of them, a few at a time, and lists
 * the links whose address moved, is gone, refuses access or could not be reached. An address read
 * for several links is read once. Never throws: a reader that fails is a link that was not read.
 */
async function reachOf(
  reading: { reader: LinkReader; maxLinks: number },
  links: readonly { key: string; on: 'slice' | 'feature'; what: string; name: string; url: string }[],
): Promise<BoardLinkReach> {
  const urls = [...new Set(links.map((link) => link.url))];
  const chosen = urls.slice(0, reading.maxLinks);
  const answers = new Map<string, LinkReach>();
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let at = next++; at < chosen.length; at = next++) {
      const url = chosen[at];
      if (url === undefined) continue;
      try {
        answers.set(url, await reading.reader.read(url));
      } catch {
        answers.set(url, { state: 'not_read', words: 'The link was not read.' });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(LINK_READ_CONCURRENCY, chosen.length) }, worker));
  const problems: BoardLinkReach['problems'] = [];
  for (const link of links) {
    const answer = answers.get(link.url);
    if (!answer || answer.state === 'ok' || answer.state === 'not_read') continue;
    problems.push({
      key: link.key,
      on: link.on,
      what: link.what,
      name: link.name,
      state: answer.state,
      words: answer.words,
    });
  }
  const notRead =
    urls.length - chosen.length + [...answers.values()].filter((one) => one.state === 'not_read').length;
  return {
    read: answers.size - [...answers.values()].filter((one) => one.state === 'not_read').length,
    notRead,
    problems: problems.slice(0, MAX_LINK_LINES),
    more: Math.max(0, problems.length - MAX_LINK_LINES),
  };
}

/** A feature's links: its journey and its decision records. Reads only. */
export async function readFeatureShape(
  deps: Pick<Deps, 'tracker' | 'trackerWriter'>,
  featureKey: string,
): Promise<FeatureShapeResponse> {
  const feature = await featureOrFail(deps, featureKey);
  // The feature's three notes come from one reading of its ticket.
  const notes = featureNotesOnce(deps, feature.key);
  return featurePageWithFacts(deps, feature, await readKeptFeature(deps, feature.key, notes), notes);
}

async function page(
  deps: Pick<Deps, 'tracker' | 'trackerWriter' | 'clock'>,
  slice: Slice,
  kept: Kept<ShapeNote>,
  notes?: FeatureNotes,
): Promise<ShapeResponse> {
  let feature: FeatureShapeResponse | null = null;
  if (slice.featureKey !== null) {
    try {
      feature = await readFeatureShape(deps, slice.featureKey);
    } catch (error) {
      // The feature's links are beside the slice's shape, never in its way.
      if (!(error instanceof ShapeRequestError) && !(error instanceof PortUnavailableError)) throw error;
    }
  }
  // The checks of the slice's own links: from the same listing of the ticket's comments.
  const checks = await readKeptChecks(deps, 'slice', slice.key, undefined, notes);
  return {
    canWrite: deps.trackerWriter !== null,
    shape: kept.note,
    conditions: shapeReadyConditions(kept.note ?? (kept.problem ? 'unreadable' : null)),
    spike: slice.kind === 'spike',
    timeBox:
      slice.kind === 'spike' && kept.note?.timeBox
        ? timeBoxStatus(kept.note.timeBox, deps.clock.now().toISOString().slice(0, 10))
        : null,
    feature,
    checks: linkChecksShown(checks.note),
    notices: [...(kept.problem ? [kept.problem] : []), ...(checks.problem ? [checks.problem] : [])],
  };
}

/** What a slice's page shows of its shape. Reads only. */
export async function readShape(
  deps: Pick<Deps, 'tracker' | 'trackerWriter' | 'clock'>,
  sliceKey: string,
): Promise<ShapeResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  // The shape note and the link checks come from one reading of the slice's notes.
  const notes = sliceNotesOnce(deps, slice.key);
  return page(deps, slice, await readKept(deps, slice.key, notes), notes);
}

/**
 * One person's explicit act on a slice's shape. The note is read, the act applied, and the note
 * written in place of the one read. A note that cannot be read is never written over: where the
 * tracker can tell it apart the new one goes beside it, and otherwise the act is refused.
 */
export async function actOnShape(
  deps: Pick<Deps, 'tracker' | 'trackerWriter' | 'clock'>,
  sliceKey: string,
  act: ShapeAct,
  user: User,
): Promise<ShapeResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  const writer = deps.trackerWriter;
  if (!writer) throw new ShapeRequestError('writes_off', 409);
  if (act.type === 'set-time-box' && slice.kind !== 'spike') {
    throw new ShapeRequestError(
      'shape_refused',
      400,
      'A time box is for a spike. This is not marked as one.',
    );
  }
  return oneAtATime(`${SHAPE_MARKER}\u0001${slice.key}`, async () => {
    deps.tracker.forgetNotes?.();
    const kept = await readKept(deps, slice.key);
    if (kept.blocked) throw new ShapeRequestError('note_unreadable', 409, kept.problem ?? UNREADABLE);
    const done = applyShapeAct(kept.note, kept.note?.sliceKey ?? slice.key, act, {
      by: actorName(user),
      at: deps.clock.now().toISOString(),
    });
    if (!done.ok) throw new ShapeRequestError('shape_refused', 400, done.reason);
    const words = shapeNoteLines(done.note);
    let written: Awaited<ReturnType<typeof writer.upsertNote>>;
    try {
      written = await writer.upsertNote(slice.key, {
        marker: SHAPE_MARKER,
        text: structuredNoteText(words.summary, done.note, words.more),
        actor: user,
        ...(kept.spare.length > 0 ? { spare: kept.spare } : {}),
      });
    } finally {
      deps.tracker.forget?.();
    }
    if (written === null) throw new ShapeRequestError('slice_not_found', 404);
    // What is answered is what the ticket now holds; and it must be this act's.
    const back = await readKept(deps, slice.key);
    if (back.note?.at !== done.note.at || back.note.by !== done.note.by) {
      throw new ShapeRequestError('not_kept', 502, NOT_KEPT);
    }
    await recordGate(deps, slice.key, `Shape: ${brief(done.did, 200)}`, user);
    const answer = await page(deps, slice, back);
    return done.dropped ? { ...answer, notices: [...answer.notices, EARLIEST_DROPPED].slice(0, 5) } : answer;
  });
}

/** One person's explicit act on a feature's links: kept as one note on the feature's own ticket. */
export async function actOnFeatureShape(
  deps: Pick<Deps, 'tracker' | 'trackerWriter' | 'clock'>,
  featureKey: string,
  act: FeatureShapeAct,
  user: User,
): Promise<FeatureShapeResponse> {
  const feature = await featureOrFail(deps, featureKey);
  const writer = deps.trackerWriter;
  if (!writer?.upsertFeatureNote || !deps.tracker.getFeatureNote) {
    throw new ShapeRequestError('writes_off', 409);
  }
  const write = writer.upsertFeatureNote.bind(writer);
  return oneAtATime(`${FEATURE_SHAPE_MARKER}\u0001${feature.key}`, async () => {
    deps.tracker.forgetNotes?.();
    const kept = await readKeptFeature(deps, feature.key);
    if (kept.blocked) throw new ShapeRequestError('note_unreadable', 409, kept.problem ?? UNREADABLE);
    const done = applyFeatureShapeAct(kept.note, feature.key, act, {
      by: actorName(user),
      at: deps.clock.now().toISOString(),
    });
    if (!done.ok) throw new ShapeRequestError('shape_refused', 400, done.reason);
    const words = featureShapeNoteLines(done.note);
    let written: Awaited<ReturnType<typeof write>>;
    try {
      written = await write(feature.key, {
        marker: FEATURE_SHAPE_MARKER,
        text: structuredNoteText(words.summary, done.note, words.more),
        actor: user,
      });
    } finally {
      deps.tracker.forget?.();
    }
    if (written === null) throw new ShapeRequestError('feature_not_found', 404);
    const back = await readKeptFeature(deps, feature.key);
    if (back.note?.at !== done.note.at || back.note.by !== done.note.by) {
      throw new ShapeRequestError('not_kept', 502, NOT_KEPT);
    }
    const answer = await featurePageWithFacts(deps, feature, back);
    return done.dropped ? { ...answer, notices: [...answer.notices, EARLIEST_DROPPED].slice(0, 5) } : answer;
  });
}

/** The shape notes of the slices named, each read once, a few at a time. A slice that cannot be read has none. */
export async function shapeNotesOf(
  deps: Pick<Deps, 'tracker'>,
  keys: readonly string[],
): Promise<Map<string, ShapeNote | 'unreadable'>> {
  const found = new Map<string, ShapeNote | 'unreadable'>();
  const read = await inBatches(keys, AT_ONCE, async (key) => {
    try {
      const kept = await readKept(deps, key);
      return kept.note ?? (kept.problem ? ('unreadable' as const) : null);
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
 * The designer and the technical lead of several slices, for the Upstream board's cards: at
 * most MAX_SHAPES_READ are read, in the order asked, and the rest are counted.
 */
export async function shapesFor(
  deps: Pick<Deps, 'tracker'>,
  keys: readonly string[],
): Promise<ShapesResponse> {
  const wanted = [...new Set(keys)];
  const looked = wanted.slice(0, MAX_SHAPES_READ);
  const notes = await shapeNotesOf(deps, looked);
  return {
    shapes: Object.fromEntries(
      [...notes].flatMap(([key, note]) =>
        note === 'unreadable'
          ? []
          : [[key, { designer: note.designer ?? null, technicalLead: note.technicalLead ?? null }]],
      ),
    ),
    notRead: wanted.length - looked.length,
  };
}
