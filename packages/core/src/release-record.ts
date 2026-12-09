import { z } from 'zod';
import { RUNG_WORDS, RungSchema } from './flags.js';
import { GateIdSchema, MAX_BROKEN_GATES, MAX_GATE_COMMENT } from './gates.js';
import { isRealDay } from './learn.js';
import { MAX_DECISION_REASON as MAX_DECISION_WORDS } from './release.js';
import { ReleaseForecastShownSchema } from './release-forecast.js';
import { LinkUrlSchema } from './slice.js';
import { StageSchema } from './stage.js';

/**
 * The release as a thing of its own (the book's chapter 13). A DEPLOYMENT is a bundle of code: a
 * fix version in the tracker, recorded as made. A RELEASE is a named business decision that holds
 * one or more slices behind ONE release flag, with an owner, a needed-by point and an outcome.
 *
 * A release is its own issue in the tracker, of a type the config names; the slices it holds are
 * linked to it there. Its state stays in the tracker. Nothing here moves, creates or links a
 * ticket: a release is read, and what a person records about it (its flag, its decision) is kept
 * as notes on the release's own issue.
 */

/** What a deployment is, said once, wherever the word could be taken for something else. */
export const DEPLOYMENT_WORDS =
  'A deployment is a bundle of code in production: a fix version in the tracker. It says nothing about whether users can see it.';
/** What a release is. */
export const RELEASE_WORDS =
  'A release is a business decision to put one or more slices in front of users, behind one release flag, with an owner, a needed-by point and an outcome.';

/**
 * What the tracker's fix version stands for. `deployment` is the book's reading and the default.
 * `release` keeps the earlier reading for a site whose fix versions mean a release users see:
 * Rangefinder then reads and writes as it did before releases were issues of their own.
 */
export const DEPLOYMENT_MEANINGS = ['deployment', 'release'] as const;
export type DeploymentMeaning = (typeof DEPLOYMENT_MEANINGS)[number];

export const MAX_RELEASE_RECORDS = 100;
export const MAX_RELEASE_RECORD_SLICES = 100;
export const MAX_RELEASE_OUTCOME = 1000;
export const MAX_RELEASE_NAME = 255;

/** One release as the tracker holds it. Untrusted text is bounded; nothing in it is ever run or drawn as markup. */
export const ReleaseRecordSchema = z.strictObject({
  /** The release issue's key. */
  key: z.string().regex(/^[A-Za-z][A-Za-z0-9_]*-\d+$/),
  /** Its title: what users get, named as they would name it. */
  name: z.string().min(1).max(MAX_RELEASE_NAME),
  url: LinkUrlSchema.nullable(),
  /** What users get, in the issue's own words. Empty when it says none. */
  outcome: z.string().max(MAX_RELEASE_OUTCOME),
  /** Who owns the release decision, as the tracker names them. Null when it names none. */
  owner: z.string().min(1).max(200).nullable(),
  /** The latest useful day, as the tracker holds it. Null when none is held. */
  neededBy: z.string().refine(isRealDay, 'must be a real date').nullable(),
  /** The slices linked to it, by key. */
  sliceKeys: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]*-\d+$/)).max(MAX_RELEASE_RECORD_SLICES),
  /** The tracker's name for where the release stands. Its state is the tracker's: nothing here changes it. */
  status: z.string().max(100),
  /** The tracker says the release is finished. */
  done: z.boolean(),
});
export type ReleaseRecord = z.infer<typeof ReleaseRecordSchema>;

/** The releases as a page reads them: who holds what, and what is out of order, in plain sentences. */
export interface ReleasesRead {
  /** For each slice, the keys of the releases that hold it, in key order. */
  holding: Map<string, string[]>;
  /** Releases that hold no slices. */
  empty: string[];
  /** Slices that two or more releases hold. */
  inTwo: Array<{ sliceKey: string; releases: string[] }>;
  /** For each slice, the needed-by point it takes from its release; the earliest where it is in two. */
  neededBy: Map<string, { release: string; name: string; date: string }>;
  /** What a person should be told, as sentences made from what was read. */
  said: string[];
}

const byKey = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true });
const named = (record: Pick<ReleaseRecord, 'key' | 'name'>): string => `${record.name} (${record.key})`;
const listOf = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/**
 * Reads a list of releases. A release with no slices, and a slice in two releases, are each
 * handled and each said. Nothing is chosen for a person: a slice in two releases takes the
 * earlier needed-by (the one that binds first), and nothing here says which release flag
 * releases it.
 */
export function readReleases(records: readonly ReleaseRecord[]): ReleasesRead {
  const ordered = [...records].sort((a, b) => byKey(a.key, b.key));
  const byReleaseKey = new Map(ordered.map((record) => [record.key, record]));
  const holding = new Map<string, string[]>();
  const empty: string[] = [];
  const said: string[] = [];
  for (const record of ordered) {
    const slices = [...new Set(record.sliceKeys)];
    if (slices.length === 0) {
      empty.push(record.key);
      said.push(`The release ${named(record)} holds no slices, so there is nothing behind its flag yet.`);
    }
    for (const sliceKey of slices) holding.set(sliceKey, [...(holding.get(sliceKey) ?? []), record.key]);
  }
  const inTwo: ReleasesRead['inTwo'] = [];
  for (const [sliceKey, releases] of [...holding].sort(([a], [b]) => byKey(a, b))) {
    if (releases.length < 2) continue;
    inTwo.push({ sliceKey, releases });
    const names = releases.map((key) => named(byReleaseKey.get(key) as ReleaseRecord));
    said.push(
      `${sliceKey} is in ${releases.length === 2 ? 'two' : releases.length} releases, ${listOf(names)}. Which one it goes out with is for people to settle: its needed-by is taken from the earlier release and nothing says it is released from either flag alone.`,
    );
  }
  const neededBy: ReleasesRead['neededBy'] = new Map();
  for (const [sliceKey, releases] of holding) {
    let best: { release: string; name: string; date: string } | null = null;
    for (const key of releases) {
      const record = byReleaseKey.get(key);
      if (!record || record.neededBy === null) continue;
      if (best === null || record.neededBy < best.date) {
        best = { release: record.key, name: record.name, date: record.neededBy };
      }
    }
    if (best !== null) neededBy.set(sliceKey, best);
  }
  return { holding, empty, inTwo, neededBy, said };
}

// --- the HTTP contract ---

/** One slice a release holds, as its page shows it. */
export const ReleaseSliceLineSchema = z.strictObject({
  key: z.string().min(1).max(100),
  /** Untrusted text. Empty when the slice was not among those read. */
  title: z.string().max(500),
  url: LinkUrlSchema.nullable(),
  stage: StageSchema.nullable(),
  /** The team that owns it, as the tracker names it. */
  team: z.string().min(1).max(200).nullable(),
  /** False when the slice is linked to the release and is not among the slices read (out of scope, or finished long ago). */
  read: z.boolean(),
});
export type ReleaseSliceLine = z.infer<typeof ReleaseSliceLineSchema>;

/** One release as a page shows it: what the tracker holds, and its slices with where each stands. */
export const ReleaseRecordShownSchema = ReleaseRecordSchema.omit({ sliceKeys: true }).extend({
  slices: z.array(ReleaseSliceLineSchema).max(MAX_RELEASE_RECORD_SLICES),
  /** Of those slices, how many are proved or beyond (team done). */
  proved: z.number().int().min(0),
  /** The release's forecast against its needed-by point. Absent from a server from before it. */
  forecast: ReleaseForecastShownSchema.optional(),
});
export type ReleaseRecordShown = z.infer<typeof ReleaseRecordShownSchema>;

export const ReleaseRecordsResponseSchema = z.object({
  /** When the page was drawn, and what from. */
  drawn: z.object({ at: z.iso.datetime(), from: z.string().max(300) }),
  /** What a fix version means here: see `release.deploymentMeaning`. */
  deploymentMeaning: z.enum(DEPLOYMENT_MEANINGS),
  /** Whether the config says which issue type a release is. */
  typeSet: z.boolean(),
  releases: z.array(ReleaseRecordShownSchema).max(MAX_RELEASE_RECORDS),
  /** Out of order, in plain sentences: a release with no slices, a slice in two releases. */
  said: z.array(z.string().max(600)).max(MAX_RELEASE_RECORDS * 2),
  /** What could not be read, in plain sentences. */
  notes: z.array(z.string().max(600)).max(20),
});
export type ReleaseRecordsResponse = z.infer<typeof ReleaseRecordsResponseSchema>;

/** The words that say where releases are read from, beside every page of them. */
export const RELEASE_RECORDS_DRAWN_FROM =
  'the release issues in the tracker with the slices linked to them, and the slices as the tracker lists them';

// --- the decision on a release ---

/** The marker of the one note on a release's own issue that holds the owner's decisions on it. */
export const RELEASE_RECORD_DECISION_MARKER = 'release-record-decision';
export const MAX_RELEASE_RECORD_DECISIONS = 20;

/**
 * The owner's decision on a RELEASE: to release it, or not. It is bound to what the owner was
 * shown (`shownHash`: the release, its slices with where each stands, and where its flag stands),
 * so a later change is seen to be a change since. It is kept on the release's own issue; a
 * decision once made stays as it was, and a person's later one marks it replaced.
 */
export const ReleaseRecordDecisionSchema = z.strictObject({
  releaseKey: z.string().min(1).max(100),
  /** The release's name, as it was then. */
  release: z.string().min(1).max(255),
  decision: z.enum(['release', 'do-not-release']),
  reason: z.string().min(1).max(MAX_DECISION_WORDS),
  /** Who decided: from their sign-in, never from what they sent. */
  by: z.string().min(1).max(80),
  email: z.email().max(254),
  at: z.iso.datetime(),
  shownHash: z.string().regex(/^[0-9a-f]{64}$/),
  /** The slices the release held at that moment. */
  slices: z.array(z.string().min(1).max(100)).max(MAX_RELEASE_RECORD_SLICES),
  /** The owner's comment where the decision broke a gate: every word of it, and the gates it answers. */
  gateComment: z
    .strictObject({
      comment: z.string().min(1).max(2000),
      gates: z.array(z.string().min(1).max(60)).max(10),
      slices: z.array(z.string().min(1).max(100)).max(MAX_RELEASE_RECORD_SLICES),
    })
    .optional(),
  replaced: z.literal(true).optional(),
});
export type ReleaseRecordDecision = z.infer<typeof ReleaseRecordDecisionSchema>;

export const ReleaseRecordDecisionsNoteSchema = z.strictObject({
  version: z.literal(1),
  releaseKey: z.string().min(1).max(100),
  decisions: z.array(ReleaseRecordDecisionSchema).max(MAX_RELEASE_RECORD_DECISIONS * 2),
  /** How many older decisions have been let go to keep the note within its bounds. Left out when none. */
  dropped: z.number().int().min(1).max(1_000_000).optional(),
});

/** The note on a release's own issue that holds the whole comment of every gate answered on it. */
export const RELEASE_GATE_ANSWER_MARKER = 'release-gate-answer';
export const MAX_RELEASE_GATE_ANSWERS = 30;

/**
 * A gate comment given on a release (a step of its flag, or the decision to release), kept whole
 * in a note of its own kind, so that a decision let go of, or a gate-log line cut to fit, never
 * loses a word of it.
 */
export const ReleaseGateAnswerSchema = z.strictObject({
  act: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('flag-step'), rung: RungSchema, at: z.iso.datetime() }),
    z.strictObject({
      kind: z.literal('decision'),
      decision: z.enum(['release', 'do-not-release']),
      at: z.iso.datetime(),
    }),
  ]),
  gates: z.array(GateIdSchema).min(1).max(MAX_BROKEN_GATES),
  /** The slices it was about: those that broke the gate. */
  slices: z.array(z.string().min(1).max(100)).min(1).max(100),
  comment: z.string().min(1).max(MAX_GATE_COMMENT),
  by: z.string().min(1).max(80),
  email: z.email().max(254),
  at: z.iso.datetime(),
});
export type ReleaseGateAnswer = z.infer<typeof ReleaseGateAnswerSchema>;

export const ReleaseGateAnswersNoteSchema = z.strictObject({
  version: z.literal(1),
  releaseKey: z.string().min(1).max(100),
  /** Oldest first. */
  answers: z.array(ReleaseGateAnswerSchema).max(MAX_RELEASE_GATE_ANSWERS * 2),
  dropped: z.number().int().min(1).max(1_000_000).optional(),
});

/** A decision made on a fix version before releases were issues: shown as made on the deployment. */
export const DeploymentDecisionShownSchema = z.strictObject({
  deployment: z.string().min(1).max(255),
  decision: z.enum(['release', 'do-not-release']),
  reason: z.string().max(MAX_DECISION_WORDS),
  by: z.string().min(1).max(80),
  at: z.iso.datetime(),
});

/** The ref the release flag's removal task is known by: its own, apart from every slice flag's. */
export const RELEASE_FLAG_REMOVAL_REF = 'release-flag-removal';

/**
 * The removal task for a release's flag: a task of its own, apart from the removal of each
 * slice's flag. It names the release and its slices, and asks that it be closed only after the
 * review has been held.
 */
export function releaseFlagRemovalTask(input: {
  releaseKey: string;
  releaseName: string;
  rung: z.infer<typeof RungSchema>;
  sliceKeys: readonly string[];
}): { title: string; text: string } {
  const title = `Remove the release flag of ${input.releaseName}`;
  const text = [
    title,
    '',
    `Release: ${input.releaseKey} ${input.releaseName}`,
    `Slices: ${input.sliceKeys.slice(0, 30).join(', ')}`,
    `The release flag is recorded as ${RUNG_WORDS[input.rung]}.`,
    'Every slice of the release has a Learn decision, so the flag has done its work: remove it from the code and from the flag service.',
    "This is a task of its own: the flag of each slice is removed by that slice's own task.",
    'Close this task only after the review has been held, not when the code is merged.',
  ].join('\n');
  return { title, text };
}

export const ReleaseFlagRemovalSchema = z.strictObject({
  title: z.string().min(1).max(300),
  text: z.string().min(1).max(6000),
  canCreate: z.boolean(),
  whyNot: z.string().max(600).nullable(),
  /** The key of the task raised through Rangefinder, once one was. */
  task: z.string().max(100).nullable(),
});
export type ReleaseFlagRemoval = z.infer<typeof ReleaseFlagRemovalSchema>;

export const ReleaseDecisionPageSchema = z.strictObject({
  release: z.strictObject({ key: z.string().min(1).max(100), name: z.string().min(1).max(255) }),
  /** What the owner is shown, as a hash: sent back with the decision. */
  shownHash: z.string().regex(/^[0-9a-f]{64}$/),
  decisions: z
    .array(ReleaseRecordDecisionSchema.extend({ current: z.boolean() }))
    .max(MAX_RELEASE_RECORD_DECISIONS * 2),
  /** Decisions made on the fix versions that carried its slices, before the release was its own: of the deployment, not the release. */
  madeOnDeployment: z.array(DeploymentDecisionShownSchema).max(50),
  canDecide: z.boolean(),
  whyNot: z.string().max(600).nullable(),
  /** Prompted once the release flag is recorded and every slice has a Learn decision. Never automatic. */
  flagRemoval: ReleaseFlagRemovalSchema.nullable().default(null),
  /** How many older decisions are no longer kept on the release, to stay within the note's bounds. */
  decisionsLetGo: z.number().int().min(0).default(0),
  /** Gate comments given on this release, whole, newest first. */
  gateAnswers: z.array(ReleaseGateAnswerSchema).max(MAX_RELEASE_GATE_ANSWERS).default([]),
  /** How many older gate comments are no longer kept. */
  gateAnswersLetGo: z.number().int().min(0).default(0),
  notes: z.array(z.string().max(600)).max(10),
});
export type ReleaseDecisionPage = z.infer<typeof ReleaseDecisionPageSchema>;
