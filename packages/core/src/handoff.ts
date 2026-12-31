import { z } from 'zod';
import type { BrokenGate } from './gates.js';

/**
 * Handing work to an agent on a person's own machine. What is kept of it is one note on the
 * slice, readable in the tracker: dated lines, only ever added to. A line names the ticket handed
 * off, what happened, the preset used and the branch, and never a person: the tracker already
 * says whose comment it is.
 *
 * Schemas and pure rules only, so a browser can load this.
 */

/** The note on a slice's ticket that holds its hand-offs. */
export const HANDOFF_MARKER = 'handoff';
/** The gate that asks for a comment when work that is not ready is handed off. */
export const HANDOFF_GATE_ID = 'handoff-unready';
export const HANDOFF_GATE_NAME = 'Hand-off before ready';

/** How many lines one note keeps. Past it the oldest go, and are counted. */
export const MAX_HANDOFF_LINES = 40;
export const MAX_HANDOFF_REASON = 200;
export const MAX_HANDOFF_COMMENT = 1000;
/** Git ref names are bounded here, well inside what git allows. */
export const MAX_BRANCH_CHARS = 80;
const MAX_SLUG_CHARS = 40;

const ITEM_KEY = /^[A-Za-z][A-Za-z0-9_]{0,49}-\d{1,12}$/;
const BRANCH = /^rf\/[A-Za-z][A-Za-z0-9_]{0,49}-\d{1,12}(?:-[a-z0-9]+)*$/;

export const HANDOFF_EVENTS = ['started', 'finished', 'failed', 'discarded'] as const;
export type HandoffEvent = (typeof HANDOFF_EVENTS)[number];
export const HANDOFF_MODES = ['run', 'paste'] as const;
export type HandoffMode = (typeof HANDOFF_MODES)[number];
/**
 * What a line on the ticket may say the work was handed to. `cloud` is a hand-off to a cloud-agents
 * run (docs/handoff.md, "In the cloud"): it has no worktree, and it is a mode of the note and not a
 * setting a request or the config can choose, so the local modes above are exactly as they were.
 */
export const HANDOFF_LINE_MODES = [...HANDOFF_MODES, 'cloud'] as const;
export type HandoffLineMode = (typeof HANDOFF_LINE_MODES)[number];
/** The preset a cloud line carries. */
export const CLOUD_HANDOFF_PRESET = 'cloud-agents';
/** The id cloud-agents gives a session: letters, digits, hyphen and underscore, as its routes accept. */
export const CLOUD_SESSION_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** One dated line. Strict, and with no field for a person. */
export const HandoffLineSchema = z.strictObject({
  at: z.iso.datetime(),
  /** The ticket handed off: the slice's key, or a task's. */
  key: z.string().regex(ITEM_KEY),
  event: z.enum(HANDOFF_EVENTS),
  mode: z.enum(HANDOFF_LINE_MODES),
  /** The preset's name, or "command" for a harness written out, or "paste". Never its arguments. */
  preset: z.string().min(1).max(40),
  branch: z.string().max(MAX_BRANCH_CHARS).regex(BRANCH),
  /** On `started`: the commit of the repo's default branch the work was cut from. */
  commit: z
    .string()
    .regex(/^[0-9a-f]{7,40}$/)
    .optional(),
  /** On `finished`: how many commits the branch holds beyond that commit. */
  commits: z.number().int().min(0).max(100_000).optional(),
  /** On `failed`: a short reason, in Rangefinder's own words. */
  reason: z.string().min(1).max(MAX_HANDOFF_REASON).optional(),
  /** A `cloud` line: the cloud-agents session the work was handed to. Never a token, never an address. */
  session: z.string().regex(CLOUD_SESSION_ID).optional(),
  /** On `started`: the person ticked "start another anyway". */
  another: z.literal(true).optional(),
  /** On `started`: the gate that asked, and the whole of the comment that answered it. */
  gate: z
    .strictObject({ id: z.string().min(1).max(40), comment: z.string().min(1).max(MAX_HANDOFF_COMMENT) })
    .optional(),
});
export type HandoffLine = z.infer<typeof HandoffLineSchema>;

/** The id cloud-agents gives a space: letters, digits, hyphen and underscore, as its routes accept. */
export const CLOUD_SPACE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The space made in cloud-agents for this slice (docs/design/cloud-spaces.md), remembered so a
 * second press reuses it and never makes another. It holds what Rangefinder did and nothing the
 * tracker or cloud-agents said: the space's id, the ticket key it was named by, and, once the
 * approved plan was saved there as a DRAFT, the hash of that plan and the draft's version number.
 * It says nothing of approval: the plan is approved in cloud-agents, and that is read, not kept.
 */
export const HandoffSpaceSchema = z.strictObject({
  at: z.iso.datetime(),
  id: z.string().regex(CLOUD_SPACE_ID),
  /** The ticket key the space is named by. */
  name: z.string().regex(ITEM_KEY),
  /** Set once the slice's approved plan has been saved in the space as a draft. */
  plan: z
    .strictObject({
      at: z.iso.datetime(),
      /** The whole sha-256 of the approved plan that was saved (`planHash`). */
      hash: z.string().regex(/^[0-9a-f]{64}$/),
      /** The version number cloud-agents gave the draft. */
      version: z.string().regex(/^\d{1,9}$/),
    })
    .optional(),
});
export type HandoffSpace = z.infer<typeof HandoffSpaceSchema>;

/**
 * The note. Version 1 is the note as it always was. Version 2 is the same note with `space`, and is
 * written only once a space has been made for the slice (which is off unless
 * `handoff.cloud.spaces.enabled` is set). A reader of this version reads both. A reader of an older
 * version cannot read a version 2 note: it takes it for a note it cannot read, leaves it alone and
 * starts no hand-off from it until it is put right, which is the safe way for it to fail. A note
 * whose version says one thing and whose body the other (a version 1 with a space, a version 2
 * without) is not read either.
 */
export const HandoffRecordSchema = z
  .strictObject({
    version: z.union([z.literal(1), z.literal(2)]),
    sliceKey: z.string().min(1).max(100),
    /** Oldest first. */
    lines: z.array(HandoffLineSchema).max(MAX_HANDOFF_LINES),
    /** How many of the oldest lines were let go to stay within the bound. Left out when none. */
    dropped: z.number().int().min(1).max(1_000_000).optional(),
    space: HandoffSpaceSchema.optional(),
  })
  .refine((record) => (record.version === 2) === (record.space !== undefined), {
    message: 'a version 2 note has a space and a version 1 note has none',
  });
export type HandoffRecord = z.infer<typeof HandoffRecordSchema>;

/**
 * The branch for work handed off: `rf/<ticket-key>-<short-slug>`, the slug made from the title
 * from lower-case letters, digits and single hyphens only, bounded. `again` is for a second
 * branch for the same ticket. Throws for a key that is not a ticket key: no branch is made from it.
 */
export function handoffBranch(key: string, title: string, again = 1): string {
  if (!ITEM_KEY.test(key)) throw new Error('not a ticket key');
  const slug =
    title
      .normalize('NFD')
      .replace(/\p{M}+/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, MAX_SLUG_CHARS)
      .replace(/-+$/g, '') || 'work';
  const suffix = again > 1 ? `-${Math.min(again, 999)}` : '';
  return `rf/${key}-${slug}${suffix}`.slice(0, MAX_BRANCH_CHARS).replace(/-+$/g, '');
}

/** The record with one line added at the end. The oldest go, and are counted, past the bound. */
export function addHandoffLine(
  held: HandoffRecord | null,
  sliceKey: string,
  line: HandoffLine,
): HandoffRecord {
  const all = [...(held?.lines ?? []), line];
  const over = Math.max(0, all.length - MAX_HANDOFF_LINES);
  const dropped = (held?.dropped ?? 0) + over;
  return {
    version: held?.space === undefined ? 1 : 2,
    sliceKey,
    lines: all.slice(over),
    ...(dropped > 0 ? { dropped } : {}),
    ...(held?.space === undefined ? {} : { space: held.space }),
  } as HandoffRecord;
}

/** The record with the slice's space set (made, or its plan draft saved). The lines are as they were. */
export function withHandoffSpace(
  held: HandoffRecord | null,
  sliceKey: string,
  space: HandoffSpace,
): HandoffRecord {
  return {
    version: 2,
    sliceKey,
    lines: held?.lines ?? [],
    ...(held?.dropped === undefined ? {} : { dropped: held.dropped }),
    space,
  };
}

/** The last line recorded for a ticket, or null. */
export function lastLineFor(record: HandoffRecord | null, key: string): HandoffLine | null {
  return record?.lines.findLast((line) => line.key === key) ?? null;
}

/**
 * Whether the last line for the ticket is a start made within `freshMs` of `now`: an agent may
 * still be working on it. A start that is older is taken to have ended without a word.
 */
export function startIsFresh(
  record: HandoffRecord | null,
  key: string,
  now: number,
  freshMs: number,
): boolean {
  const last = lastLineFor(record, key);
  if (last?.event !== 'started') return false;
  const at = Date.parse(last.at);
  return Number.isFinite(at) && now - at < freshMs && now >= at;
}

const minute = (at: string): string => `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;

/** One line as words, for whoever reads the ticket. Never read back: the data is. */
export function handoffLineWords(line: HandoffLine): string {
  const who = `${line.key}`;
  const how = `(${line.preset}, ${line.mode})`;
  if (line.mode === 'cloud') return cloudLineWords(line, who);
  switch (line.event) {
    case 'started':
      return line.mode === 'paste'
        ? `${minute(line.at)}: ${who} prepared to paste into an agent ${how} on branch ${line.branch}.`
        : `${minute(line.at)}: ${who} handed to an agent ${how} on branch ${line.branch}.`;
    case 'finished': {
      const n = line.commits ?? 0;
      return `${minute(line.at)}: ${who} finished with ${n} commit${n === 1 ? '' : 's'} on branch ${line.branch}.`;
    }
    case 'failed':
      return `${minute(line.at)}: ${who} failed: ${line.reason ?? 'no reason was given'} (branch ${line.branch}).`;
    case 'discarded':
      return `${minute(line.at)}: ${who} discarded: the worktree and branch ${line.branch} were removed.`;
  }
}

/** A cloud line as words. A count that was not known is not made up: it says so. */
function cloudLineWords(line: HandoffLine, who: string): string {
  const on = `on branch ${line.branch}`;
  const session = line.session ? ` (cloud-agents session ${line.session})` : '';
  switch (line.event) {
    case 'started':
      return `${minute(line.at)}: ${who} handed to a cloud-agents run${session} ${on}.`;
    case 'finished': {
      const n = line.commits;
      const count =
        n === undefined
          ? 'the number of commits was not known'
          : `${n} commit${n === 1 ? '' : 's'} ahead of the default branch`;
      return `${minute(line.at)}: ${who} cloud run ended${session}: ${count} ${on}, as cloud-agents reported it.`;
    }
    case 'failed':
      return `${minute(line.at)}: ${who} cloud run failed${session}: ${line.reason ?? 'no reason was given'} (branch ${line.branch}).`;
    case 'discarded':
      return `${minute(line.at)}: ${who} discarded (branch ${line.branch}).`;
  }
}

const flat = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
const cut = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;

/**
 * What a gate comment leaves in the gate log when the act was a hand-off to an agent: the same
 * line as for other acts, saying so. It is for no stage. The note on the ticket holds the whole
 * comment; this line may be cut to fit.
 */
export function handoffGateCommentLine(input: { gate: BrokenGate; comment: string }): string {
  const reason = cut(flat(input.gate.reason), 140);
  const head = `Gate comment [${input.gate.id}] on the hand-off to an agent: ${reason} Comment: `;
  return `${head}${cut(flat(input.comment), Math.max(1, 300 - head.length))}`;
}

/** What a page or the command line is told of one hand-off: the ticket handed off, and where the work stands. */
export const MAX_HANDOFF_PACK_CHARS = 200_000;
export const MAX_HANDOFF_SAID_CHARS = 4000;

export const HandoffResultSchema = z.strictObject({
  state: z.enum(HANDOFF_EVENTS),
  mode: z.enum(HANDOFF_MODES),
  preset: z.string().min(1).max(40),
  branch: z.string().max(MAX_BRANCH_CHARS),
  /** Where the worktree is on this machine. Null once it is discarded. */
  worktree: z.string().max(1000).nullable(),
  /** The default branch the work was cut from, and the commit that branch's tip was at. */
  baseBranch: z.string().max(200).nullable(),
  baseCommit: z.string().max(64).nullable(),
  /** `paste`: the file the pack was written to (beside the worktree, never inside it), and its text. */
  packFile: z.string().max(1000).nullable(),
  pack: z.string().max(MAX_HANDOFF_PACK_CHARS).nullable(),
  /** What the agent said, bounded, with the secrets it was given taken out. Null when it said nothing or was not run. */
  said: z.string().max(MAX_HANDOFF_SAID_CHARS).nullable(),
  /** Why it failed, in Rangefinder's own words. */
  failed: z.string().max(MAX_HANDOFF_REASON).nullable(),
  /** `git log` of the branch beyond the base commit. */
  commitCount: z.number().int().min(0),
  commits: z.array(z.strictObject({ sha: z.string().max(64), subject: z.string().max(200) })).max(30),
  diffStat: z.string().max(8000),
  uncommitted: z.array(z.string().max(300)).max(50),
  uncommittedCount: z.number().int().min(0),
  /** Copy-ready commands for the person, to run with their own tools. Rangefinder runs none of them. */
  commands: z.array(z.string().max(1000)).max(8),
});
export type HandoffResult = z.infer<typeof HandoffResultSchema>;

export const HandoffViewSchema = z.strictObject({
  /** The ticket asked about: a slice's key, or a task's. */
  key: z.string().min(1).max(100),
  kind: z.enum(['slice', 'task']),
  /** Whether hand-off is switched on here at all. When it is not, nothing else here means anything. */
  enabled: z.boolean(),
  /** Whether a hand-off can be started now. */
  available: z.boolean(),
  /** In plain words, why not. */
  reason: z.string().max(600).nullable(),
  mode: z.enum(HANDOFF_MODES).nullable(),
  /** The agent's label: the preset's name, or the program's. Never its arguments. */
  agent: z.string().max(80).nullable(),
  repo: z.string().max(200).nullable(),
  /** The branch the next hand-off would be made on. */
  branch: z.string().max(MAX_BRANCH_CHARS).nullable(),
  /** The gate that would ask for a comment, with why. Empty when none would. */
  gates: z
    .array(z.strictObject({ id: z.string().max(40), name: z.string().max(100), reason: z.string().max(300) }))
    .max(2),
  /** A hand-off of this ticket was started a short while ago and not recorded as ended: starting another needs the tick. */
  startAnotherNeeded: z.boolean(),
  /** This ticket's lines, oldest first, at most the last ten. */
  lines: z.array(HandoffLineSchema).max(10),
  /** How many of this ticket's lines are older than those listed. */
  olderLines: z.number().int().min(0),
  /** The note on the ticket is there and cannot be read: said in words, never written over. */
  unreadable: z.string().max(600).nullable(),
  /** The latest hand-off of this ticket that has not been discarded, read from git now. */
  result: HandoffResultSchema.nullable(),
  notes: z.array(z.string().max(600)).max(10),
});
export type HandoffView = z.infer<typeof HandoffViewSchema>;

/** What a person sends to start a hand-off. */
export const HandoffStartSchema = z.strictObject({
  /** A task of the slice. Left out, the slice itself is handed off. */
  task: z.string().regex(ITEM_KEY).optional(),
  /** Left out, the mode the config file sets. */
  mode: z.enum(HANDOFF_MODES).optional(),
  /** The person's words, when the hand-off gate asks. */
  comment: z.string().max(MAX_HANDOFF_COMMENT).optional(),
  /** "Start another anyway": the person ticked it. */
  startAnother: z.boolean().optional(),
});
export type HandoffStart = z.infer<typeof HandoffStartSchema>;

export const HandoffDiscardSchema = z.strictObject({ task: z.string().regex(ITEM_KEY).optional() });
