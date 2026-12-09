import { z } from 'zod';
import { type PlatformPrefixes, platformTitle } from './platform-title.js';
import { isReleased, type Stage } from './stage.js';

/**
 * The name form. The book (chapter 6) says a slice is named for what the user can do ("Claim for
 * one item"), and not by number. So by default a slice named by number ("Claims, slice 3: photo")
 * is pointed out, as a count, on the Upstream board and in the walk of the board. A team that wants
 * its slices held to a template of its own (the old "{feature}, slice {n}: {outcome}" is one) sets
 * `board.sliceNameForm`, and keeps it. Advice only: nothing is renamed and nothing is stopped.
 *
 * Schemas and pure rules only, so a browser can load this. It imports nothing that imports the
 * contract, so the contract can carry its shapes.
 */

/** What the default form asks for, in words: the name says what the user can do. */
export const SLICE_NAME_RULE = 'a name for what the user can do';
/**
 * The default form: the whole title is the outcome, which any title is. It is a template like
 * another, but it holds a title to nothing; the advice it carries is that a slice is not named by
 * number (`namedByNumber`). A team that sets a template of its own is held to that template instead.
 *
 * A template is literal text and placeholders. `{feature}` and `{outcome}` stand for any text
 * that is not empty; `{n}` stands for one or more digits. Each may be used once, a template has
 * at least one, and two placeholders never stand side by side: literal text parts them. Nothing
 * else in a template means anything: it is never read as a pattern.
 */
export const DEFAULT_SLICE_NAME_FORM = '{outcome}';
export const MAX_SLICE_NAME_FORM = 200;
/** How many slices that are not named in the form one answer names. The rest are counted. */
export const MAX_NAMES_LISTED = 10;

type FormPart = { literal: string } | { any: true } | { digits: true };

const PLACEHOLDERS: Record<string, FormPart> = {
  feature: { any: true },
  outcome: { any: true },
  n: { digits: true },
};

/**
 * A template read into its parts, or null when it is not one: empty, too long, more than one
 * line, a brace that is not one of the placeholders, a placeholder used twice, none at all, or
 * two side by side.
 */
function formParts(form: string): FormPart[] | null {
  if (form === '' || form.length > MAX_SLICE_NAME_FORM || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(form)) return null;
  const parts: FormPart[] = [];
  const used = new Set<string>();
  let at = 0;
  while (at < form.length) {
    const open = form.indexOf('{', at);
    const literal = open === -1 ? form.slice(at) : form.slice(at, open);
    if (literal.includes('}')) return null;
    // Compared without letter case, as a person reads a title.
    if (literal !== '') parts.push({ literal: literal.toLowerCase() });
    if (open === -1) break;
    const close = form.indexOf('}', open);
    const name = close === -1 ? '' : form.slice(open + 1, close);
    const part = PLACEHOLDERS[name];
    if (!part || !Object.hasOwn(PLACEHOLDERS, name) || used.has(name)) return null;
    // Two placeholders side by side could share a title between them any number of ways.
    if (literal === '' && parts.length > 0) return null;
    used.add(name);
    parts.push(part);
    at = close + 1;
  }
  return used.size > 0 ? parts : null;
}

/** The most of a title read for a number in its name: a title is far shorter, and the work does not grow past this. */
const MAX_TITLE_READ = 1000;

const isWordCharacter = (character: string | undefined): boolean =>
  character !== undefined && /[\p{L}\p{N}]/u.test(character);
const isDigit = (character: string | undefined): boolean =>
  character !== undefined && character >= '0' && character <= '9';

/**
 * Whether a title names its slice by number: the word "slice" on its own, then a number ("Claims,
 * slice 3: photo", "slice #4", "Renew, slice 2 of 5"). A platform prefix is taken off first, and
 * letter case is ignored. Fixed in the code, never a pattern read from a file: one pass over the
 * first thousand characters, however the title is made. It points; a person judges, and a title that
 * merely says "slice 3" of something else is pointed out with the rest.
 */
export function namedByNumber(title: string, platforms: readonly PlatformPrefixes[] = []): boolean {
  const text = (platformTitle(title, platforms)?.rest ?? title).slice(0, MAX_TITLE_READ).toLowerCase();
  let at = text.indexOf('slice');
  while (at !== -1) {
    if (!isWordCharacter(text[at - 1])) {
      let place = at + 5;
      const start = place;
      while (place < text.length && /\s/u.test(text.charAt(place))) place += 1;
      const spaced = place > start;
      const hashed = text[place] === '#';
      if (hashed) place += 1;
      if (spaced || hashed) {
        const digits = place;
        while (isDigit(text[place])) place += 1;
        if (place > digits && !isWordCharacter(text[place])) return true;
      }
    }
    at = text.indexOf('slice', at + 1);
  }
  return false;
}

/** Whether text is a template a title can be held to. */
export function isSliceNameForm(form: string): boolean {
  return formParts(form) !== null;
}

/**
 * Whether a slice's title follows the form. A platform prefix ("[iOS] ...") is taken off first,
 * by the rule that reads such titles. Letter case is ignored, and the whole title has to fit.
 * A template that is not one holds no title to anything: every title then follows it.
 *
 * Matched with no going back. The parts are taken in order, and for each the places in the title
 * it can end at are worked out from the places the part before could end at, in one pass over
 * the title. So the work is the title's length times the number of parts (at most a handful,
 * times the template's own length for a piece of literal text), whatever the title holds.
 */
export function sliceNameFollows(
  title: string,
  form: string,
  platforms: readonly PlatformPrefixes[] = [],
): boolean {
  const parts = formParts(form);
  if (parts === null) return true;
  const text = (platformTitle(title, platforms)?.rest ?? title).trim().toLowerCase();
  const length = text.length;
  /** `ends[p]` is 1 when the parts so far can end just before character `p`. */
  let ends = new Uint8Array(length + 1);
  ends[0] = 1;
  for (const part of parts) {
    const next = new Uint8Array(length + 1);
    if ('literal' in part) {
      for (let p = 0; p + part.literal.length <= length; p += 1) {
        if (ends[p] === 1 && text.startsWith(part.literal, p)) next[p + part.literal.length] = 1;
      }
    } else if ('any' in part) {
      // Any text that is not empty: every place after the first place it could begin.
      const first = ends.indexOf(1);
      if (first !== -1) next.fill(1, first + 1);
    } else {
      // One or more digits: a place is reached when a run of digits leads to it from a place it could begin.
      let reachable = false;
      for (let p = 0; p < length; p += 1) {
        const code = text.charCodeAt(p);
        if (code < 48 || code > 57) {
          reachable = false;
          continue;
        }
        if (ends[p] === 1) reachable = true;
        if (reachable) next[p + 1] = 1;
      }
    }
    ends = next;
  }
  return ends[length] === 1;
}

/** The slices that are not named in the form: how many, and the first few. Advice only. */
export const SliceNamesSchema = z.object({
  /** The form meant, as a person reads it: the book's rule in words, or the team's own template as written. */
  form: z.string().min(1).max(MAX_SLICE_NAME_FORM),
  /** `number`: the default form, and these slices are named by number. Left out where a template of the team's own is held to. */
  by: z.literal('number').optional(),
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

/** Whether a title is pointed out under the form: named by number, by default, or not following a team's own template. */
export function nameIsOff(title: string, form: string, platforms: readonly PlatformPrefixes[] = []): boolean {
  return form === DEFAULT_SLICE_NAME_FORM
    ? namedByNumber(title, platforms)
    : !sliceNameFollows(title, form, platforms);
}

/**
 * Which of these slices are not named as asked. By default (`{outcome}`) that is a slice named by
 * number; with a team's own template it is a slice whose title does not follow it. Only a slice
 * that has not gone out is held to it: a spike or enabling work is not a slice, and what is released
 * is not renamed. Null where the form is null: the advice is off, and nothing is counted.
 */
export function slicesNamedOff(
  slices: ReadonlyArray<{
    key: string;
    title: string;
    stage: Stage;
    kind?: 'spike' | 'enabling' | undefined;
  }>,
  options: { form: string | null; platforms?: readonly PlatformPrefixes[] },
): SliceNames | null {
  const { form } = options;
  if (form === null) return null;
  const off = slices.filter(
    (slice) => heldToNameForm(slice) && nameIsOff(slice.title, form, options.platforms ?? []),
  );
  const byDefault = form === DEFAULT_SLICE_NAME_FORM;
  return {
    form: byDefault ? SLICE_NAME_RULE : form,
    ...(byDefault ? { by: 'number' as const } : {}),
    count: off.length,
    slices: off
      .slice(0, MAX_NAMES_LISTED)
      .map((slice) => ({ key: slice.key, title: slice.title.slice(0, 500) })),
    more: Math.max(0, off.length - MAX_NAMES_LISTED),
  };
}

/** "3 slices are named by number." by default; "3 slices are not named in the form "..."." for a team's own template. */
export function sliceNamesWords(names: SliceNames): string {
  const many = names.count === 1 ? 'slice is' : 'slices are';
  if (names.by === 'number') {
    return `${names.count} ${many} may be named by number. The book names a slice for what the user can do, such as "Claim for one item".`;
  }
  return `${names.count} ${many} not named in the form "${names.form}".`;
}
