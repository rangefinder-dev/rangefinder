/**
 * A slice that a tracker shows from several stories (one per platform) keeps its notes on one of
 * them, the story it is shown under, and that story can change. This is what a note says of
 * where it was found, and the fixed words for what is refused for such a slice.
 */

/** Where a note of a slice shown from several stories was found. Absent for any other slice. */
export interface NoteStories {
  /** The story the note is on. */
  on: string;
  /** Every story of the slice as it was read, the one it is shown under first. */
  members: string[];
  /** The other stories of the slice that hold a note of the same kind: older, and not used. */
  also: string[];
}

interface WithStories {
  stories?: NoteStories | undefined;
}

/**
 * Whether a note that records `recorded` as its slice counts for the slice read as `sliceKey`:
 * when it is that key, or the key of one of the stories the slice is shown from (the slice was
 * shown under that story when the note was written). A key that is no story of the slice never
 * counts, so a note copied from another ticket is as worthless as it always was.
 */
export function recordedFor(
  note: WithStories | null | undefined,
  sliceKey: string,
  recorded: string,
): boolean {
  if (note === null || note === undefined) return false;
  if (recorded === sliceKey) return true;
  return note.stories?.members.includes(recorded) ?? false;
}

/**
 * The key the slice was shown under when this note was kept, when that is not the key it is
 * shown under now; null when it is the same, or cannot be known. `recorded` is the key the
 * note's own data names, for a kind of note that names one; without it, the story the note is on
 * says it, since a note is only ever written on the story the slice is shown under.
 */
export function wasKeptAs(
  note: WithStories | null | undefined,
  sliceKey: string,
  recorded: string | null,
): string | null {
  const stories = note?.stories;
  if (!stories) return null;
  const was = recorded !== null && stories.members.includes(recorded) ? recorded : stories.on;
  return was === sliceKey ? null : was;
}

export type SliceStoriesRefusal =
  /** Tasks are not created for a slice shown from several stories. */
  | 'grouped_tasks'
  /** Which stories make up the slice could not be read afresh. */
  | 'grouping_unread'
  /** The slice is no longer shown under the key the act was made for. */
  | 'grouping_changed'
  /** One platform's story that the reading of the stories does not hold. */
  | 'story_not_read'
  /** The slice, or one of its stories, is being moved or written to by another request. */
  | 'slice_busy';

/** Why the tasks of a plan are not created for a slice shown from several stories. One fixed phrase. */
export const GROUPED_TASKS_REFUSED =
  'No task was created: this slice is shown from several stories, one for each platform, and which of them should own each task is for a person to decide in the tracker. The plan can still be kept, checked and approved here.';

const KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

const PHRASES: Record<SliceStoriesRefusal, (now: string | null) => string> = {
  grouped_tasks: () => GROUPED_TASKS_REFUSED,
  grouping_unread: () =>
    'Which stories make up this slice could not be read just now, so nothing was written: it is not known which story the note belongs on. Try again shortly.',
  grouping_changed: (now) =>
    `This slice is no longer shown under the key this was asked for${now ? `: it is now ${now}` : ''}. Nothing was written. Open the slice again and repeat it there.`,
  story_not_read: () =>
    'This is one platform’s story, and it is not among the stories that are read (it is outside tracker.scope, or in a status that is left out), so which slice it belongs to is not known. Nothing was written.',
  slice_busy: () =>
    'This slice is being moved or written to by another request just now. Nothing was written. Try again shortly.',
};

/**
 * Something was not written for a slice shown from several stories, for a reason a person can
 * act on. A word from the fixed list and its fixed phrase; the only thing carried from outside is
 * an issue key, and only when it looks like one.
 */
export class SliceStoriesRefusedError extends Error {
  readonly code: SliceStoriesRefusal;
  readonly reason: string;
  /** For `grouping_changed`: the key the slice is shown under now. */
  readonly slice: string | null;
  constructor(code: SliceStoriesRefusal, slice?: string) {
    const now = slice !== undefined && KEY.test(slice) ? slice : null;
    const reason = PHRASES[code](now);
    super(reason);
    this.name = 'SliceStoriesRefusedError';
    this.code = code;
    this.reason = reason;
    this.slice = now;
  }
}
