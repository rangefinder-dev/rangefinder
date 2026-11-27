import type { Deps } from '@rangefinder-dev/compose';
import {
  brief,
  compareRank,
  MAX_EARLIER_POSITION_WHYS,
  MAX_POSITION_WHYS_READ,
  POSITION_WHY_VERSION,
  type PositionWhy,
  type PositionWhyNote,
  PositionWhyNoteSchema,
  type PositionWhyResponse,
  type PositionWhysResponse,
  type Slice,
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
import { compareSliceKeys, inBatches } from './slices.js';

/*
 * "Why this position": one line, by a person, on why a slice is ahead of what follows it in the
 * order. A note of its own kind on the slice's ticket, written through the same writer as every
 * other note (so only where tracker.writes is on, for the person who acted, and for a slice
 * shown from several stories in the same way as its other notes).
 *
 * It records the slice just below at the time it was written. Nothing here ever deletes it or
 * brings it up to date: when the order has changed since, the page says what it was ahead of
 * then, and a person writes another if they mean to.
 */

export const POSITION_WHY_MARKER = 'position-why';

const UNREADABLE =
  'There is a note on the ticket saying why this slice is where it is that Rangefinder could not read: it was written by a newer version, or it is damaged. It is left as it is, and nothing is written over it.';
const OF_ANOTHER =
  'The note on this ticket saying why a slice is where it is names another slice, so it is not this slice’s. It is left as it is, and nothing is written over it.';
const EARLIEST_DROPPED = 'The earliest of the earlier reasons is no longer kept.';
const AT_ONCE = 4;

/** A request about a position why that cannot be done as asked. */
export class PositionWhyRequestError extends Error {
  constructor(
    readonly code: 'slice_not_found' | 'writes_off' | 'note_unreadable' | 'not_kept',
    readonly status: 404 | 409 | 502,
    readonly reason?: string,
  ) {
    super(code);
    this.name = 'PositionWhyRequestError';
  }
}

const parse = (text: string): PositionWhyNote | null => {
  const read = PositionWhyNoteSchema.safeParse(readStructuredNote(text));
  return read.success ? read.data : null;
};

interface Kept {
  note: PositionWhyNote | null;
  /** Why nothing is shown although a note is there. */
  problem: string | null;
  /** Notes of the kind that do not read, where the tracker knows each by an id: a write goes beside them. */
  spare: string[];
  /** True when a note is there that cannot be read and cannot be spared: a write is then refused. */
  blocked: boolean;
}

async function readKept(deps: Pick<Deps, 'tracker'>, sliceKey: string): Promise<Kept> {
  const picked = newestReadable(
    await deps.tracker.getNote(sliceKey, POSITION_WHY_MARKER),
    (text) => parse(text) !== null,
  );
  const spare = picked.damaged.map((one) => one.id);
  const problem = picked.damaged.length > 0 ? UNREADABLE : null;
  if (!picked.note) return { note: null, problem, spare, blocked: false };
  const note = parse(picked.note.text);
  // One note of the kind, and it does not read: it cannot be spared, so nothing is written.
  if (!note) return { note: null, problem: UNREADABLE, spare, blocked: true };
  if (!recordedFor(picked.note, sliceKey, note.sliceKey)) {
    return { note: null, problem: OF_ANOTHER, spare, blocked: true };
  }
  return { note, problem, spare, blocked: false };
}

/**
 * The key of the slice just below each slice asked about, in the tracker's own order, among the
 * slices in flight of the same team. Null for a slice with nothing below it; absent for one with
 * no place in the order. Null as a whole when the order could not be read.
 */
async function orderBelow(
  deps: Pick<Deps, 'tracker'>,
  slices: ReadonlyArray<Pick<Slice, 'key'>>,
): Promise<Map<string, string | null> | null> {
  let all: Slice[];
  try {
    all = (await deps.tracker.listSlices({})).slices;
  } catch (error) {
    if (error instanceof PortUnavailableError) return null;
    throw error;
  }
  const below = new Map<string, string | null>();
  for (const { key } of slices) {
    const own = all.find((slice) => slice.key === key);
    if (!own || (own.rank ?? null) === null) continue;
    const ordered = all
      .filter((slice) => (slice.rank ?? null) !== null && slice.owningTeam === own.owningTeam)
      .sort((a, b) => compareRank(a.rank, b.rank) || compareSliceKeys(a.key, b.key));
    below.set(key, ordered[ordered.findIndex((slice) => slice.key === key) + 1]?.key ?? null);
  }
  return below;
}

function shown(note: PositionWhyNote, below: string | null | undefined, earlier = false): PositionWhy {
  return {
    earlier: earlier ? (note.earlier ?? []) : [],
    why: note.why,
    by: note.by,
    at: note.at,
    above: note.above,
    // Only said when it is known: it named a slice, the order was read, and that slice is not the one below now.
    orderChanged: note.above !== null && below !== undefined && below !== note.above,
  };
}

async function sliceOrFail(deps: Pick<Deps, 'tracker'>, key: string): Promise<Slice> {
  const slice = await deps.tracker.getSlice(key);
  if (!slice) throw new PositionWhyRequestError('slice_not_found', 404);
  return slice;
}

async function page(
  deps: Pick<Deps, 'tracker' | 'trackerWriter'>,
  slice: Slice,
): Promise<PositionWhyResponse> {
  const [kept, order] = await Promise.all([readKept(deps, slice.key), orderBelow(deps, [slice])]);
  const below = order?.get(slice.key);
  return {
    canWrite: deps.trackerWriter !== null,
    positionWhy: kept.note ? shown(kept.note, order === null ? undefined : below, true) : null,
    below: below ?? null,
    notices: kept.problem ? [kept.problem] : [],
  };
}

/** What a slice's page shows of why the slice is where it is. Reads only. */
export async function readPositionWhy(
  deps: Pick<Deps, 'tracker' | 'trackerWriter'>,
  sliceKey: string,
): Promise<PositionWhyResponse> {
  return page(deps, await sliceOrFail(deps, sliceKey));
}

/**
 * One person's explicit act: this is why the slice is where it is. Replaces the slice's note of
 * this kind, recording the slice just below it now. A note that cannot be read is never written
 * over: where the tracker can tell it apart the new one goes beside it, and otherwise the act is
 * refused.
 */
export async function writePositionWhy(
  deps: Pick<Deps, 'tracker' | 'trackerWriter' | 'clock'>,
  sliceKey: string,
  why: string,
  user: User,
): Promise<PositionWhyResponse> {
  const slice = await sliceOrFail(deps, sliceKey);
  const writer = deps.trackerWriter;
  if (!writer) throw new PositionWhyRequestError('writes_off', 409);
  return oneAtATime(`${POSITION_WHY_MARKER}\u0001${slice.key}`, async () => {
    deps.tracker.forgetNotes?.();
    const kept = await readKept(deps, slice.key);
    if (kept.blocked) throw new PositionWhyRequestError('note_unreadable', 409, kept.problem ?? UNREADABLE);
    const order = await orderBelow(deps, [slice]);
    const by = brief(user.name.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' '), 80) || 'a signed-in person';
    const note: PositionWhyNote = PositionWhyNoteSchema.parse({
      version: POSITION_WHY_VERSION,
      sliceKey: kept.note?.sliceKey ?? slice.key,
      why: why.trim(),
      by,
      at: deps.clock.now().toISOString(),
      above: order?.get(slice.key) ?? null,
      // The why this one stands in place of is kept, with those before it: the last few, newest first.
      ...(kept.note
        ? {
            earlier: [
              { why: kept.note.why, by: kept.note.by, at: kept.note.at, above: kept.note.above },
              ...(kept.note.earlier ?? []),
            ].slice(0, MAX_EARLIER_POSITION_WHYS),
          }
        : {}),
    });
    let written: Awaited<ReturnType<typeof writer.upsertNote>>;
    try {
      written = await writer.upsertNote(slice.key, {
        marker: POSITION_WHY_MARKER,
        text: structuredNoteText(
          `Why ${slice.key} is ahead of what follows: ${note.why}`,
          note,
          // The earlier ones too, for whoever reads the ticket: as they were written.
          (note.earlier ?? []).length > 0
            ? [
                'Earlier reasons, newest first:',
                ...(note.earlier ?? []).map(
                  (one) =>
                    `- ${one.at.slice(0, 10)}: ${one.why} (${one.by}, when ahead of ${one.above ?? 'nothing'})`,
                ),
              ]
            : [],
        ),
        actor: user,
        ...(kept.spare.length > 0 ? { spare: kept.spare } : {}),
      });
    } finally {
      deps.tracker.forget?.();
    }
    if (written === null) throw new PositionWhyRequestError('slice_not_found', 404);
    // What is answered is what the ticket now holds; and it must be this act's.
    const back = await readKept(deps, slice.key);
    if (back.note?.why !== note.why || back.note.at !== note.at) {
      throw new PositionWhyRequestError(
        'not_kept',
        502,
        'The why could not be read back from the ticket as it was written. Read the page again before trying once more.',
      );
    }
    await recordGate(
      deps,
      slice.key,
      `Why this position: "${brief(note.why, 80)}" (written when ahead of ${note.above ?? 'nothing'})`,
      user,
    );
    const answer = await page(deps, slice);
    // A why let go to make room is said in the answer to the act that let it go.
    const dropped = (kept.note?.earlier ?? []).length >= MAX_EARLIER_POSITION_WHYS;
    return dropped ? { ...answer, notices: [...answer.notices, EARLIEST_DROPPED].slice(0, 5) } : answer;
  });
}

/** Notes of the slices named, each read once, a few at a time. A slice that cannot be read has none. */
async function notesOf(
  deps: Pick<Deps, 'tracker'>,
  keys: readonly string[],
): Promise<Map<string, PositionWhyNote>> {
  const found = new Map<string, PositionWhyNote>();
  const read = await inBatches(keys, AT_ONCE, async (key) => {
    try {
      return (await readKept(deps, key)).note;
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
 * The whys of several slices, for a board: at most MAX_POSITION_WHYS_READ are read, in the order
 * asked, and the rest are counted. Each says whether the order has changed since it was written.
 */
export async function positionWhysFor(
  deps: Pick<Deps, 'tracker'>,
  keys: readonly string[],
): Promise<PositionWhysResponse> {
  const wanted = [...new Set(keys)];
  const looked = wanted.slice(0, MAX_POSITION_WHYS_READ);
  const notes = await notesOf(deps, looked);
  const order =
    notes.size > 0
      ? await orderBelow(
          deps,
          [...notes.keys()].map((key) => ({ key })),
        )
      : null;
  return {
    whys: Object.fromEntries(
      [...notes].map(([key, note]) => [key, shown(note, order === null ? undefined : order.get(key))]),
    ),
    notRead: wanted.length - looked.length,
  };
}

/**
 * The words alone, by slice key: what the roadmap's optional `why` for a slice is filled from.
 * Bounded as a board's reading is; a slice with none, or past the bound, is not in the map.
 */
export async function readPositionWhys(
  deps: Pick<Deps, 'tracker'>,
  sliceKeys: readonly string[],
): Promise<Map<string, string>> {
  const notes = await notesOf(deps, [...new Set(sliceKeys)].slice(0, MAX_POSITION_WHYS_READ));
  return new Map([...notes].map(([key, note]) => [key, note.why]));
}

/**
 * For the roadmap: the why of each slice named, as one line to show under it. Read-only, and it
 * names nobody: who wrote a why is on the slice's page. At most MAX_POSITION_WHYS_READ slices'
 * notes are read, in the order given; a slice with none, past the bound, or whose note could not
 * be read is not in the map. Where the slice it was written ahead of is no longer the one just
 * below, the line says what it was ahead of then, by that slice's title (`titleOf`), never its key.
 * The order is read (one list of the slices in flight) only when a why was found.
 */
export async function roadmapWhys(
  deps: Pick<Deps, 'tracker'>,
  sliceKeys: readonly string[],
  titleOf: (key: string) => string | undefined,
): Promise<Map<string, string>> {
  const notes = await notesOf(deps, [...new Set(sliceKeys)].slice(0, MAX_POSITION_WHYS_READ));
  if (notes.size === 0) return new Map();
  const order = await orderBelow(
    deps,
    [...notes.keys()].map((key) => ({ key })),
  );
  return new Map(
    [...notes].map(([key, note]) => {
      const said = shown(note, order === null ? undefined : order.get(key));
      if (!said.orderChanged || note.above === null) return [key, note.why];
      const title = brief(
        (titleOf(note.above) ?? '').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim(),
        100,
      );
      const ahead = title === '' ? 'another slice' : `"${title}"`;
      return [key, `${note.why} (Written when this was ahead of ${ahead}. The order has changed since.)`];
    }),
  );
}
