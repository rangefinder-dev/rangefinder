import { z } from 'zod';
import { MAX_SHAPE_NAME, ShapeUrlSchema } from './shape.js';
import { hasVisibleCharacter } from './visible.js';

/**
 * Documents people keep elsewhere: a linked design, a solution design, a journey, a decision
 * record. Rangefinder never reads what a link points at, so it cannot check one against the
 * code. What it keeps is a line a person records beside the link: the day the document was last
 * checked against the code or the system, and by whom. It is a note of its own kind
 * (`link-checks`) on the ticket that holds the link, keyed to the link's address: the shape
 * notes are as they were, and a version that does not know this note ignores it.
 *
 * Schemas, types and pure rules only, so a browser can load this.
 */

export const LINK_CHECKS_MARKER = 'link-checks';
export const LINK_CHECKS_VERSION = 1;
/** A feature holds a journey and up to ten decision records; a slice two links. */
export const MAX_LINK_CHECKS = 12;
export const MAX_EARLIER_LINK_CHECKS = 5;
/** How old a check may be before the walk lists the link, where the config says nothing. */
export const DEFAULT_LINK_CHECK_DAYS = 90;

const line = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u, 'must be plain text on one line')
    .refine(hasVisibleCharacter, 'must say something that can be seen');
const day = z.iso
  .date('must be a day between 2000 and 2100')
  .refine((value) => value >= '2000-01-01' && value <= '2100-12-31', 'must be a day between 2000 and 2100');

const check = {
  url: ShapeUrlSchema,
  checkedOn: day,
  /** Who checked it, as a name: the person recording it unless they typed another. */
  checkedBy: line(MAX_SHAPE_NAME),
  /** Who recorded it, from their sign-in, and when. */
  by: line(MAX_SHAPE_NAME),
  at: z.iso.datetime(),
};
export const LinkCheckSchema = z.strictObject(check);
export type LinkCheck = z.infer<typeof LinkCheckSchema>;

export const LinkChecksNoteSchema = z.strictObject({
  version: z.literal(LINK_CHECKS_VERSION),
  /** The ticket the note is on: a slice's key or a feature's. */
  on: z.string().min(1).max(100),
  checks: z.array(LinkCheckSchema).max(MAX_LINK_CHECKS),
  /** Checks a later one took the place of, newest first. */
  earlier: z
    .array(
      z.strictObject({
        ...check,
        until: z.iso.datetime(),
        /** True for a check of a link that is no longer on the ticket: moved here when the note was next written. */
        gone: z.literal(true).optional(),
      }),
    )
    .max(MAX_EARLIER_LINK_CHECKS)
    .optional(),
  by: line(MAX_SHAPE_NAME),
  at: z.iso.datetime(),
});
export type LinkChecksNote = z.infer<typeof LinkChecksNoteSchema>;

/** One person's one act: this link's document was checked against the code or the system on that day. */
export const LinkCheckActSchema = z.strictObject({
  type: z.literal('record-link-check'),
  url: ShapeUrlSchema,
  checkedOn: day,
  checkedBy: line(MAX_SHAPE_NAME).optional(),
});
export type LinkCheckAct = z.infer<typeof LinkCheckActSchema>;

export type LinkCheckResult =
  | { ok: true; note: LinkChecksNote; did: string; dropped: boolean }
  | { ok: false; reason: string };

/** The act applied to the note (or to none yet). Pure. `actor.at` is now: a check is never dated after it. */
export function applyLinkCheckAct(
  current: LinkChecksNote | null,
  on: string,
  act: LinkCheckAct,
  actor: { by: string; at: string },
  /**
   * The addresses linked on the ticket now. What is recorded for any other address does not
   * count toward the cap: it is moved to the earlier history, kept, and said to be for a link no
   * longer here. Left out, nothing is moved.
   */
  linked?: readonly string[],
): LinkCheckResult {
  if (act.checkedOn > actor.at.slice(0, 10))
    return { ok: false, reason: 'A check cannot be dated after today.' };
  const all0 = current?.checks ?? [];
  const here = (url: string): boolean => linked === undefined || linked.includes(url) || url === act.url;
  const checks = all0.filter((one) => here(one.url));
  const left = all0
    .filter((one) => !here(one.url))
    .map((one) => ({ ...one, until: actor.at, gone: true as const }));
  const held = checks.find((one) => one.url === act.url);
  const checkedBy = act.checkedBy?.trim() ?? actor.by;
  if (held && held.checkedOn === act.checkedOn && held.checkedBy === checkedBy) {
    return { ok: false, reason: 'That changes nothing: the note already says so.' };
  }
  if (!held && checks.length >= MAX_LINK_CHECKS) {
    return { ok: false, reason: `At most ${MAX_LINK_CHECKS} links are recorded as checked on one ticket.` };
  }
  const all = [...(held ? [{ ...held, until: actor.at }] : []), ...left, ...(current?.earlier ?? [])];
  const earlier = all.slice(0, MAX_EARLIER_LINK_CHECKS);
  const next = {
    version: LINK_CHECKS_VERSION,
    on,
    checks: [
      ...checks.filter((one) => one !== held),
      { url: act.url, checkedOn: act.checkedOn, checkedBy, by: actor.by, at: actor.at },
    ],
    ...(earlier.length > 0 ? { earlier } : {}),
    by: actor.by,
    at: actor.at,
  };
  const read = LinkChecksNoteSchema.safeParse(next);
  if (!read.success) return { ok: false, reason: 'That could not be kept as it was given.' };
  return {
    ok: true,
    note: read.data,
    did: `a link is recorded as checked against the code or the system on ${act.checkedOn} by ${checkedBy} (${act.url})`,
    dropped: all.length > MAX_EARLIER_LINK_CHECKS,
  };
}

/** The part of the note that people read on the ticket. Nothing ever parses it. */
export function linkChecksNoteLines(note: LinkChecksNote): { summary: string; more: string[] } {
  const earlier = note.earlier ?? [];
  const recorded = (one: { by: string; at: string }) => `(recorded by ${one.by} on ${one.at.slice(0, 10)})`;
  return {
    summary: `When the linked documents of ${note.on} were last checked against the code or the system. Kept by Rangefinder: change it there, not here.`,
    more: [
      ...note.checks.map(
        (one) => `- Last checked on ${one.checkedOn} by ${one.checkedBy}: ${one.url} ${recorded(one)}`,
      ),
      ...(earlier.length > 0
        ? [
            'Earlier checks, newest first:',
            ...earlier.map(
              (one) =>
                `- Checked on ${one.checkedOn} by ${one.checkedBy}${one.gone ? ', for a link no longer here' : ''}: ${one.url} ${recorded(one)}`,
            ),
          ]
        : []),
    ],
  };
}

/** What a page shows of one link's check. */
export const LinkCheckShownSchema = z.object({ checkedOn: z.string(), checkedBy: z.string() });
export type LinkCheckShown = z.infer<typeof LinkCheckShownSchema>;
/** The checks of a ticket's links, by the link's address. */
export const LinkChecksShownSchema = z.record(z.string(), LinkCheckShownSchema);
export type LinkChecksShown = z.infer<typeof LinkChecksShownSchema>;

export const linkChecksShown = (note: LinkChecksNote | null): LinkChecksShown =>
  Object.fromEntries(
    (note?.checks ?? []).map((one) => [one.url, { checkedOn: one.checkedOn, checkedBy: one.checkedBy }]),
  );

export function linkCheckSaid(check: LinkCheckShown | null | undefined): string {
  return check
    ? `Last checked against the code or the system on ${check.checkedOn} by ${check.checkedBy}.`
    : 'Never checked against the code or the system.';
}

/**
 * Whether the walk lists a link: never checked, or last checked more than `days` days before
 * `today` (both days in UTC). Null days: the advice is off and nothing is due.
 */
export function linkCheckDue(
  checkedOn: string | null | undefined,
  today: string,
  days: number | null,
  /** The day the link was recorded. Given, a link never checked and recorded within the window is `new`, not overdue. */
  linkedOn?: string,
): 'never' | 'old' | 'new' | null {
  if (days === null) return null;
  if (checkedOn === null || checkedOn === undefined) {
    return linkedOn !== undefined && daysBetween(linkedOn, today) <= days ? 'new' : 'never';
  }
  return daysBetween(checkedOn, today) > days ? 'old' : null;
}

/** Whole days from one day to another, both as 2026-11-20, in UTC. Never less than none. */
export function daysBetween(from: string, to: string): number {
  return Math.max(
    0,
    Math.floor((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`)) / 86_400_000),
  );
}

/** "linked 3 days ago": when the link was recorded, as the walk says it. */
export function linkedSaid(daysAgo: number): string {
  return daysAgo === 0 ? 'linked today' : `linked ${daysAgo} ${daysAgo === 1 ? 'day' : 'days'} ago`;
}

const BoardLinkLineSchema = z.object({
  /** The slice, or the feature, the link is kept on. */
  key: z.string().max(100),
  on: z.enum(['slice', 'feature']),
  /** What the link is: design, solution design, journey, decision record. */
  what: z.string().max(40),
  /** The link's label, or its host. Never the document: it is not read. */
  name: z.string().max(200),
  /** Null: never checked. */
  checkedOn: z.string().nullable(),
  /** How many whole days ago the link was recorded. */
  linkedDaysAgo: z.number().int().min(0),
});

/**
 * The walk's part. `lines`: links overdue for a check (last checked longer ago than the window,
 * or never checked and linked longer ago than it). `fresh`: links recorded within the window and
 * not yet checked, listed apart and more quietly: a link added yesterday is not one neglected
 * for a year. Advice only.
 */
/**
 * A link that was read and did not answer as a good page: gone, moved, refusing access or not
 * reachable. `words` is a fixed sentence.
 */
const BoardLinkProblemSchema = z.object({
  key: z.string().max(100),
  on: z.enum(['slice', 'feature']),
  what: z.string().max(40),
  name: z.string().max(200),
  state: z.enum(['redirected', 'dead', 'denied', 'unreachable']),
  words: z.string().max(300),
});

/** What reading the links found. Present only where `specify.linkReading` lists a host. */
export const BoardLinkReachSchema = z.object({
  /** Links that were called. */
  read: z.number().int().min(0),
  /** Links left out: past the bound on reads for one view, on a host the config does not list, or refused by the platform. */
  notRead: z.number().int().min(0),
  problems: z.array(BoardLinkProblemSchema).max(40),
  /** How many more problems are not listed. */
  more: z.number().int().min(0),
});
export type BoardLinkReach = z.infer<typeof BoardLinkReachSchema>;

export const BoardLinkChecksSchema = z.object({
  /** Present only where the config lets Rangefinder read links: which do not answer. Advice. */
  reach: BoardLinkReachSchema.optional(),
  days: z.number().int(),
  lines: z.array(BoardLinkLineSchema).max(40),
  fresh: z.array(BoardLinkLineSchema).max(40),
  /** How many more are overdue and not listed. */
  more: z.number().int().min(0),
  /** How many more new links are not listed. */
  freshMore: z.number().int().min(0),
  /** Slices and features whose links were not looked at: past the bound on reads, or unreadable. */
  notLookedAt: z.number().int().min(0),
});
export type BoardLinkChecks = z.infer<typeof BoardLinkChecksSchema>;
