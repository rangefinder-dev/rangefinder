import { type Deps, movesOf } from '@rangefinder-dev/compose';
import { GROUP_MOVE_CAP, type Slice } from '@rangefinder-dev/core';

/**
 * Whether the server would move a card at all, said with every card so that a page offers a move
 * exactly where the server would make one. It is about the kind of card only: whether the
 * workflow has such a move, and whether the person may make it, are Jira's to say when it is tried.
 *
 * Where a tracker shows several stories as one slice (`tracker.platformStories`):
 * - the slice's card moves, and all its stories move with it;
 * - a story shown as a task of its slice is not moved on its own: the slice is;
 * - a slice shown from more stories than are changed in one go is not moved from here.
 * The moves adapter refuses the same, from its own fresh reading of which stories a slice is.
 */
export type Movable = { movable?: false; movableWhy?: string };
/** For a slice's card: with the stories that move together, where there are several. */
export type SliceMovable = Movable & { stories?: string[] };

/** Said only when it is not: a card with nothing said is movable, which is what the contract's default reads it as. */
const YES: Movable = {};
/** What every story's card said before a slice of several stories could be moved: still said where moves are off. */
const GROUPED: Movable = {
  movable: false,
  movableWhy: 'Stories shown together as one slice are not moved from here: move the story in Jira.',
};
const MEMBER: Movable = {
  movable: false,
  movableWhy:
    'This story is one of the stories shown together as its slice: move the slice, and its stories move with it.',
};
const TOO_MANY: Movable = {
  movable: false,
  movableWhy: `This slice is shown from more than ${GROUP_MOVE_CAP} stories, which is more than are changed in one go: make the change in Jira.`,
};

const storiesAreGrouped = (deps: Pick<Deps, 'config'>): boolean =>
  deps.config.tracker.kind === 'jira' && deps.config.tracker.platformStories !== undefined;

/** For a slice's card. */
export function sliceMovable(deps: Pick<Deps, 'config'>, slice: Pick<Slice, 'grouped'>): SliceMovable {
  // With moves off nothing is moved at all, and a card says exactly what it said before.
  if (!movesOf(deps.config)) return storiesAreGrouped(deps) ? GROUPED : YES;
  const stories = slice.grouped?.from ?? [];
  if (stories.length <= 1) return YES;
  if (stories.length > GROUP_MOVE_CAP) return TOO_MANY;
  return { stories: [...stories] };
}

/** For a task's card: a task that is itself one of the stories shown as its slice is a story, and is not moved on its own. */
export function taskMovable(
  deps: Pick<Deps, 'config'>,
  slice: Pick<Slice, 'grouped'>,
  taskKey: string,
): Movable {
  if (!slice.grouped?.from.includes(taskKey)) return YES;
  if (!movesOf(deps.config)) return storiesAreGrouped(deps) ? GROUPED : YES;
  return MEMBER;
}

/** For the cards of boards that count nothing by tasks: whether it moves, and no more. */
export function withoutStories({ stories: _stories, ...movable }: SliceMovable): Movable {
  return movable;
}
