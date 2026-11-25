import { z } from 'zod';
import { MAX_PRIORITY_NAME } from './defect.js';
import {
  type FlagLevel,
  FlagLevelSchema,
  FlagStepSchema,
  RUNG_WORDS,
  type Rung,
  RungSchema,
} from './flags.js';
import {
  EnvironmentSchema,
  EvidenceRunSchema,
  ProofRowSchema,
  type Proved,
  ProvedSchema,
  SystemProofSchema,
} from './proof.js';
import { LinkUrlSchema } from './slice.js';
import { StageSchema } from './stage.js';

/**
 * A release, as the tracker names it (in Jira, a fix version), and what Rangefinder can say of it.
 * Deploy is a technical event; release is a business decision with a named owner. Nothing here
 * decides to release, and nothing here signs anything off.
 */

/** As the tracker gives it. In an address and a marker, so it holds nothing that could be either. */
export const VERSION_ID = /^[A-Za-z0-9._-]{1,40}$/;
export const MAX_VERSION_NAME = 255;
export const MAX_VERSION_DESCRIPTION = 2000;
/** The most tickets of one release that are read. More, and the page says the rest were not. */
export const MAX_RELEASE_TICKETS = 200;
/** The most versions listed. */
export const MAX_RELEASE_VERSIONS = 50;
/** The most slices of one release that are read in full, and the most a decision is written on. */
export const MAX_RELEASE_PACK_SLICES = 30;
export const MAX_RELEASE_TITLE = 300;
export const MAX_DECISION_REASON = 1000;
export const MAX_DOCUMENT_CHARS = 400_000;

export const ReleaseVersionSchema = z.strictObject({
  id: z.string().regex(VERSION_ID),
  /** The release's name: untrusted text. */
  name: z.string().min(1).max(MAX_VERSION_NAME),
  released: z.boolean(),
  /** The day the tracker says it was, or is to be, released. Null when it does not say. */
  releaseDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable(),
  /** Untrusted text. */
  description: z.string().max(MAX_VERSION_DESCRIPTION),
});
export type ReleaseVersion = z.infer<typeof ReleaseVersionSchema>;

/** A ticket carrying a release's name. */
export const ReleaseTicketSchema = z.strictObject({
  key: z.string().min(1).max(100),
  /** `other`: a ticket of a type Rangefinder reads as none of the three. */
  kind: z.enum(['slice', 'task', 'defect', 'other']),
  title: z.string().max(MAX_RELEASE_TITLE),
  /** Null in a status that is not mapped to a stage. */
  stage: StageSchema.nullable(),
  url: LinkUrlSchema.nullable(),
  /** For a task: its slice. Null otherwise, and when the tracker does not say. */
  parentKey: z.string().min(1).max(100).nullable(),
  /** Carries the dark label: merged, and inactive. */
  dark: z.boolean(),
  /** For a defect: the tracker's name for its priority, and whether that means fix first. */
  priority: z.string().min(1).max(MAX_PRIORITY_NAME).nullable(),
  urgent: z.boolean(),
});
export type ReleaseTicket = z.infer<typeof ReleaseTicketSchema>;

/** The three groups whoever assembles a release sees. Only `attention` needs any. */
export const RELEASE_GROUPS = ['proved', 'dark', 'attention'] as const;
export const ReleaseGroupSchema = z.enum(RELEASE_GROUPS);
export type ReleaseGroup = z.infer<typeof ReleaseGroupSchema>;

export const RELEASE_GROUP_WORDS: Record<ReleaseGroup, string> = {
  proved: 'Proved and ready',
  dark: 'Dark and safe to ship',
  attention: 'Merged but neither',
};

export interface PlaceInput {
  kind: 'slice' | 'task';
  level: FlagLevel;
  /** Carries the dark label. */
  dark: boolean;
  /** Where the flag of the slice (a task's: its slice's) stands. Null when nothing is known. */
  rung: Rung | null;
  /** The slice's proof (a task's: its slice's) where its flag level says it must be proved. Null when it could not be read. */
  proved: Proved | null;
  /** For a task: its slice. */
  sliceKey: string | null;
}

/**
 * Which of the three groups a ticket of a release is in, and why, in one plain sentence.
 *
 * - Dark and safe to ship: it carries the dark label, its flag is not recorded on for anyone, and,
 *   for an all-or-nothing flag, the system has a recorded pass with the flag off.
 * - Proved and ready: a slice that does not carry the dark label and is proved where its flag
 *   level says it must be.
 * - Merged but neither: everything else. What cannot be known is here too, saying so.
 */
export function placeInRelease(input: PlaceInput): { group: ReleaseGroup; reason: string } {
  const { kind, level, dark, rung, proved, sliceKey } = input;
  const where = proved?.environment;
  if (dark) {
    if (rung !== null && rung !== 'off') {
      return {
        group: 'attention',
        reason: `Carries the dark label, but ${kind === 'task' ? "its slice's flag" : 'its flag'} is recorded as ${RUNG_WORDS[rung]}.`,
      };
    }
    if (level === 'all-or-nothing' && proved?.flagOff !== 'passed') {
      return {
        group: 'attention',
        reason:
          proved === null
            ? 'Carries the dark label, but whether the system passes with the flag off could not be read.'
            : proved.flagOff === 'failed'
              ? `Carries the dark label, but the system failed with the flag off in ${where}.`
              : `Carries the dark label, but no pass of the system with the flag off is recorded in ${where}.`,
      };
    }
    return {
      group: 'dark',
      reason:
        level === 'all-or-nothing'
          ? `Carries the dark label, and the system passed with the flag off in ${where}.`
          : `Carries the dark label, and ${rung === 'off' ? 'its flag is recorded as off' : 'no step of its flag is recorded'}.`,
    };
  }
  if (kind === 'task') {
    return {
      group: 'attention',
      reason: `A task in this release without the dark label, whose slice${sliceKey ? ` ${sliceKey}` : ''} is not in it.`,
    };
  }
  if (proved === null) return { group: 'attention', reason: 'Its proof could not be read.' };
  if (proved.state === 'proved') {
    const { total } = proved.counts;
    return {
      group: 'proved',
      reason: `Proved in ${where}: ${total} of ${total} example${total === 1 ? '' : 's'} with the flag on${proved.flagOff === 'passed' ? ', and the system with it off' : ''}.`,
    };
  }
  return {
    group: 'attention',
    reason:
      `Not dark, and ${proved.state === 'n/a' ? 'whether it is proved cannot be known' : `not proved in ${where}`}. ${proved.reasons.slice(0, 3).join(' ')}`.trim(),
  };
}

/** One ticket of a release as its page shows it. */
export const ReleaseItemSchema = z.strictObject({
  key: z.string().min(1).max(100),
  kind: z.enum(['slice', 'task']),
  title: z.string().max(MAX_RELEASE_TITLE),
  url: LinkUrlSchema.nullable(),
  stage: StageSchema.nullable(),
  /** For a task: its slice. */
  sliceKey: z.string().min(1).max(100).nullable(),
  /** The feature it is under, by its title, or null. Release notes are grouped by it. */
  feature: z.string().max(MAX_RELEASE_TITLE).nullable(),
  dark: z.boolean(),
  /** The slice's tasks that carry the release's name and the dark label. */
  darkTasks: z.array(z.string().min(1).max(100)).max(100),
  group: ReleaseGroupSchema,
  reason: z.string().max(1200),
  proved: ProvedSchema.nullable(),
  /** Where the flag stands, in the ladder's words, or null when nothing is known. */
  rung: RungSchema.nullable(),
  /** Status against flag, when they disagree. */
  mismatch: z.string().max(300).nullable(),
});
export type ReleaseItem = z.infer<typeof ReleaseItemSchema>;

export const ReleaseDefectLineSchema = z.strictObject({
  key: z.string().min(1).max(100),
  title: z.string().max(MAX_RELEASE_TITLE),
  url: LinkUrlSchema.nullable(),
  stage: StageSchema.nullable(),
  priority: z.string().min(1).max(MAX_PRIORITY_NAME).nullable(),
  urgent: z.boolean(),
});
export type ReleaseDefectLine = z.infer<typeof ReleaseDefectLineSchema>;

/** The release owner's decision, as it is kept on each slice of the release. */
export const ReleaseDecisionSchema = z.strictObject({
  /** The release's name, as it was then. */
  release: z.string().min(1).max(MAX_VERSION_NAME),
  versionId: z.string().regex(VERSION_ID),
  decision: z.enum(['release', 'do-not-release']),
  reason: z.string().min(1).max(MAX_DECISION_REASON),
  /** Who decided: from their sign-in, never from what they sent. */
  by: z.string().min(1).max(80),
  email: z.email().max(254),
  at: z.iso.datetime(),
  /** The pack the person was shown. */
  packHash: z.string().regex(/^[0-9a-f]{64}$/),
  /** The tickets in the release at that moment. */
  tickets: z.array(z.string().min(1).max(100)).max(MAX_RELEASE_TICKETS),
});
export type ReleaseDecision = z.infer<typeof ReleaseDecisionSchema>;

/** The decisions kept on one slice: the newest for each release, for the last few releases. */
export const MAX_DECISIONS_KEPT = 5;
export const ReleaseDecisionsNoteSchema = z.strictObject({
  version: z.literal(1),
  sliceKey: z.string().min(1).max(100),
  decisions: z.array(ReleaseDecisionSchema).max(MAX_DECISIONS_KEPT),
});
export type ReleaseDecisionsNote = z.infer<typeof ReleaseDecisionsNoteSchema>;

export const ReleaseDocumentsSchema = z.strictObject({
  /** Markdown, each. Shown as text; nothing in them is drawn as markup. */
  changeLog: z.string().max(MAX_DOCUMENT_CHARS),
  releaseNotes: z.string().max(MAX_DOCUMENT_CHARS),
  testSummary: z.string().max(MAX_DOCUMENT_CHARS),
});
export type ReleaseDocuments = z.infer<typeof ReleaseDocumentsSchema>;

// --- the HTTP contract ---

export const ReleaseVersionsResponseSchema = z.object({
  versions: z.array(ReleaseVersionSchema).max(MAX_RELEASE_VERSIONS),
  /** What was left out or could not be read, as plain sentences. */
  notes: z.array(z.string().max(600)).max(20),
});
export type ReleaseVersionsResponse = z.infer<typeof ReleaseVersionsResponseSchema>;

export const ReleasePackResponseSchema = z.object({
  version: ReleaseVersionSchema,
  flagLevel: FlagLevelSchema,
  proveIn: EnvironmentSchema,
  darkLabel: z.string().max(255),
  items: z.array(ReleaseItemSchema).max(MAX_RELEASE_TICKETS),
  defects: z.object({
    /** Carrying the release's name, and done for the team. */
    fixed: z.array(ReleaseDefectLineSchema).max(MAX_RELEASE_TICKETS),
    /** Carrying the release's name, and still open. */
    open: z.array(ReleaseDefectLineSchema).max(MAX_RELEASE_TICKETS),
    /** Known, open, and not in this release. Urgent first. */
    deferred: z.array(ReleaseDefectLineSchema).max(100),
    deferredNotListed: z.number().int().min(0),
    /** False when the tracker reads no defects: the lists are then empty because nothing is known. */
    known: z.boolean(),
  }),
  /** Slices with an example whose wording changed after evidence was recorded for it. */
  changedAfterProof: z
    .array(
      z.strictObject({
        key: z.string().min(1).max(100),
        title: z.string().max(MAX_RELEASE_TITLE),
        examples: z.array(z.string().min(1).max(100)).max(200),
      }),
    )
    .max(MAX_RELEASE_PACK_SLICES),
  documents: ReleaseDocumentsSchema,
  /** Identifies exactly this pack: the three documents and the list of tickets. */
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  tickets: z.array(z.string().min(1).max(100)).max(MAX_RELEASE_TICKETS),
  /** The newest decision recorded for the release. `current`: it was made on this very pack. */
  decision: ReleaseDecisionSchema.extend({ current: z.boolean() }).nullable(),
  /** Whether the person asking may record a decision now, and, when not, why. */
  canDecide: z.boolean(),
  whyNot: z.string().max(600).nullable(),
  notes: z.array(z.string().max(600)).max(40),
});
export type ReleasePackResponse = z.infer<typeof ReleasePackResponseSchema>;

/** What the flag ladder of one slice shows. */
export const SliceFlagSchema = z.object({
  level: FlagLevelSchema,
  rungs: z.array(RungSchema).min(2).max(4),
  /** Where the state comes from: `recorded` is a person's record on the slice. */
  source: z.string().min(1).max(60),
  /** Oldest first. The last is where the flag stands; empty when nothing is known. */
  steps: z.array(FlagStepSchema).max(40),
  /** Whether a person records the steps here. False where a flag service is the source. */
  recordable: z.boolean(),
  mismatch: z.string().max(300).nullable(),
});
export type SliceFlag = z.infer<typeof SliceFlagSchema>;

export const SliceProofResponseSchema = z.object({
  /** Whether anything can be recorded: writing to the tracker is switched on. */
  canWrite: z.boolean(),
  environments: z.array(EnvironmentSchema).min(1).max(10),
  proveIn: EnvironmentSchema,
  grid: z.array(ProofRowSchema).max(200),
  /** The system as a whole, by environment and flag state. */
  system: z.array(SystemProofSchema).max(20),
  proved: ProvedSchema,
  /** The newest run reported, for its counts. Null when no run has reported. */
  lastRun: EvidenceRunSchema.nullable(),
  flag: SliceFlagSchema,
  dark: z.object({
    label: z.string().max(255),
    slice: z.boolean(),
    tasks: z.array(z.string().min(1).max(100)).max(200),
    /** False when the tracker could not say which tickets carry the label. */
    known: z.boolean(),
  }),
  notes: z.array(z.string().max(600)).max(20),
});
export type SliceProofResponse = z.infer<typeof SliceProofResponseSchema>;
