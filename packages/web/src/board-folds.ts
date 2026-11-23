import { z } from 'zod';

/** The most lane keys kept, and the most of each key: what the browser remembers is bounded. */
export const MAX_LANES = 500;
const MAX_LANE_KEY = 200;

const KeysSchema = z.array(z.string().max(MAX_LANE_KEY)).max(MAX_LANES);

/**
 * Which lanes are folded: either "none but these" or "all but these". Kept this way so that
 * Collapse all folds every lane however many there are, with nothing to list and nothing to cap.
 */
export interface Folds {
  /** Whether a lane that is not named in `except` is folded. */
  all: boolean;
  /** The lanes that are the other way: folded when `all` is false, open when it is true. */
  except: string[];
}

export const NO_FOLDS: Folds = { all: false, except: [] };
export const ALL_FOLDED: Folds = { all: true, except: [] };

/** As remembered. A plain list is what an older version kept: the lanes folded. */
export const FoldsSchema = z
  .union([
    z.object({ all: z.boolean(), except: KeysSchema }),
    KeysSchema.transform((except): Folds => ({ all: false, except })),
  ])
  .catch(NO_FOLDS);

/** A lane's key as it is kept and compared: one form, so a long key is never kept one way and asked for another. */
export const laneId = (key: string): string => key.slice(0, MAX_LANE_KEY);

export const isLaneFolded = (folds: Folds, key: string): boolean =>
  folds.except.includes(laneId(key)) !== folds.all;

/**
 * `folds` with one lane folded or opened. When the list is full it is rewritten for the lanes now
 * on the page, the shorter way round; if that does not fit either, nothing changes. Folding one
 * lane never reopens another.
 */
export function withFold(folds: Folds, key: string, folded: boolean, onPage: readonly string[]): Folds {
  const id = laneId(key);
  if (isLaneFolded(folds, id) === folded) return folds;
  const except = folded !== folds.all ? [...folds.except, id] : folds.except.filter((held) => held !== id);
  if (except.length <= MAX_LANES) return { all: folds.all, except };
  const ids = [...new Set(onPage.map(laneId))];
  const isFolded = (held: string) => (held === id ? folded : isLaneFolded(folds, held));
  const shut = ids.filter(isFolded);
  const open = ids.filter((held) => !isFolded(held));
  const next: Folds = shut.length <= open.length ? { all: false, except: shut } : { all: true, except: open };
  return next.except.length <= MAX_LANES ? next : folds;
}
