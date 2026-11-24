import type { Deps } from '@rangefinder-dev/compose';
import type { Slice } from '@rangefinder-dev/core';

/**
 * Whether the server would move a card at all, said with every card so that a page offers a move
 * exactly where the server would make one. It is about the kind of card only: whether the
 * workflow has such a move, and whether the person may make it, are Jira's to say when it is tried.
 *
 * Today one thing makes a card one that is not moved: a tracker that shows several stories as one
 * slice (`tracker.platformStories`). Which story such a card stands for can change, so no story
 * is moved from the boards there; the moves adapter refuses the same.
 */
export type Movable = { movable?: false; movableWhy?: string };

/** Said only when it is not: a card with nothing said is movable, which is what the contract's default reads it as. */
const YES: Movable = {};
const GROUPED: Movable = {
  movable: false,
  movableWhy: 'Stories shown together as one slice are not moved from here: move the story in Jira.',
};

const storiesAreGrouped = (deps: Pick<Deps, 'config'>): boolean =>
  deps.config.tracker.kind === 'jira' && deps.config.tracker.platformStories !== undefined;

/** For a slice's card. */
export function sliceMovable(deps: Pick<Deps, 'config'>): Movable {
  return storiesAreGrouped(deps) ? GROUPED : YES;
}

/** For a task's card: a task that is itself one of the stories shown as its slice is a story, and is not moved. */
export function taskMovable(
  deps: Pick<Deps, 'config'>,
  slice: Pick<Slice, 'grouped'>,
  taskKey: string,
): Movable {
  return storiesAreGrouped(deps) && slice.grouped?.from.includes(taskKey) ? GROUPED : YES;
}
