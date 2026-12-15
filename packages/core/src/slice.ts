import { z } from 'zod';
import { ExampleSchema } from './example.js';
import { RankSchema } from './rank.js';
import { StageSchema } from './stage.js';

export const MAX_LINK_URL = 2000;

/**
 * Whether an address may be put in an href: absolute, https, and nothing a URL parser would have to
 * repair. A scheme that runs script, a relative address, or one carrying a user name is refused here,
 * so no page has to decide for itself. The host must also be exactly what is written, so that what a
 * person reads is where the address goes.
 */
export function isLinkUrl(value: string): boolean {
  if (value.length > MAX_LINK_URL || !/^https:\/\/[^\s\u0000-\u0020\u007f]+$/i.test(value)) return false;
  // Nothing invisible and nothing that turns the text round: either could make it read as another address.
  if (/[\p{Cf}\p{Zl}\p{Zp}]/u.test(value)) return false;
  // The host as written: plain letters, digits, dots and hyphens, short enough to be shown whole, and
  // an optional port. A look-alike slash, a letter from another alphabet or an "@" would make the host
  // a person reads differ from the host the address goes to. One written as punycode still passes.
  const written = /^https:\/\/([a-z0-9.-]{1,70}(?::\d{1,5})?)(?=[/?#]|$)/i.exec(value)?.[1];
  if (written === undefined) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' &&
    url.hostname !== '' &&
    url.username === '' &&
    url.password === '' &&
    // And the parser agrees that is the host: nothing was repaired on the way.
    url.host === written.toLowerCase()
  );
}

/**
 * Where the thing lives in its source of truth, for a link out. Null when there is nowhere to open.
 * Only an absolute https address passes.
 */
export const LinkUrlSchema = z
  .string()
  .max(MAX_LINK_URL)
  .refine(isLinkUrl, { message: 'must be an absolute https address' });
const UrlField = LinkUrlSchema.nullable().default(null);

/** Something a user can do, as named on the roadmap. The name for a family of slices. */
export const FeatureSchema = z.object({
  key: z.string().min(1),
  title: z.string(),
  url: UrlField,
  /**
   * Where the feature itself stands on the upstream board, where the tracker can say (for Jira, the
   * stage its epic's status is mapped to). Left out when it cannot: the board then goes by the
   * feature's slices, and says so. Never guessed.
   */
  stage: StageSchema.optional(),
  /** The Owning team the feature's ticket names, where the tracker says one. Left out when it names none. */
  owningTeam: z.string().min(1).max(200).optional(),
});
export type Feature = z.infer<typeof FeatureSchema>;

/** The most blockers one slice or task carries. A tracker may hold more; nobody reads past this many. */
export const MAX_BLOCKERS = 20;
export const MAX_BLOCKER_TITLE = 200;

/**
 * The thing in the way of a slice or a task. Only blockers that are still open are held:
 * one that has been dealt with is no longer in the way.
 */
export const BlockerSchema = z.object({
  /** The blocking ticket, or null when the tracker only says "blocked" (a flag with no ticket). */
  key: z.string().min(1).nullable(),
  /** As the tracker gave it: untrusted text. */
  title: z.string().max(MAX_BLOCKER_TITLE),
  /** The blocking ticket in the tracker. Null when there is no ticket, or nowhere to open it. */
  url: UrlField,
  /** Who it waits on and since when: only where the tracker states them. No tracker adapter reads either yet. */
  waitingOn: z.string().min(1).max(200).optional(),
  since: z.iso.datetime().optional(),
});
export type Blocker = z.infer<typeof BlockerSchema>;

export const MAX_INTENT_BLOCKS = 200;
export const MAX_INTENT_LIST_ITEMS = 200;
/** One block's text. A paragraph longer than this is cut by whoever makes the blocks. */
export const MAX_INTENT_BLOCK_TEXT = 4000;
export const MAX_INTENT_ITEM_TEXT = 1000;
export const MAX_INTENT_LIST_DEPTH = 5;
/** All the text of all the blocks together. */
export const MAX_INTENT_BLOCKS_TEXT = 60_000;

const BlockText = z.string().max(MAX_INTENT_BLOCK_TEXT);

/**
 * One piece of the intent with the shape its author gave it. Text only: there is no block that holds
 * a link, an image, a mark or markup, so nothing in a ticket can become any of those on a page.
 * Every object is strict, so a field that is not listed here is refused instead of carried along.
 */
export const IntentBlockSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('heading'), level: z.number().int().min(1).max(6), text: BlockText }),
  z.strictObject({ type: z.literal('paragraph'), text: BlockText }),
  z.strictObject({
    type: z.literal('list'),
    ordered: z.boolean(),
    items: z
      .array(
        z.strictObject({
          text: z.string().max(MAX_INTENT_ITEM_TEXT),
          /** How far in the item sits: 0 for the outermost list. */
          depth: z.number().int().min(0).max(MAX_INTENT_LIST_DEPTH),
        }),
      )
      .max(MAX_INTENT_LIST_ITEMS),
  }),
  z.strictObject({ type: z.literal('code'), text: BlockText }),
  z.strictObject({ type: z.literal('quote'), text: BlockText }),
  z.strictObject({ type: z.literal('rule') }),
]);
export type IntentBlock = z.infer<typeof IntentBlockSchema>;

/** How much text the blocks hold between them. */
export function intentBlocksTextLength(blocks: readonly IntentBlock[]): number {
  let total = 0;
  for (const block of blocks) {
    if (block.type === 'rule') continue;
    if (block.type === 'list') for (const item of block.items) total += item.text.length;
    else total += block.text.length;
  }
  return total;
}

export const IntentBlocksSchema = z
  .array(IntentBlockSchema)
  .max(MAX_INTENT_BLOCKS)
  .refine((blocks) => intentBlocksTextLength(blocks) <= MAX_INTENT_BLOCKS_TEXT, {
    message: 'the intent blocks hold too much text',
  });

/** The most stories one slice may be shown from. */
export const MAX_GROUPED_FROM = 50;

/** One version of a feature that could be released on its own. The unit of intent, commitment and release. */
export const SliceSchema = z.object({
  key: z.string().min(1),
  title: z.string(),
  featureKey: z.string().min(1).nullable(),
  stage: StageSchema,
  /** The words alone. The examples are read from this, so it stays as it always was. */
  intent: z.string(),
  /**
   * The same intent with its headings, lists and so on kept, for reading. Empty when the tracker
   * gives no structure: a page then falls back to `intent`.
   */
  intentBlocks: IntentBlocksSchema.default([]),
  examples: z.array(ExampleSchema),
  owningTeam: z.string().min(1).nullable(),
  /** When the tracker last recorded a change. Null when it does not say: an unknown time is not guessed. */
  updatedAt: z.iso.datetime().nullable(),
  /** What is in the way of the slice itself. Its tasks carry their own. */
  blockers: z.array(BlockerSchema).max(MAX_BLOCKERS).default([]),
  /** The slice's ticket in the tracker. */
  url: UrlField,
  /**
   * Where the slice stands in the tracker's order of priority: see `compareRank`. Null when the
   * tracker keeps no such order, or it could not be read.
   */
  rank: RankSchema.nullable().default(null),
  /**
   * Set when the tracker holds this slice as several stories and an adapter shows them as one: the
   * keys of those stories. It is there so a page can say so, and for nothing else: no rule, gate or
   * count may read meaning into it.
   */
  grouped: z
    .object({ from: z.array(z.string().min(1).max(100)).min(1).max(MAX_GROUPED_FROM) })
    .nullable()
    .default(null),
  /**
   * Set only for work the boards recognise beside a slice: a spike (a time-boxed question) or
   * enabling work (it delivers no user outcome, and makes later slices possible). Left out for a
   * slice, so a slice reads exactly as it always did. Such work shows on the boards with a plain
   * marker and counts against column limits like any work; it is not held to the ready
   * conditions, reporting counts it apart from slices, and the roadmap does not list it.
   */
  kind: z.enum(['spike', 'enabling']).optional(),
  /**
   * Set only for a slice the tracker recognises as improvement work (`tracker.workKinds.improvement`):
   * it makes the next slices cheaper. It is still a slice in every way, so it is no `kind`; the boards
   * say when it has waited near the top of Committed. Left out otherwise.
   */
  improvement: z.literal(true).optional(),
});
export type Slice = z.infer<typeof SliceSchema>;

/** What the work is: a slice unless the tracker's adapter said otherwise. */
export type WorkKind = 'slice' | 'spike' | 'enabling';
export const workKind = (work: { kind?: 'spike' | 'enabling' | undefined }): WorkKind => work.kind ?? 'slice';
/** The plain marker a board shows on such work. Null for a slice. */
export function workKindSaid(work: { kind?: 'spike' | 'enabling' | undefined }): string | null {
  return work.kind === 'spike' ? 'Spike' : work.kind === 'enabling' ? 'Enabling work' : null;
}

/** A technical piece of a slice. The unit of deployment. */
export const TaskSchema = z.object({
  key: z.string().min(1),
  sliceKey: z.string().min(1),
  title: z.string(),
  stage: StageSchema,
  repo: z.string().min(1).nullable(),
  blockers: z.array(BlockerSchema).max(MAX_BLOCKERS).default([]),
  /** The task's ticket in the tracker. */
  url: UrlField,
  /**
   * For a task of a slice the tracker shows from several stories, one for each platform: the
   * platform of the story it is, or is under. Left out for any other task. It is there to be
   * shown, and for nothing else.
   */
  platform: z.string().min(1).max(30).optional(),
  /** For such a slice's task that sits under one of its stories: that story's key. */
  under: z.string().min(1).max(100).optional(),
  /**
   * The risk tier the task was created with from an approved plan. Left out for a task that
   * carries none: one made by hand, or made before plans said a tier.
   */
  risk: z.enum(['low', 'medium', 'high']).optional(),
});
export type Task = z.infer<typeof TaskSchema>;
