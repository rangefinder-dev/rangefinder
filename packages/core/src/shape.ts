import { z } from 'zod';
import { isLinkUrl } from './slice.js';
import { hasVisibleCharacter } from './visible.js';

/**
 * Shape: between slicing and specifying, a designer and a technical lead work out what a slice
 * looks like and how it will be built, enough to specify it. What Rangefinder keeps of that is
 * small: on a slice, a link to its design and one to its solution design (or a line saying why
 * none is needed) and the two names; on a feature, a link to its journey and links to its
 * decision records. Each is a note on the ticket, written only by a person's explicit act.
 *
 * A link is an address and an optional short label. It is shown, never fetched: nothing here or
 * anywhere reads what it points at.
 *
 * Schemas, types and pure rules only, so a browser can load this.
 */

export const SHAPE_VERSION = 1;
export const MAX_SHAPE_LABEL = 80;
export const MAX_SHAPE_NAME = 80;
/** The one line that says why a slice needs no design, or no solution design. */
export const MAX_SHAPE_NONE_NEEDED = 300;
/** Short enough that the line people read on the ticket holds all of it. */
export const MAX_SHAPE_URL = 500;
/** How many replaced links a note keeps. Past it the oldest goes, and only the oldest. */
export const MAX_EARLIER_SHAPE_LINKS = 5;
export const MAX_DECISION_RECORDS = 10;
/** How many slices' shape notes one request for a board reads. More are counted and not read. */
export const MAX_SHAPES_READ = 30;
/** The longest time box a spike may carry, in days. A longer question is a slice. */
export const MAX_TIME_BOX_DAYS = 30;

const line = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u, 'must be plain text on one line')
    .refine((value) => value.trim() !== '', 'must not be blank');

/** Only an absolute https address, by the rule every link out goes by (`isLinkUrl`), and short. */
export const ShapeUrlSchema = z
  .string()
  .max(MAX_SHAPE_URL)
  .refine(isLinkUrl, { message: 'must be an absolute https address' });

/** A link as a person gives it. */
const LinkInput = { url: ShapeUrlSchema, label: line(MAX_SHAPE_LABEL).optional() };

/** A link as it is kept: with who set it and when. */
export const ShapeLinkSchema = z.strictObject({
  ...LinkInput,
  by: line(MAX_SHAPE_NAME),
  at: z.iso.datetime(),
});
export type ShapeLink = z.infer<typeof ShapeLinkSchema>;

export const SHAPE_LINK_KINDS = ['design', 'solution-design'] as const;
export type ShapeLinkKind = (typeof SHAPE_LINK_KINDS)[number];
export const FEATURE_LINK_KINDS = ['journey', 'decision-record'] as const;

const earlier = <T extends readonly [string, ...string[]]>(kinds: T) =>
  z
    .array(
      z.strictObject({
        what: z.enum(kinds),
        ...LinkInput,
        by: line(MAX_SHAPE_NAME),
        at: z.iso.datetime(),
        /** When another was put in its place, or it was taken away. */
        until: z.iso.datetime(),
      }),
    )
    .max(MAX_EARLIER_SHAPE_LINKS)
    .optional();

/**
 * A spike's time box: how many days it was given, from the day the box was set (`startedOn`,
 * kept when the number of days is changed later). Advice only: nothing is moved when it runs out.
 */
export const TimeBoxSchema = z.strictObject({
  days: z.number().int().min(1).max(MAX_TIME_BOX_DAYS),
  startedOn: z.iso.date(),
  by: line(MAX_SHAPE_NAME),
  at: z.iso.datetime(),
});
export type TimeBox = z.infer<typeof TimeBoxSchema>;

/** What the note on a slice holds: read back from a comment people can edit, so strict and bounded. */
export const ShapeNoteSchema = z
  .strictObject({
    version: z.literal(SHAPE_VERSION),
    sliceKey: z.string().min(1).max(100),
    design: ShapeLinkSchema.optional(),
    /** In place of a design link: why this slice needs none (it has no user interface, say). */
    designNotNeeded: line(MAX_SHAPE_NONE_NEEDED).optional(),
    solutionDesign: ShapeLinkSchema.optional(),
    solutionDesignNotNeeded: line(MAX_SHAPE_NONE_NEEDED).optional(),
    /** Roles on the slice, as names typed. Not assignees: no report and no roadmap carries them. */
    designer: line(MAX_SHAPE_NAME).optional(),
    technicalLead: line(MAX_SHAPE_NAME).optional(),
    /** For a spike: the days it was given. Set only for a spike, by a person's act. */
    timeBox: TimeBoxSchema.optional(),
    /** Who made the last change, and when. */
    by: line(MAX_SHAPE_NAME),
    at: z.iso.datetime(),
    /** Links that another has since been put in place of, newest first. Left out when there is none. */
    earlier: earlier(SHAPE_LINK_KINDS),
  })
  .refine(
    (note) =>
      !(note.design && note.designNotNeeded) && !(note.solutionDesign && note.solutionDesignNotNeeded),
    {
      message: 'holds a link and a line saying none is needed for the same thing',
    },
  );
export type ShapeNote = z.infer<typeof ShapeNoteSchema>;

/** What the note on a feature's ticket holds. */
export const FeatureShapeNoteSchema = z.strictObject({
  version: z.literal(SHAPE_VERSION),
  featureKey: z.string().min(1).max(100),
  journey: ShapeLinkSchema.optional(),
  decisionRecords: z.array(ShapeLinkSchema).max(MAX_DECISION_RECORDS).optional(),
  by: line(MAX_SHAPE_NAME),
  at: z.iso.datetime(),
  earlier: earlier(FEATURE_LINK_KINDS),
});
export type FeatureShapeNote = z.infer<typeof FeatureShapeNoteSchema>;

/** One person's one act on a slice's shape. */
export const ShapeActSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('set-link'), what: z.enum(SHAPE_LINK_KINDS), ...LinkInput }),
  z.strictObject({
    type: z.literal('none-needed'),
    what: z.enum(SHAPE_LINK_KINDS),
    /** One line with something in it that can be seen: the rule every reason goes by. */
    why: line(MAX_SHAPE_NONE_NEEDED).refine(hasVisibleCharacter, 'must say why in words that can be seen'),
  }),
  z.strictObject({ type: z.literal('clear'), what: z.enum(SHAPE_LINK_KINDS) }),
  z.strictObject({
    type: z.literal('set-time-box'),
    days: z.number().int().min(1).max(MAX_TIME_BOX_DAYS),
  }),
  z.strictObject({ type: z.literal('clear-time-box') }),
  z.strictObject({
    type: z.literal('set-name'),
    role: z.enum(['designer', 'technical-lead']),
    /** Blank takes the name away. */
    name: z
      .string()
      .max(MAX_SHAPE_NAME)
      .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u, 'must be plain text on one line'),
  }),
]);
export type ShapeAct = z.infer<typeof ShapeActSchema>;

/** One person's one act on a feature's shape. */
export const FeatureShapeActSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('set-journey'), ...LinkInput }),
  z.strictObject({ type: z.literal('clear-journey') }),
  z.strictObject({ type: z.literal('add-decision-record'), ...LinkInput }),
  z.strictObject({ type: z.literal('remove-decision-record'), url: ShapeUrlSchema }),
]);
export type FeatureShapeAct = z.infer<typeof FeatureShapeActSchema>;

export interface ShapeActor {
  by: string;
  at: string;
}

export type ShapeActResult<T> =
  /** `dropped`: an earlier link was let go to make room for the one this act replaced. */
  { ok: true; note: T; did: string; dropped: boolean } | { ok: false; reason: string };

const NOTHING = 'That changes nothing: the shape already says so.';
const SAID: Record<ShapeLinkKind | 'journey' | 'decision-record', string> = {
  design: 'design',
  'solution-design': 'solution design',
  journey: 'journey',
  'decision-record': 'decision record',
};
const upper = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

type Earlier<K> = Array<{ what: K; url: string; label?: string; by: string; at: string; until: string }>;

/** `link`, replaced now, at the head of the earlier ones: the last few are kept. */
function withEarlier<K>(
  held: Earlier<K> | undefined,
  what: K,
  link: ShapeLink | undefined,
  until: string,
): { earlier: Earlier<K>; dropped: boolean } {
  const before = held ?? [];
  if (!link) return { earlier: before, dropped: false };
  const all = [{ what, ...link, until }, ...before];
  return { earlier: all.slice(0, MAX_EARLIER_SHAPE_LINKS), dropped: all.length > MAX_EARLIER_SHAPE_LINKS };
}

const made = (input: { url: string; label?: string | undefined }, actor: ShapeActor): ShapeLink => ({
  url: input.url,
  ...(input.label !== undefined ? { label: input.label.trim() } : {}),
  by: actor.by,
  at: actor.at,
});
const sameLink = (held: ShapeLink | undefined, input: { url: string; label?: string | undefined }) =>
  held !== undefined && held.url === input.url && (held.label ?? '') === (input.label?.trim() ?? '');

/** Without the keys whose value is undefined, and without an empty list of earlier links. */
function tidy<T extends Record<string, unknown>>(note: T): T {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(note)) {
    if (value === undefined) continue;
    if ((name === 'earlier' || name === 'decisionRecords') && Array.isArray(value) && value.length === 0)
      continue;
    out[name] = value;
  }
  return out as T;
}

/** The act applied to a slice's shape note (or to none yet). Pure: nothing is read or written. */
export function applyShapeAct(
  current: ShapeNote | null,
  sliceKey: string,
  act: ShapeAct,
  actor: ShapeActor,
): ShapeActResult<ShapeNote> {
  const base: ShapeNote = current ?? { version: SHAPE_VERSION, sliceKey, by: actor.by, at: actor.at };
  const next: ShapeNote = { ...base, by: actor.by, at: actor.at };
  let dropped = false;
  let did: string;
  if (act.type === 'set-time-box') {
    if (base.timeBox?.days === act.days) return { ok: false, reason: NOTHING };
    next.timeBox = {
      days: act.days,
      // Changing the days keeps the day the box began: only a new box begins today.
      startedOn: base.timeBox?.startedOn ?? actor.at.slice(0, 10),
      by: actor.by,
      at: actor.at,
    };
    did = `the time box is ${act.days} ${act.days === 1 ? 'day' : 'days'}`;
  } else if (act.type === 'clear-time-box') {
    if (!base.timeBox) return { ok: false, reason: NOTHING };
    next.timeBox = undefined;
    did = 'the time box is taken away';
  } else if (act.type === 'set-name') {
    const field = act.role === 'designer' ? 'designer' : 'technicalLead';
    const name = act.name.trim();
    if ((base[field] ?? '') === name) return { ok: false, reason: NOTHING };
    next[field] = name === '' ? undefined : name;
    const role = act.role === 'designer' ? 'designer' : 'technical lead';
    did = name === '' ? `the ${role} is no longer named` : `the ${role} is ${name}`;
  } else {
    const link = act.what === 'design' ? 'design' : 'solutionDesign';
    const none = act.what === 'design' ? 'designNotNeeded' : 'solutionDesignNotNeeded';
    const said = SAID[act.what];
    if (act.type === 'set-link') {
      if (sameLink(base[link], act)) return { ok: false, reason: NOTHING };
      const kept = withEarlier(base.earlier, act.what, base[link], actor.at);
      next.earlier = kept.earlier;
      dropped = kept.dropped;
      next[link] = made(act, actor);
      next[none] = undefined;
      did = `the ${said} is linked: ${act.url}`;
    } else if (act.type === 'none-needed') {
      const why = act.why.trim();
      if (base[none] === why) return { ok: false, reason: NOTHING };
      const kept = withEarlier(base.earlier, act.what, base[link], actor.at);
      next.earlier = kept.earlier;
      dropped = kept.dropped;
      next[link] = undefined;
      next[none] = why;
      did = `no ${said} is needed: "${why}"`;
    } else {
      if (base[link] === undefined && base[none] === undefined) return { ok: false, reason: NOTHING };
      const kept = withEarlier(base.earlier, act.what, base[link], actor.at);
      next.earlier = kept.earlier;
      dropped = kept.dropped;
      next[link] = undefined;
      next[none] = undefined;
      did = `the ${said} link is taken away`;
    }
  }
  const read = ShapeNoteSchema.safeParse(tidy(next));
  if (!read.success) return { ok: false, reason: 'That could not be kept as it was given.' };
  return { ok: true, note: read.data, did, dropped };
}

/** The act applied to a feature's shape note (or to none yet). Pure. */
export function applyFeatureShapeAct(
  current: FeatureShapeNote | null,
  featureKey: string,
  act: FeatureShapeAct,
  actor: ShapeActor,
): ShapeActResult<FeatureShapeNote> {
  const base: FeatureShapeNote = current ?? {
    version: SHAPE_VERSION,
    featureKey,
    by: actor.by,
    at: actor.at,
  };
  const next: FeatureShapeNote = { ...base, by: actor.by, at: actor.at };
  const records = base.decisionRecords ?? [];
  let dropped = false;
  let did: string;
  if (act.type === 'set-journey') {
    if (sameLink(base.journey, act)) return { ok: false, reason: NOTHING };
    const kept = withEarlier(base.earlier, 'journey' as const, base.journey, actor.at);
    next.earlier = kept.earlier;
    dropped = kept.dropped;
    next.journey = made(act, actor);
    did = `the journey is linked: ${act.url}`;
  } else if (act.type === 'clear-journey') {
    if (!base.journey) return { ok: false, reason: NOTHING };
    const kept = withEarlier(base.earlier, 'journey' as const, base.journey, actor.at);
    next.earlier = kept.earlier;
    dropped = kept.dropped;
    next.journey = undefined;
    did = 'the journey link is taken away';
  } else if (act.type === 'add-decision-record') {
    if (records.some((one) => one.url === act.url)) {
      return { ok: false, reason: 'That decision record is already linked.' };
    }
    if (records.length >= MAX_DECISION_RECORDS) {
      return {
        ok: false,
        reason: `A feature holds at most ${MAX_DECISION_RECORDS} decision records. Remove one first.`,
      };
    }
    next.decisionRecords = [...records, made(act, actor)];
    did = `a decision record is linked: ${act.url}`;
  } else {
    const gone = records.find((one) => one.url === act.url);
    if (!gone) return { ok: false, reason: 'No decision record with that address is linked.' };
    const kept = withEarlier(base.earlier, 'decision-record' as const, gone, actor.at);
    next.earlier = kept.earlier;
    dropped = kept.dropped;
    next.decisionRecords = records.filter((one) => one !== gone);
    did = `a decision record is no longer linked: ${act.url}`;
  }
  const read = FeatureShapeNoteSchema.safeParse(tidy(next));
  if (!read.success) return { ok: false, reason: 'That could not be kept as it was given.' };
  return { ok: true, note: read.data, did, dropped };
}

const day = (at: string): string => at.slice(0, 10);
const linkWords = (link: { url: string; label?: string | undefined }): string =>
  `${link.label ? `${link.label} ` : ''}${link.url}`;
const earlierLines = (
  held: ReadonlyArray<{
    what: keyof typeof SAID;
    url: string;
    label?: string | undefined;
    by: string;
    at: string;
    until: string;
  }>,
): string[] =>
  held.length === 0
    ? []
    : [
        'Earlier links, newest first:',
        ...held.map(
          (one) =>
            `- ${upper(SAID[one.what])} until ${day(one.until)}: ${linkWords(one)} (set by ${one.by} on ${day(one.at)})`,
        ),
      ];

/** The part of a slice's shape note that people read on the ticket. Nothing ever parses it. */
export function shapeNoteLines(note: ShapeNote): { summary: string; more: string[] } {
  const part = (said: string, link: ShapeLink | undefined, none: string | undefined): string[] =>
    link ? [`${said}: ${linkWords(link)}`] : none ? [`${said}: none needed. ${none}`] : [];
  return {
    summary: `Shape of ${note.sliceKey}. Kept by Rangefinder: change it there, not here.`,
    more: [
      ...part('Design', note.design, note.designNotNeeded),
      ...part('Solution design', note.solutionDesign, note.solutionDesignNotNeeded),
      ...(note.designer ? [`Designer: ${note.designer}`] : []),
      ...(note.technicalLead ? [`Technical lead: ${note.technicalLead}`] : []),
      ...(note.timeBox
        ? [
            `Time box: ${note.timeBox.days} ${note.timeBox.days === 1 ? 'day' : 'days'} from ${note.timeBox.startedOn}`,
          ]
        : []),
      ...earlierLines(note.earlier ?? []),
    ],
  };
}

/** The part of a feature's shape note that people read on the ticket. */
export function featureShapeNoteLines(note: FeatureShapeNote): { summary: string; more: string[] } {
  return {
    summary: `Shape of the feature ${note.featureKey}. Kept by Rangefinder: change it there, not here.`,
    more: [
      ...(note.journey ? [`Journey: ${linkWords(note.journey)}`] : []),
      ...(note.decisionRecords ?? []).map((one) => `Decision record: ${linkWords(one)}`),
      ...earlierLines(note.earlier ?? []),
    ],
  };
}

/** Where a spike stands against its time box, as a page says it. */
export const TimeBoxStatusSchema = z.object({
  days: z.number().int().min(1).max(MAX_TIME_BOX_DAYS),
  startedOn: z.iso.date(),
  /** Whole days from `startedOn` to today. */
  elapsedDays: z.number().int().min(0),
  state: z.enum(['within', 'last-day', 'over']),
  said: z.string().min(1).max(600),
});
export type TimeBoxStatus = z.infer<typeof TimeBoxStatusSchema>;

const dayCount = (n: number): string => `${n} ${n === 1 ? 'day' : 'days'}`;

/**
 * Elapsed against the box, in words, with what to decide when it is over. Pure. Advice only:
 * nothing is blocked, moved or closed by a box that has run out.
 */
export function timeBoxStatus(box: Pick<TimeBox, 'days' | 'startedOn'>, today: string): TimeBoxStatus {
  const elapsed = Math.max(
    0,
    Math.floor((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${box.startedOn}T00:00:00Z`)) / 86_400_000),
  );
  const head = `Time box: ${dayCount(box.days)}, begun ${box.startedOn}. ${dayCount(elapsed)} elapsed.`;
  if (elapsed > box.days) {
    return {
      days: box.days,
      startedOn: box.startedOn,
      elapsedDays: elapsed,
      state: 'over',
      said: `${head} ${dayCount(elapsed - box.days)} over the box. Decide what the spike has shown, or whether to extend the box. Nothing is stopped or moved by this.`,
    };
  }
  const left = box.days - elapsed;
  return {
    days: box.days,
    startedOn: box.startedOn,
    elapsedDays: elapsed,
    state: left === 0 ? 'last-day' : 'within',
    said: left === 0 ? `${head} Today is the last day of the box.` : `${head} ${dayCount(left)} left.`,
  };
}

/** The two ready conditions that come from the shape, in order. */
export const SHAPE_CONDITION_IDS = ['design', 'solution-design'] as const;
export interface ShapeCondition {
  id: (typeof SHAPE_CONDITION_IDS)[number];
  met: boolean;
  reason: string;
}

/** What of a shape note the ready conditions read. */
export type ShapeForReady = Pick<
  ShapeNote,
  'design' | 'designNotNeeded' | 'solutionDesign' | 'solutionDesignNotNeeded'
>;

/** How a link is named in a sentence: its label, or failing that its host. The target is never read. */
function linkName(link: { url: string; label?: string | undefined }): string {
  if (link.label) return link.label;
  try {
    return new URL(link.url).host;
  } catch {
    return 'a link';
  }
}

/**
 * "Has a design" and "has a solution design": each met by a link, or by a line in the shape note
 * saying why none is needed, so a slice with no user interface can say so and meet the first.
 * `unreadable`: a shape note is there that could not be read. They advise, like the others.
 */
export function shapeReadyConditions(shape: ShapeForReady | null | 'unreadable'): ShapeCondition[] {
  const one = (
    id: ShapeCondition['id'],
    link: ShapeLink | undefined,
    none: string | undefined,
  ): ShapeCondition => {
    const said = SAID[id];
    if (shape === 'unreadable') {
      return {
        id,
        met: false,
        reason: `The shape note on this slice could not be read, so it is not known whether a ${said} is linked.`,
      };
    }
    if (link) return { id, met: true, reason: `A ${said} is linked: ${linkName(link)}.` };
    if (none) {
      return {
        id,
        met: true,
        reason: `No ${said} is linked. The shape note says why none is needed: "${none}"`,
      };
    }
    return {
      id,
      met: false,
      reason: `No ${said} is linked, and nothing says why none is needed. Link the ${said}, or say in a line why this slice needs none.`,
    };
  };
  const held = shape === 'unreadable' || shape === null ? undefined : shape;
  return [
    one('design', held?.design, held?.designNotNeeded),
    one('solution-design', held?.solutionDesign, held?.solutionDesignNotNeeded),
  ];
}

const Notices = z.array(z.string().max(600)).max(5).default([]);
const ConditionSchema = z.object({
  id: z.enum(SHAPE_CONDITION_IDS),
  met: z.boolean(),
  reason: z.string().min(1).max(600),
});

/** A feature's shape as a page shows it. */
export const FeatureShapeResponseSchema = z.object({
  /** False where writing to the tracker is off, or the tracker keeps no notes on features. */
  canWrite: z.boolean(),
  feature: z.object({ key: z.string().min(1).max(100), title: z.string() }),
  shape: FeatureShapeNoteSchema.nullable(),
  /**
   * The linked decision records as a page lists them, newest first by the day decided, each with
   * its one-line decision where one is recorded. From the note beside the shape note. Left out
   * by a server from before it.
   */
  decisionRecords: z
    .array(
      z.object({
        url: z.string(),
        label: z.string().nullable(),
        decidedOn: z.string().nullable(),
        decision: z.string().nullable(),
      }),
    )
    .max(MAX_DECISION_RECORDS)
    .optional(),
  /**
   * When each link here was last checked against the code or the system, by the link's address:
   * from the note of link checks beside the shape note. A link not named was never checked.
   * Left out by a server from before it.
   */
  checks: z.record(z.string(), z.object({ checkedOn: z.string(), checkedBy: z.string() })).optional(),
  notices: Notices,
});
export type FeatureShapeResponse = z.infer<typeof FeatureShapeResponseSchema>;

/** A slice's shape as its page shows it: its own note, its feature's links, and the two conditions. */
export const ShapeResponseSchema = z.object({
  /** False where writing to the tracker is off. */
  canWrite: z.boolean(),
  shape: ShapeNoteSchema.nullable(),
  conditions: z.array(ConditionSchema).length(2),
  /** True for a spike: only a spike carries a time box. Left out by a server from before it. */
  spike: z.boolean().optional(),
  /** Where a spike stands against its time box. Null for a spike with no box and for anything else. */
  timeBox: TimeBoxStatusSchema.nullable().optional(),
  /** The links kept on the slice's feature. Null for a slice with no feature, or one whose feature could not be read. */
  feature: FeatureShapeResponseSchema.nullable(),
  /**
   * When each link here was last checked against the code or the system, by the link's address:
   * from the note of link checks beside the shape note. A link not named was never checked.
   * Left out by a server from before it.
   */
  checks: z.record(z.string(), z.object({ checkedOn: z.string(), checkedBy: z.string() })).optional(),
  notices: Notices,
});
export type ShapeResponse = z.infer<typeof ShapeResponseSchema>;

/** The names on the shape notes of several slices, by key: only slices that have a note are named. */
export const ShapesResponseSchema = z.object({
  shapes: z.record(
    z.string().max(100),
    z.object({
      designer: z.string().max(MAX_SHAPE_NAME).nullable(),
      technicalLead: z.string().max(MAX_SHAPE_NAME).nullable(),
    }),
  ),
  /** How many of the keys asked for were not read: more than are read for one request. */
  notRead: z.number().int().min(0),
});
export type ShapesResponse = z.infer<typeof ShapesResponseSchema>;

/** How many slices' notes one reading for "shaped and not started" looks at. More are counted as not looked at. */
export const MAX_SHAPED_READ = 30;

/**
 * Slices a team has in Shaping and Specifying, by team. More than `limit` (the shaping limit) for a
 * team is pointed out. Advice: nothing is blocked.
 */
export const ShapedAheadSchema = z.object({
  /** `board.shapedLimit`. Null when the advice is off: nothing is then counted. */
  limit: z.number().int().min(1).nullable(),
  /** By team name, a slice with no team last. Only teams with at least one such slice. */
  teams: z
    .array(
      z.object({
        team: z.string().min(1).nullable(),
        count: z.number().int().min(1),
        /** The slices counted, furthest along first: at most 20 are named. */
        keys: z.array(z.string().min(1).max(100)).max(20),
        over: z.boolean(),
      }),
    )
    .max(200),
  /** Slices before Ready whose notes were not read: more than are read in one go. They are not counted. */
  notLookedAt: z.number().int().min(0),
});
export type ShapedAhead = z.infer<typeof ShapedAheadSchema>;

/** What a board says of a team that has more slices shaped and not started than the limit. */
export function shapedAheadWords(
  one: { team: string | null; count: number },
  limit: number,
  allTeams: boolean,
): string {
  const who = !allTeams ? '' : one.team === null ? ' with no team' : ` for ${one.team}`;
  return `${one.count} slices${who} are in Shaping and Specifying. The shaping limit is ${limit}: finish one before shaping another.`;
}
