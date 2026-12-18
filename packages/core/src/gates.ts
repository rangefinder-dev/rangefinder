import { z } from 'zod';
import type { Stage } from './stage.js';
import { hasVisibleCharacter } from './visible.js';

/**
 * Gates. A gate is a named rule looked at when a person asks to move a slice through
 * Rangefinder. A move that breaks one needs a comment saying why; with the comment the move goes
 * ahead. A gate never refuses a move, and nothing can be set that makes one refuse.
 */

/** A gate's stable id: what a request answers by, and what the gate log and the report count by. */
export const GATE_ID = /^[a-z][a-z0-9-]{0,39}$/;
export const GateIdSchema = z.string().regex(GATE_ID);

/** The most a person's comment may hold. Its length is the only thing bounded: never what it says. */
export const MAX_GATE_COMMENT = 1000;
/** The most gates one move can break at once, and so the most one answer names. */
export const MAX_BROKEN_GATES = 10;
export const MAX_GATE_REASON = 300;

/** One gate a move breaks: which, its plain name, and why, in a sentence made from what was read. */
export const BrokenGateSchema = z.object({
  id: GateIdSchema,
  name: z.string().min(1).max(100),
  reason: z.string().min(1).max(MAX_GATE_REASON),
});
export type BrokenGate = z.infer<typeof BrokenGateSchema>;

/**
 * Whether a comment counts: it has at least one character that can be seen, by the one rule
 * every reason goes by (`hasVisibleCharacter`). There is no other test of a comment, and there
 * is not meant to be.
 */
export function commentCounts(comment: string | null | undefined): boolean {
  return hasVisibleCharacter(comment);
}

/**
 * What the gate log says when a spike or enabling work moves into Ready: the ready conditions
 * were not asked, and why. Not a gate comment: nobody was asked for words, and none is counted.
 */
export function readyNotAskedLine(kind: 'spike' | 'enabling'): string {
  const what = kind === 'spike' ? 'a spike' : 'enabling work';
  return `Ready conditions not asked on the move to Ready: this is ${what}, and ${what} is not held to them.`;
}

/**
 * What the gate log says when a spike or enabling work moves to Released: the health signals
 * were not asked, and why. Not a gate comment: nobody was asked for words, and none is counted.
 */
export function healthNotAskedLine(kind: 'spike' | 'enabling'): string {
  const what = kind === 'spike' ? 'a spike' : 'enabling work';
  return `Health signals not asked on the move to Released: this is ${what}, and ${what} is not held to them.`;
}

const STAGE_SAID: Record<Stage, string> = {
  backlog: 'Backlog',
  proposed: 'Proposed',
  'being-sliced': 'Selected',
  sliced: 'Sliced',
  committed: 'Committed',
  shaping: 'Shaping',
  specifying: 'Specifying',
  planning: 'Planning',
  ready: 'Ready',
  'in-build': 'In build',
  'in-review': 'In review',
  handover: 'Handover',
  'in-testing': 'In testing',
  proved: 'Proved',
  deployed: 'Deployed',
  released: 'Released',
  closed: 'Closed',
};
/** A stage as a column's heading says it. */
export const stageSaid = (stage: Stage): string => STAGE_SAID[stage];

/** What one entry of a gate log may hold of what happened: the log keeps one bounded line. */
const MAX_LINE = 300;
const MAX_LINE_REASON = 140;
const flat = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
const cut = (text: string, max: number): string =>
  text.length > max ? `${text.slice(0, Math.max(0, max - 1))}…` : text;

/**
 * What a gate comment leaves in the slice's gate log: one line for each gate, with the gate's id,
 * the move, the reason and the person's words. Who and when are the log's own. The words are cut
 * to what one line of the log holds; the comment on the ticket has all of them.
 */
export function gateCommentLine(input: {
  gate: BrokenGate;
  toStage: Stage;
  comment: string;
  /** Only part of the move was made (a slice of several tickets that stopped half way). */
  partly?: boolean;
}): string {
  const reason = cut(flat(input.gate.reason), MAX_LINE_REASON);
  const head = `Gate comment [${input.gate.id}] on the move to ${stageSaid(input.toStage)}${
    input.partly === true ? ' (only part of it was made)' : ''
  }: ${reason} Comment: `;
  return `${head}${cut(flat(input.comment), Math.max(1, MAX_LINE - head.length))}`;
}

/**
 * What a gate comment leaves in the gate log when the act was not a move but a step of the flag
 * recorded as on for users: the same line, saying the step. It is for no stage.
 */
export function flagGateCommentLine(input: { gate: BrokenGate; rung: string; comment: string }): string {
  const reason = cut(flat(input.gate.reason), MAX_LINE_REASON);
  const head = `Gate comment [${input.gate.id}] on the flag step to ${input.rung}: ${reason} Comment: `;
  return `${head}${cut(flat(input.comment), Math.max(1, MAX_LINE - head.length))}`;
}

/** How much of a release's name a gate comment's line carries. */
const MAX_LINE_RELEASE = 60;

/**
 * What a gate comment leaves in the gate log when the act was not a move but a release owner's
 * decision to release: a line for the gate that points to the decision, which holds the comment
 * whole. It is for no stage. The release's name is the tracker's: one line, no colon, and cut.
 */
export function releaseDecisionGateCommentLine(input: { gate: BrokenGate; release: string }): string {
  const release = cut(flat(input.release.replace(/:/g, ' ')), MAX_LINE_RELEASE);
  // The person's words are not here, cut or whole: the gate answer note on the same ticket
  // holds every one of them, and this line says so. What gives way to fit the line is the reason.
  const tail = ` Comment: see the gate answer for the release decision for ${release} on this ticket, which holds it in full.`;
  const head = `Gate comment [${input.gate.id}] on the release decision for ${release}: `;
  const room = Math.max(1, Math.min(MAX_LINE_REASON, MAX_LINE - head.length - tail.length));
  return `${head}${cut(flat(input.gate.reason), room)}${tail}`;
}

const GATE_LINE =
  /^Gate comment \[([a-z][a-z0-9-]{0,39})\] (on the move to ([A-Za-z ]{1,30}?)(?: \(only part of it was made\))?:|on the flag step to [a-z ]{1,30}:|on the release decision for [^:]{0,60}:|on the hand-off to an agent:|follow-up)/;
const STAGE_BY_NAME = new Map<string, Stage>([
  ...Object.entries(STAGE_SAID).map(([stage, name]): [string, Stage] => [name, stage as Stage]),
  // What the log said before the stage was renamed: lines already kept on tickets are never rewritten.
  ['Being shaped', 'being-sliced'],
  ['Being sliced', 'being-sliced'],
  // The stages of the model before Specifying, Planning and Proved. A line that says Ready is for the
  // move into Planning, so the gate it answers is still asked there. The two release stages are Proved:
  // the wait for a deployment is outside the team's clock.
  ['Ready', 'planning'],
  ['Ready for release', 'proved'],
  ['In release testing', 'proved'],
]);

/**
 * Which gate a line of the gate log is a comment for, and which stage the move it went with was
 * to (null when the line does not say one that is known). Null for a line that is not one.
 */
export function readGateComment(
  what: string,
): { gate: string; followUp: boolean; stage: Stage | null } | null {
  const found = GATE_LINE.exec(what);
  if (!found?.[1]) return null;
  return {
    gate: found[1],
    followUp: found[2] === 'follow-up',
    stage: STAGE_BY_NAME.get(found[3] ?? '') ?? null,
  };
}

/** Whether a gate comment's line was made when a step of the flag was recorded, not at a move: it is for no stage. */
export function isFlagStepComment(what: string): boolean {
  return (GATE_LINE.exec(what)?.[2] ?? '').startsWith('on the flag step to ');
}

/** Whether a gate comment's line was made with a release owner's decision to release, not at a move: it is for no stage. */
export function isReleaseDecisionComment(what: string): boolean {
  return (GATE_LINE.exec(what)?.[2] ?? '').startsWith('on the release decision for ');
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
/** The Monday, in UTC, of the week a moment is in. */
export function mondayOf(ms: number): number {
  const date = new Date(ms);
  const day = (date.getUTCDay() + 6) % 7;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - day);
}

export const GateWeekSchema = z.strictObject({
  /** The Monday the week starts on, in UTC. */
  week: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** How many gate comments were recorded in the week, by gate id. A gate with none is not named. */
  counts: z.record(GateIdSchema, z.number().int().min(1)),
});
export type GateWeek = z.infer<typeof GateWeekSchema>;

/**
 * Gate comments by week and by gate, from entries of gate logs. It takes who wrote each entry
 * and gives back nothing of them: the count is of the team's system, never of a person.
 */
export function gateCommentsByWeek(
  entries: ReadonlyArray<{ at: string; what: string }>,
  period: { since: Date; until: Date },
): GateWeek[] {
  const first = mondayOf(period.since.getTime());
  const weeks = new Map<number, Map<string, number>>();
  for (let start = first; start < period.until.getTime(); start += WEEK_MS) weeks.set(start, new Map());
  for (const entry of entries) {
    const gate = readGateComment(entry.what);
    const at = Date.parse(entry.at);
    if (!gate || gate.followUp || Number.isNaN(at)) continue;
    const held = weeks.get(mondayOf(at));
    if (held) held.set(gate.gate, (held.get(gate.gate) ?? 0) + 1);
  }
  return [...weeks].map(([start, counts]) => ({
    week: new Date(start).toISOString().slice(0, 10),
    counts: Object.fromEntries([...counts].sort(([a], [b]) => (a < b ? -1 : 1))),
  }));
}

/** A slice the walk points out: it sits past a gate, and no comment for that gate is recorded on it. */
export const SittingGateSchema = z.object({
  key: z.string().min(1).max(100),
  /** As the tracker gave it: untrusted, only ever shown as text. */
  title: z.string().max(500),
  /** A stage's identifier: where the slice sits. */
  stage: z.string().min(1).max(40),
  gate: BrokenGateSchema,
});
export type SittingGate = z.infer<typeof SittingGateSchema>;

/**
 * What the walk of the board says of gates: the slices sitting where a move through Rangefinder
 * would have asked for a comment, with none recorded. A move made in Jira itself is not seen at
 * the time; this is where it is pointed out afterwards. It advises, and moves and blocks nothing.
 */
export const BoardGatesSchema = z.object({
  sitting: z.array(SittingGateSchema).max(20),
  /**
   * Columns past a gate where which slice went past it is not known (the tracker keeps no
   * record of when a slice entered a stage): the column and why, naming no slice.
   */
  unknown: z
    .array(z.object({ stage: z.string().min(1).max(40), gate: BrokenGateSchema }))
    .max(10)
    .default([]),
  /** How many more there are than are listed. */
  more: z.number().int().min(0),
  /** How many slices were not looked at: more than are read for one walk. */
  notLookedAt: z.number().int().min(0),
  /**
   * How many items sitting in Ready are a spike or enabling work, and so were not asked the
   * ready conditions. Nothing where no gate asks the ready conditions here.
   */
  exempt: z.number().int().min(0).default(0),
});
export type BoardGates = z.infer<typeof BoardGatesSchema>;

/** Gate comments by week and gate for one team (or all): what the Reporting page shows. Never by person. */
export const GateCommentsResponseSchema = z.strictObject({
  team: z.string().max(200).nullable(),
  generatedAt: z.iso.datetime(),
  /** Every gate there is, so that a gate with no comment can be said to have none. */
  gates: z.array(z.strictObject({ id: GateIdSchema, name: z.string().min(1).max(100) })).max(20),
  /** Oldest first: each whole week read, and the week under way last. */
  weeks: z.array(GateWeekSchema).max(60),
  /** How many slices' gate logs the counts are made from. */
  slicesRead: z.number().int().min(0),
  /** What weakens the counts, in plain sentences: slices not read, logs that keep only so much. */
  notes: z.array(z.string().max(600)).max(10),
});
export type GateCommentsResponse = z.infer<typeof GateCommentsResponseSchema>;
