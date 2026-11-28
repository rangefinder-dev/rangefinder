import type { Deps } from '@rangefinder-dev/compose';
import {
  applyDecisionFactsAct,
  applyFeatureShapeAct,
  applyShapeAct,
  brief,
  DECISION_FACTS_MARKER,
  type DecisionFactsAct,
  type DecisionFactsNote,
  DecisionFactsNoteSchema,
  decisionFactsNoteLines,
  decisionRecordsNewestFirst,
  type Feature,
  type FeatureShapeAct,
  type FeatureShapeNote,
  FeatureShapeNoteSchema,
  type FeatureShapeResponse,
  featureShapeNoteLines,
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
  type User,
} from '@rangefinder-dev/core';
import {
  newestReadable,
  oneAtATime,
  PortUnavailableError,
  readStructuredNote,
  recordedFor,
  structuredNoteText,
} from '@rangefinder-dev/ports';
import { recordGate } from './gate-log.js';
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

async function readKept(deps: Pick<Deps, 'tracker'>, sliceKey: string): Promise<Kept<ShapeNote>> {
  const picked = newestReadable(
    await deps.tracker.getNote(sliceKey, SHAPE_MARKER),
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

async function readKeptFeature(
  deps: Pick<Deps, 'tracker'>,
  featureKey: string,
): Promise<Kept<FeatureShapeNote>> {
  const held = (await deps.tracker.getFeatureNote?.(featureKey, FEATURE_SHAPE_MARKER)) ?? null;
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
): Promise<Kept<DecisionFactsNote>> {
  const held = (await deps.tracker.getFeatureNote?.(featureKey, DECISION_FACTS_MARKER)) ?? null;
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
): Promise<FeatureShapeResponse> {
  const answer = featurePage(deps, feature, kept);
  const links = kept.note?.decisionRecords ?? [];
  // Nothing more is read for a feature with no decision record linked.
  if (links.length === 0) return { ...answer, decisionRecords: [] };
  const facts = await readKeptFacts(deps, feature.key);
  return {
    ...answer,
    decisionRecords: decisionRecordsNewestFirst(links, facts.note?.facts ?? null),
    notices: [...answer.notices, ...(facts.problem ? [facts.problem] : [])].slice(0, 5),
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
    if (!(shape.note?.decisionRecords ?? []).some((one) => one.url === act.url)) {
      throw new ShapeRequestError(
        'shape_refused',
        400,
        'No decision record with that address is linked on this feature. Link it first.',
      );
    }
    const kept = await readKeptFacts(deps, feature.key);
    if (kept.blocked) throw new ShapeRequestError('note_unreadable', 409, kept.problem ?? FACTS_UNREADABLE);
    const done = applyDecisionFactsAct(kept.note, feature.key, act, {
      by: actorName(user),
      at: deps.clock.now().toISOString(),
    });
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

/** A feature's links: its journey and its decision records. Reads only. */
export async function readFeatureShape(
  deps: Pick<Deps, 'tracker' | 'trackerWriter'>,
  featureKey: string,
): Promise<FeatureShapeResponse> {
  const feature = await featureOrFail(deps, featureKey);
  return featurePageWithFacts(deps, feature, await readKeptFeature(deps, feature.key));
}

async function page(
  deps: Pick<Deps, 'tracker' | 'trackerWriter'>,
  slice: Slice,
  kept: Kept<ShapeNote>,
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
  return {
    canWrite: deps.trackerWriter !== null,
    shape: kept.note,
    conditions: shapeReadyConditions(kept.note ?? (kept.problem ? 'unreadable' : null)),
    feature,
    notices: kept.problem ? [kept.problem] : [],
  };
}

/** What a slice's page shows of its shape. Reads only. */
export async function readShape(
  deps: Pick<Deps, 'tracker' | 'trackerWriter'>,
  sliceKey: string,
): Promise<ShapeResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  return page(deps, slice, await readKept(deps, slice.key));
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
