import { specExamples } from '@rangefinder-dev/core';
import type { Tracker, TrackerNote } from '@rangefinder-dev/ports';
import { readSpecification, SPEC_LOG_MARKER, SPEC_MARKER } from './keep.js';

export interface OverlayOptions {
  /** How long a specification's notes are held after they are read. A few seconds. */
  ttlMs?: number;
  /** Milliseconds, for tests. */
  now?: () => number;
}

/** A few seconds: long enough for one page's requests to share a reading, short enough to be current. */
const DEFAULT_TTL_MS = 5_000;
/** As many notes as are held at once. Past it the oldest are dropped. */
const MAX_HELD = 500;

/**
 * A tracker whose slices carry the examples of their specification, where they have one.
 *
 * Which wins: the specification kept on the ticket, when there is one that can be read; otherwise
 * the examples in the ticket's description, exactly as before. So whatever reads ONE slice (its
 * page, the context pack, the plan check, a review) goes by the examples the specification shows,
 * and a plan or a review recorded against an example lapses when the specification rewords it.
 *
 * Only `getSlice` is changed. A LIST of slices is as the tracker gives it, with the description's
 * examples: reading a note for each slice of a board would be a request apiece. Whoever needs a
 * listed slice's examples reads that slice by its key.
 *
 * The specification's own notes are held for a few seconds after they are read, so that the
 * several requests of one page, or the several readers within one request, cost the tracker one
 * reading. `forget()` drops what is held: it is called when something was written.
 */
export function withSpecifiedExamples(inner: Tracker, options: OverlayOptions = {}): Tracker {
  const ttl = options.ttlMs ?? DEFAULT_TTL_MS;
  const now = options.now ?? Date.now;
  /** By slice and marker: the reading, or the reading under way, and when it was asked for. */
  const held = new Map<string, { at: number; note: Promise<TrackerNote | null> }>();
  const getNote = (sliceKey: string, marker: string): Promise<TrackerNote | null> => {
    if (marker !== SPEC_MARKER && marker !== SPEC_LOG_MARKER) return inner.getNote(sliceKey, marker);
    const id = `${marker}\u0001${sliceKey}`;
    const known = held.get(id);
    if (known && now() - known.at < ttl) return known.note;
    const note = inner.getNote(sliceKey, marker);
    held.delete(id);
    held.set(id, { at: now(), note });
    // A failure is never held: the next asker asks the tracker again.
    note.catch(() => {
      if (held.get(id)?.note === note) held.delete(id);
    });
    while (held.size > MAX_HELD) {
      const oldest = held.keys().next().value;
      if (oldest === undefined) break;
      held.delete(oldest);
    }
    return note;
  };
  const cached: Pick<Tracker, 'getNote'> = { getNote };
  return new Proxy(inner, {
    get(target, property) {
      if (property === 'getNote') return getNote;
      if (property === 'getSlice') {
        return async (key: string) => {
          const slice = await target.getSlice(key);
          if (!slice) return slice;
          const kept = await readSpecification(cached, slice.key, { history: false });
          return kept.state === 'kept' ? { ...slice, examples: specExamples(kept.spec) } : slice;
        };
      }
      if (property === 'forget') {
        return () => {
          held.clear();
          target.forget?.();
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      // Bound to the tracker itself: its methods read their own private state.
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
