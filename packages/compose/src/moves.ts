import type { TrackerMovesConfig } from '@rangefinder-dev/ports';
import type { RangefinderConfig } from './config.js';

/**
 * `tracker.moves` when it switches moves on, or null: left out, not enabled, or no tracker. The
 * one place that says whether moves are on, so that nothing has to read the three shapes of
 * `tracker` for itself.
 */
export function movesOf(config: Pick<RangefinderConfig, 'tracker'>): TrackerMovesConfig | null {
  const tracker = config.tracker;
  if (tracker.kind === 'none') return null;
  return tracker.moves?.enabled === true ? tracker.moves : null;
}
