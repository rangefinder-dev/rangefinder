import { z } from 'zod';
import { type PlatformPrefixes, platformTitle } from './platform-title.js';
import { isReleased, type Stage } from './stage.js';

/**
 * The name form (the book's chapter 6): a slice is named "Feature, slice N: outcome". A slice
 * whose title does not follow it is pointed out, as a count, on the Upstream board and in the
 * walk of the board. Advice only: nothing is renamed and nothing is stopped.
 *
 * Schemas and pure rules only, so a browser can load this. It imports nothing that imports the
 * contract, so the contract can carry its shapes.
 */

/** The book's form for a slice's name, in words. */
export const SLICE_NAME_FORM = 'Feature, slice N: outcome';
/** The book's form as a pattern: a feature's name, ", slice", a number, a colon, and the outcome. */
export const DEFAULT_SLICE_NAME_PATTERN = '^.+, slice [0-9]+: .+$';
export const MAX_SLICE_NAME_PATTERN = 300;
/** How many slices that are not named in the form one answer names. The rest are counted. */
export const MAX_NAMES_LISTED = 10;

/** Whether text is a pattern a title can be held to: not empty, not long, and one that compiles. */
export function isSliceNamePattern(pattern: string): boolean {
  if (pattern === '' || pattern.length > MAX_SLICE_NAME_PATTERN) return false;
  try {
    new RegExp(pattern, 'iu');
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a slice's title follows the form. A platform prefix ("[iOS] ...") is taken off first,
 * by the rule that reads such titles. Letter case is ignored. A pattern that does not compile
 * holds no title to anything: every title then follows it.
 */
export function sliceNameFollows(
  title: string,
  pattern: string,
  platforms: readonly PlatformPrefixes[] = [],
): boolean {
  let form: RegExp;
  try {
    form = new RegExp(pattern, 'iu');
  } catch {
    return true;
  }
  const rest = platformTitle(title, platforms)?.rest ?? title;
  // A title is cut to what a board shows of one, so a hostile title costs a bounded amount.
  return form.test(rest.trim().slice(0, 500));
}

/** The slices that are not named in the form: how many, and the first few. Advice only. */
export const SliceNamesSchema = z.object({
  /** The form meant, as a person reads it: the book's in words, or the team's own pattern as written. */
  form: z.string().min(1).max(MAX_SLICE_NAME_PATTERN),
  count: z.number().int().min(0),
  slices: z
    .array(z.object({ key: z.string().min(1).max(100), title: z.string().max(500) }))
    .max(MAX_NAMES_LISTED),
  /** How many more there are than are named. */
  more: z.number().int().min(0),
});
export type SliceNames = z.infer<typeof SliceNamesSchema>;

/** Whether a piece of work is held to the name form at all: a slice that has not gone out. */
export function heldToNameForm(work: { stage: Stage; kind?: 'spike' | 'enabling' | undefined }): boolean {
  return work.kind === undefined && !isReleased(work.stage);
}

/**
 * Which of these slices are not named in the form. Only a slice that has not gone out is held to
 * it: a spike or enabling work is not a slice, and what is released is not renamed. Null where
 * the pattern is null: the advice is off, and nothing is counted.
 */
export function slicesNamedOff(
  slices: ReadonlyArray<{
    key: string;
    title: string;
    stage: Stage;
    kind?: 'spike' | 'enabling' | undefined;
  }>,
  options: { pattern: string | null; platforms?: readonly PlatformPrefixes[] },
): SliceNames | null {
  const { pattern } = options;
  if (pattern === null) return null;
  const off = slices.filter(
    (slice) => heldToNameForm(slice) && !sliceNameFollows(slice.title, pattern, options.platforms ?? []),
  );
  return {
    form: pattern === DEFAULT_SLICE_NAME_PATTERN ? SLICE_NAME_FORM : pattern,
    count: off.length,
    slices: off
      .slice(0, MAX_NAMES_LISTED)
      .map((slice) => ({ key: slice.key, title: slice.title.slice(0, 500) })),
    more: Math.max(0, off.length - MAX_NAMES_LISTED),
  };
}

/** "3 slices are not named in the form "Feature, slice N: outcome"." */
export function sliceNamesWords(names: SliceNames): string {
  return `${names.count} ${names.count === 1 ? 'slice is' : 'slices are'} not named in the form "${names.form}".`;
}
