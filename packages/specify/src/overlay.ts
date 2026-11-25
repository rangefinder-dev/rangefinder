import { specExamples } from '@rangefinder-dev/core';
import type { Tracker } from '@rangefinder-dev/ports';
import { readSpecification } from './keep.js';

/**
 * A tracker whose slices carry the examples of their specification, where they have one.
 *
 * Which wins: the specification kept on the ticket, when there is one that can be read; otherwise
 * the examples in the ticket's description, exactly as before. So everything that reads a slice
 * (the context pack, the plan check, a review) goes by the same examples the specification shows,
 * and a plan or a review recorded against an example lapses when the specification rewords it.
 *
 * Only `getSlice` is changed. A list of slices is as the tracker gives it: reading a note for each
 * slice of a board would be a request apiece, and nothing that lists slices reads their examples.
 */
export function withSpecifiedExamples(inner: Tracker): Tracker {
  return new Proxy(inner, {
    get(target, property) {
      if (property === 'getSlice') {
        return async (key: string) => {
          const slice = await target.getSlice(key);
          if (!slice) return slice;
          const kept = await readSpecification(target, slice.key, { history: false });
          return kept.state === 'kept' ? { ...slice, examples: specExamples(kept.spec) } : slice;
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      // Bound to the tracker itself: its methods read their own private state.
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
