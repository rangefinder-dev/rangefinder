import type { Slice } from '@rangefinder-dev/core';
import type { Deps } from './compose.js';

/**
 * A slice as this instance may see it. With a team configured, another team's slice does not exist
 * here: not for the web app, not for a command, and not for anything a pull request mentions.
 * Every reader of a single slice goes through this, so the rule cannot hold in one place and not another.
 */
export async function visibleSlice(
  deps: Pick<Deps, 'config' | 'tracker'>,
  key: string,
): Promise<Slice | null> {
  const slice = await deps.tracker.getSlice(key);
  if (!slice) return null;
  if (deps.config.owningTeam && slice.owningTeam !== deps.config.owningTeam) return null;
  return slice;
}
