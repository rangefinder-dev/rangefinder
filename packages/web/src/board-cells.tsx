import { useCallback, useState } from 'react';
import { plural } from './board-shared';

/** The most chips or cards a cell shows before the rest are put behind a button. */
export const CELL_CAP = 20;

export interface Capped<T> {
  /** What to draw: all of them, or the first `CELL_CAP`. */
  shown: readonly T[];
  /** How many are behind the button; zero when there is no button to show. */
  more: number;
  all: boolean;
  toggle: () => void;
}

/**
 * A very long cell is cut to its first few, so that one feature or repo with a hundred slices does
 * not push every other row off the screen. Whether the rest are showing lasts only while the cell
 * is on the page: it is not a setting, and is not remembered.
 */
export function useCap<T>(items: readonly T[]): Capped<T> {
  const [all, setAll] = useState(false);
  const toggle = useCallback(() => setAll((showing) => !showing), []);
  const more = Math.max(0, items.length - CELL_CAP);
  return { shown: all || more === 0 ? items : items.slice(0, CELL_CAP), more, all, toggle };
}

/**
 * The button under a cut cell. It stays when the rest are showing, to put them away again, so the
 * keyboard is never left on a button that has gone. `where` names the cell for those who cannot see
 * which one it is under.
 */
export function ShowMore({ cap, where }: { cap: Capped<unknown>; where: string }) {
  if (cap.more === 0) return null;
  return (
    <button type="button" className="button board-more" aria-expanded={cap.all} onClick={cap.toggle}>
      {cap.all ? `Show first ${CELL_CAP} only` : `Show ${cap.more} more`}{' '}
      <span className="visually-hidden">in {where}</span>
    </button>
  );
}

/**
 * Under a filter, how many of a row's slices are showing: "2 of 7 slices match the filter". `onPage`
 * is how many of the `total` are in columns that are shown; when a column is hidden the sentence
 * says so, because a match in it is neither drawn nor counted.
 */
export function matchingText(matching: number, onPage: number, total: number): string {
  const verb = matching === 1 ? 'matches' : 'match';
  return onPage === total
    ? `${matching} of ${plural(total, 'slice')} ${verb} the filter`
    : `${matching} of the ${plural(onPage, 'slice')} in the columns shown ${verb} the filter`;
}

/**
 * How tall the column headings are, measured, so that a row's own heading can stay in view just
 * under them: headings wrap, so no fixed number is right. `heads` goes on the headings as their
 * ref; `height` is null until they have been measured, and where the browser cannot say.
 */
export function useHeadsHeight(): {
  heads: (element: HTMLElement | null) => (() => void) | undefined;
  height: number | null;
} {
  const [height, setHeight] = useState<number | null>(null);
  const heads = useCallback((element: HTMLElement | null) => {
    if (!element || typeof ResizeObserver !== 'function') return undefined;
    const measure = () => setHeight(Math.ceil(element.getBoundingClientRect().height));
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return { heads, height };
}
