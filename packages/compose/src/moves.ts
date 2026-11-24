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

/**
 * What one person's moves may ask of the tracker in a minute, counted in requests: ten for each
 * move `tracker.moves.perMinute` allows, and never fewer than one move or reordering of the
 * largest slice needs. A move of a slice shown from several stories is one act against the
 * bound on moves, but asks several things for every story, so the requests have this bound of
 * their own. Said in one place, so that the server and `rangefinder check` cannot disagree.
 */
export function moveCallsPerMinute(moves: Pick<TrackerMovesConfig, 'perMinute'>): number {
  return Math.max(120, moves.perMinute * 10);
}
