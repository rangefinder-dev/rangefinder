/**
 * A slice that a tracker shows from several stories (one per platform) keeps its notes on one of
 * them, the story it is shown under, and that story can change. This is what a note says of
 * where it was found, and the fixed words for what is refused for such a slice.
 */

/**
 * Where a note of a slice shown from several stories was found, and what else was found with it.
 * Absent for any other slice. A tracker only ever answers with a note that counts for the slice
 * (it records the slice's title key: see `noteCounts`), so a reader may take what it is given as
 * the slice's.
 */
export interface NoteStories {
  /** The story the note is on. */
  on: string;
  /** What the tracker knows the note by. */
  id?: string | undefined;
  /** The slice's title key. */
  title?: string | undefined;
  /** Every story of the slice as it was read, the one it is shown under first. */
  members: string[];
  /** The other stories that hold a counted note of the same kind. */
  also: string[];
  /** When the note was last written, or null when the tracker does not say. */
  at?: string | null | undefined;
  /** What the note itself says of the slice it was written for; null for one written before notes said. */
  recorded?:
    | {
        title: string;
        under: string;
        members: string[];
        part?: string | undefined;
        at?: number | undefined;
        taken?: { by: string; on: string } | undefined;
        of?: string[] | undefined;
      }
    | null
    | undefined;
  /** The other counted notes of the kind, newest first: a kind that is a list is the union of them all. */
  others?:
    | Array<{
        on: string;
        id?: string | undefined;
        text: string;
        by: string | null;
        at: string | null;
        part?: string | undefined;
      }>
    | undefined;
  /** Stories holding a counted note of the kind that are no longer shown as part of the slice. */
  left?: string[] | undefined;
  /** True when notes named more stories than are read. */
  over?: boolean | undefined;
  /** True when more stories are in scope than are read, so the slice may have stories that were not looked on. */
  incomplete?: boolean | undefined;
}

interface WithStories {
  stories?: NoteStories | undefined;
}

/**
 * Whether a note that names `recorded` as its slice counts for the slice read as `sliceKey`:
 * when it names that key, or when the tracker answered it as a note of a slice shown from
 * several stories. Such a tracker answers only with notes made for the slice (`noteCounts`), and
 * a note made for it may name another key: a specification keeps the key it was first kept under.
 */
export function recordedFor(
  note: WithStories | null | undefined,
  sliceKey: string,
  recorded: string,
): boolean {
  if (note === null || note === undefined) return false;
  return recorded === sliceKey || note.stories !== undefined;
}

/**
 * The key the slice was shown under when this note was kept, when that is not the key it is
 * shown under now; null when it is the same, or cannot be known. `recorded` is the key the
 * note's own data names, for a kind that names one; failing that, the key the note's line of
 * stories says it was written under; failing that, the story it is on.
 */
export function wasKeptAs(
  note: WithStories | null | undefined,
  sliceKey: string,
  recorded: string | null,
): string | null {
  const stories = note?.stories;
  if (!stories) return null;
  const was = recorded ?? stories.recorded?.under ?? stories.on;
  return was === sliceKey ? null : was;
}

export type SliceStoriesRefusal =
  /** Tasks are not created for a slice shown from several stories unless a story is named for each. */
  | 'grouped_tasks'
  /** A task was to go under a story that is not one of the slice's stories now. */
  | 'not_a_story'
  /** A task was to go under a story that is no longer of the platform the task was placed for. */
  | 'story_platform_changed'
  /** Which stories make up the slice could not be read afresh. */
  | 'grouping_unread'
  /** More stories are in scope than are read: which stories make up a slice cannot be known. Not temporary. */
  | 'stories_cut'
  /** The slice is no longer shown under the key the act was made for, or the story's title is no longer what was read. */
  | 'grouping_changed'
  /** One platform's story that the reading of the stories does not hold. */
  | 'story_not_read'
  /** The slice, or one of its stories, is being moved or written to by another request. */
  | 'slice_busy'
  /** The story to be written on holds an older note of the kind; the newest is on a story that has left. */
  | 'not_the_newest'
  /** A choice named a story that holds no note of the kind. */
  | 'no_such_note'
  /** A choice named a note that cannot be read: it is never the slice's, by anyone's choice. */
  | 'unreadable_note'
  /** The note a write was made from is no longer the slice's newest: another act came between. */
  | 'changed_since_read'
  /** Notes made under another title cannot be taken up: a story in scope still carries that title. */
  | 'title_still_used'
  /** There is nothing (left) to take up under the title named. */
  | 'nothing_to_take_up'
  /** A story the slice's notes name could not be read, so a list would be written without what it holds. */
  | 'story_unreadable'
  /** A note of the kind on the story to be written on cannot be read, and the slice's own cannot be kept beside it. */
  | 'damaged_note';

/**
 * Why the tasks of a plan were not created for a slice shown from several stories: nothing said
 * which story each goes under. One fixed phrase.
 */
export const GROUPED_TASKS_REFUSED =
  'No task was created: this slice is shown from several stories, one for each platform, and a task is created for it only once a person has seen which story each task goes under and confirmed it, on the slice\u2019s page. The plan can still be kept, checked and approved here.';

const KEY = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

interface Named {
  /** For `grouping_changed`: the key the slice is shown under now. */
  slice?: string | undefined;
  /** The story the refusal is about. */
  story?: string | undefined;
  /** The key the note in the way names, or the story that holds the newest. */
  key?: string | undefined;
  /** Several stories the refusal is about: those that still carry a title. */
  stories?: readonly string[] | undefined;
}

const PHRASES: Record<
  SliceStoriesRefusal,
  (named: { slice: string | null; story: string | null; key: string | null; stories: string[] }) => string
> = {
  grouped_tasks: () => GROUPED_TASKS_REFUSED,
  story_platform_changed: ({ story }) =>
    `${story ?? 'A story named for a task'} is no longer the story of the platform this task was placed for, so no task was created: the stories of the slice have changed since the page was read. Open the slice again and repeat it there.`,
  not_a_story: ({ story }) =>
    `${story ?? 'A story named for a task'} is not one of this slice\u2019s stories now, so no task was created: the slice\u2019s stories have changed since the page was read. Open the slice again and repeat it there.`,
  grouping_unread: () =>
    'Which stories make up this slice could not be read just now, so nothing was written: it is not known which story the note belongs on. Try again shortly.',
  stories_cut: () =>
    'More stories are in scope than Rangefinder reads, so which stories make up a slice cannot be known for certain, and nothing was written. This will not pass by itself: narrow tracker.scope until the stories in scope are fewer than the limit (see "It reads more tickets" in docs/jira.md).',
  grouping_changed: ({ slice }) =>
    `This slice is no longer what it was when this was asked for${slice ? `: it is now shown under ${slice}` : ': its title or its stories have changed in the tracker'}. Nothing was written. Open the slice again and repeat it there.`,
  story_not_read: () =>
    'This is one platform\u2019s story, and it is not among the stories that are read (it is outside tracker.scope, or in a status that is left out), so which slice it belongs to is not known. Nothing was written.',
  slice_busy: () =>
    'This slice is being moved or written to by another request just now. Nothing was written. Try again shortly.',
  not_the_newest: ({ story, key }) =>
    `${story ?? 'The story this slice is shown under'} holds an older note of this kind, and the newest is on ${key ?? 'a story'}, which is no longer shown as part of this slice. Writing now would replace the older one with the newer, and nothing was written. Bring ${key ?? 'that story'} back into scope, or choose on the slice\u2019s page which of the two to keep.`,
  changed_since_read: ({ story }) =>
    `What this was made from is no longer what the slice holds: ${story ? `the newest note of this kind is now on ${story}` : 'it has changed'}, by another person\u2019s act or a newer write. Nothing was written. Read the page again and repeat it there.`,
  title_still_used: ({ stories }) =>
    `${stories.length > 0 ? stories.join(', ') : 'A story in scope'} still ${stories.length === 1 ? 'carries' : 'carry'} the title those notes were made under: they are the records of the slice of that title, not notes left behind. Nothing was copied. They can be taken up here only when no story in scope has that title any more.`,
  nothing_to_take_up: () =>
    'There is nothing to take up under that title: every such note on this slice\u2019s stories has been copied already, or there is none. Nothing was written.',
  story_unreadable: ({ story }) =>
    `${story ?? 'A story'} is named as part of this slice and could not be read just now, so what it holds of this list is not known and nothing was written: writing now could leave its entries out. Try again shortly.`,
  damaged_note: ({ story }) =>
    `${story ?? 'The story this slice is shown under'} holds a note of this kind that Rangefinder cannot read (it is damaged, or was written by a newer version), and this slice\u2019s own could not be kept beside it. Nothing was written. Delete that comment on ${story ?? 'the story'} in the tracker, and record this again.`,
  unreadable_note: ({ story }) =>
    `The note chosen on ${story ?? 'that story'} cannot be read (it is damaged, or was written by a newer version), so it cannot be the slice\u2019s. Nothing was written.`,
  no_such_note: ({ story }) =>
    `${story ?? 'That story'} holds no note of this kind for this slice. Nothing was written. Open the slice again: its notes may have changed.`,
};

/**
 * Something was not written for a slice shown from several stories, for a reason a person can
 * act on. A word from the fixed list and its fixed phrase; the only things carried from outside
 * are issue keys, and only when they look like one.
 */
export class SliceStoriesRefusedError extends Error {
  readonly code: SliceStoriesRefusal;
  readonly reason: string;
  /** For `grouping_changed`: the key the slice is shown under now. */
  readonly slice: string | null;
  /** The story the refusal is about, when it is about one. */
  readonly story: string | null;
  constructor(code: SliceStoriesRefusal, named: string | Named = {}) {
    const given = typeof named === 'string' ? { slice: named } : named;
    const key = (value: string | undefined): string | null =>
      value !== undefined && KEY.test(value) ? value : null;
    const safe = {
      slice: key(given.slice),
      story: key(given.story),
      key: key(given.key),
      stories: (given.stories ?? []).filter((one) => KEY.test(one)).slice(0, 10),
    };
    const reason = PHRASES[code](safe);
    super(reason);
    this.name = 'SliceStoriesRefusedError';
    this.code = code;
    this.reason = reason;
    this.slice = safe.slice;
    this.story = safe.story;
  }
}
