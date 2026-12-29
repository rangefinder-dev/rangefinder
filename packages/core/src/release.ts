import { z } from 'zod';
import { MAX_PRIORITY_NAME } from './defect.js';
import { ExploratoryRecordSchema } from './exploratory.js';
import { SliceFlagNameSchema } from './flag-name.js';
import { FlagServiceViewSchema } from './flag-service.js';
import {
  type FlagLevel,
  FlagLevelSchema,
  FlagStepSchema,
  RUNG_WORDS,
  type Rung,
  RungSchema,
} from './flags.js';
import { GateIdSchema, MAX_BROKEN_GATES, MAX_GATE_COMMENT } from './gates.js';
import {
  EnvironmentSchema,
  EvidenceRunSchema,
  ProofRowSchema,
  type Proved,
  ProvedSchema,
  SystemProofSchema,
} from './proof.js';
import { LinkUrlSchema, MAX_GROUPED_FROM } from './slice.js';
import { StageSchema } from './stage.js';
import { StoodAgainstSchema } from './systems.js';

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
  /**
   * The deployment the ticket names beside its fix version, where the tracker records one
   * (`tracker.deployment`): a field's value or a label. Left out where it records none.
   */
  deployment: z.string().min(1).max(255).optional(),
});
export type ReleaseTicket = z.infer<typeof ReleaseTicketSchema>;

/** The three groups whoever assembles a release sees. Only `attention` needs any. */
export const RELEASE_GROUPS = ['proved', 'dark', 'attention'] as const;
export const ReleaseGroupSchema = z.enum(RELEASE_GROUPS);
export type ReleaseGroup = z.infer<typeof ReleaseGroupSchema>;

export const RELEASE_GROUP_WORDS: Record<ReleaseGroup, string> = {
  proved: 'Proved and ready',
  dark: 'Dark and safe to ship',
  attention: 'Needs attention',
};

/** Whether the work of a ticket is merged, as far as source control can say, and how that is known. */
export const MergeStateSchema = z.strictObject({
  /** `open`: a pull request for it is still open. `unknown`: nothing says either way. */
  state: z.enum(['merged', 'open', 'unknown']),
  /** A few plain words: which pull request, or why it is not known. Empty when merged. */
  why: z.string().max(300),
});
export type MergeState = z.infer<typeof MergeStateSchema>;

export interface PlaceInput {
  kind: 'slice' | 'task';
  level: FlagLevel;
  /** Carries the dark label. */
  dark: boolean;
  /** Where the flag of the slice (a task's: its slice's) stands. Null when nothing is recorded. */
  rung: Rung | null;
  /** The slice's proof (a task's: its slice's) where its flag level says it must be proved. Null when it could not be read. */
  proved: Proved | null;
  /** For a task: its slice. */
  sliceKey: string | null;
  merged: MergeState;
}

/**
 * Which of the three groups a ticket of a release is in, and why, in plain sentences.
 *
 * - Needs attention, first of all, when a pull request for it is still open: it is not merged.
 * - Dark and safe to ship: it carries the dark label, and its flag is not on for customers. With
 *   an all-or-nothing flag that means not recorded as on, and a recorded pass of the system with
 *   the flag off. With a targeted or gradual flag it means a RECORDED state, off or on for testers:
 *   with nothing recorded, nobody knows who can see it.
 * - Proved and ready: a slice that does not carry the dark label and is proved where its flag
 *   level says it must be.
 * - Needs attention: everything else. What cannot be known is here too, saying so.
 *
 * Where source control cannot say whether the work is merged, the reason says that it is not
 * known, and the group is decided by the rest.
 */
export function placeInRelease(input: PlaceInput): { group: ReleaseGroup; reason: string } {
  const placed = placeByProof(input);
  const { merged } = input;
  if (merged.state === 'open') {
    return { group: 'attention', reason: `Not merged: ${merged.why}. ${placed.reason}`.slice(0, 1200) };
  }
  if (merged.state === 'unknown') {
    return {
      group: placed.group,
      reason: `${placed.reason} Whether it is merged is not known: ${merged.why}.`,
    };
  }
  return placed;
}

function placeByProof(input: PlaceInput): { group: ReleaseGroup; reason: string } {
  const { kind, level, dark, rung, proved, sliceKey } = input;
  const where = proved?.environment;
  const its = kind === 'task' ? "its slice's flag" : 'its flag';
  if (dark) {
    if (level === 'none') {
      return {
        group: 'attention',
        reason:
          'Carries the dark label, but slices here are released behind no flag (release.flagLevel is none), so nothing is known to keep it inactive.',
      };
    }
    if (rung === 'group' || rung === 'everyone') {
      return {
        group: 'attention',
        reason: `Carries the dark label, but ${its} is recorded as ${RUNG_WORDS[rung]}.`,
      };
    }
    if (level === 'all-or-nothing') {
      const off = proved?.flagOff;
      if (off !== 'passed' && off !== 'overridden') {
        return {
          group: 'attention',
          reason:
            proved === null
              ? 'Carries the dark label, but whether the system passes with the flag off could not be read.'
              : off === 'failed'
                ? `Carries the dark label, but the system failed with the flag off in ${where}.`
                : off === 'disagree'
                  ? `Carries the dark label, but a run and a person disagree about the system with the flag off in ${where}.`
                  : `Carries the dark label, but no pass of the system with the flag off is recorded in ${where}.`,
        };
      }
      return {
        group: 'dark',
        reason: `Carries the dark label, and the system passed with the flag off in ${where}${off === 'overridden' ? ' (a person overrode a failing run)' : ''}.`,
      };
    }
    if (rung === null) {
      return {
        group: 'attention',
        reason: `Carries the dark label, but the state of ${its} is not recorded, so who can see it is not known.`,
      };
    }
    return {
      group: 'dark',
      reason: `Carries the dark label, and ${its} is recorded as ${RUNG_WORDS[rung]}.`,
    };
  }
  if (kind === 'task') {
    return {
      group: 'attention',
      reason: `A task in this release without the dark label, whose slice${sliceKey ? ` ${sliceKey}` : ''} is not in it.`,
    };
  }
  if (proved === null) return { group: 'attention', reason: 'Not dark, and its proof could not be read.' };
  if (proved.state === 'proved') {
    const { total, overridden } = proved.counts;
    const flagWords = level === 'none' ? '' : ' with the flag on';
    return {
      group: 'proved',
      reason: `Evidence complete in ${where}: ${total} of ${total} example${total === 1 ? '' : 's'}${flagWords}${proved.flagOff === 'passed' || proved.flagOff === 'overridden' ? ', and the system with it off' : ''}${overridden > 0 ? ` (${overridden} by a person's override of a failing run)` : ''}.`,
    };
  }
  return {
    group: 'attention',
    reason:
      `Not dark, and ${proved.state === 'n/a' ? 'whether its evidence is complete cannot be known' : `evidence not complete in ${where}`}. ${proved.reasons.slice(0, 3).join(' ')}`.trim(),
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
  /** For a group: which, in the words of whoever recorded the step. */
  audience: z.string().max(100).nullable(),
  /** Status against flag, when they disagree. */
  mismatch: z.string().max(300).nullable(),
  merged: MergeStateSchema,
  /**
   * Only for a slice, where the config file holds an environment map: what the environment it
   * is to be proved in talks to, and its examples proved only against a stand-in. Advice: they
   * place nothing, and are no part of the documents or of the pack's hash.
   */
  /** Only for a slice whose flag is recorded as on for everyone while it is not yet in Released: the page offers the move. */
  offerReleased: z.literal(true).optional(),
  /** Only for a slice: its flag's one name, where one is known, and what to point out. No part of the documents or the hash. */
  flagName: SliceFlagNameSchema.optional(),
  /** Only for a slice, where a flag service is configured: what it says of the flag, beside the record. No part of the documents or the hash. */
  flagService: FlagServiceViewSchema.optional(),
  provedAgainst: StoodAgainstSchema.optional(),
  standInOnly: z.array(z.string().min(1).max(100)).max(200).optional(),
  /**
   * Only for a slice the tracker shows from several stories: each of them, whether it carries
   * the release, and whether it carries the dark label (null for a story that is not in the
   * release: its labels were not read). The item is the slice, under the key it is shown under.
   */
  stories: z
    .array(
      z.strictObject({
        key: z.string().min(1).max(100),
        title: z.string().max(MAX_RELEASE_TITLE),
        url: LinkUrlSchema.nullable(),
        inRelease: z.boolean(),
        dark: z.boolean().nullable(),
        /**
         * True for a story that carries the release and is no longer shown as part of the
         * slice (out of scope, or in a status that is left out): the slice's notes say it is one
         * of its stories, so it is counted here, with its slice, and nowhere else.
         */
        left: z.boolean().optional(),
      }),
    )
    .max(MAX_GROUPED_FROM)
    .optional(),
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
  /**
   * True once the same person has recorded a later decision for the release. A decision is never
   * changed and never removed to make way for another: it stays as it was made, with this mark.
   */
  replaced: z.literal(true).optional(),
});
export type ReleaseDecision = z.infer<typeof ReleaseDecisionSchema>;

/** A decision as a release's page shows it: on how many of the release's slices it is held. */
export const ReleaseDecisionShownSchema = ReleaseDecisionSchema.extend({
  /** It is of this very pack, and every slice of the release holds it. */
  current: z.boolean(),
  /** It was made on this very pack. */
  samePack: z.boolean(),
  /** How many of the release's slices hold it, of how many there are. */
  slices: z.number().int().min(0),
  of: z.number().int().min(0),
  /**
   * The owner's comment where the decision broke a gate: every word of it, the gates it answers
   * and the slices it was about. Read from the gate answer note beside the decision, never from
   * the decision note, which holds no such field. Left out when no gate was broken.
   */
  gateComment: z
    .object({
      comment: z.string().min(1).max(MAX_GATE_COMMENT),
      gates: z.array(GateIdSchema).max(MAX_BROKEN_GATES),
      slices: z.array(z.string().min(1).max(100)).max(MAX_RELEASE_PACK_SLICES),
    })
    .optional(),
});
export type ReleaseDecisionShown = z.infer<typeof ReleaseDecisionShownSchema>;

/** The decisions kept on one slice, those that stand and those since replaced, for the last few releases. */
export const MAX_DECISIONS_KEPT = 20;
/**
 * The most a note may hold and still be read. More than MAX_DECISIONS_KEPT only when they are
 * all on the pack in hand, which are never let go; what one note has room for ends it sooner.
 */
export const MAX_DECISIONS_READ = 200;
export const ReleaseDecisionsNoteSchema = z.strictObject({
  version: z.literal(1),
  sliceKey: z.string().min(1).max(100),
  decisions: z.array(ReleaseDecisionSchema).max(MAX_DECISIONS_READ),
  /** How many older decisions have been let go to stay within the note's bounds. Left out when none. */
  dropped: z.number().int().min(1).max(1_000_000).optional(),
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

/** What a release's documents are drawn from, said beside them. */
export const RELEASE_DRAWN_FROM =
  'the tickets that carry the release in the tracker, the evidence, flag and decision notes on its slices, and the merges source control shows';

/**
 * The documents of a deployment and of its releases, each with a hash of its OWN subject: the
 * change log and test summary are the deployment's (a fix version, from source control and the
 * build); release notes are a release's. Left out where a fix version still means a release.
 */
export const DocumentsBySubjectSchema = z.strictObject({
  deployment: z.strictObject({
    id: z.string().min(1).max(200),
    name: z.string().min(1).max(255),
    changeLogHash: z.string().regex(/^[0-9a-f]{64}$/),
    testSummaryHash: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  /** The releases that hold slices of this deployment, each with the release notes of its own slices in it. */
  releases: z
    .array(
      z.strictObject({
        key: z.string().min(1).max(100),
        name: z.string().min(1).max(255),
        /** Whether customers can see the release: its flag. Null where nothing is recorded of it. */
        out: z.boolean().nullable(),
        /** The slices of the release that are in this deployment. */
        slices: z.array(z.string().min(1).max(100)).max(MAX_RELEASE_PACK_SLICES),
        releaseNotes: z.string().max(MAX_DOCUMENT_CHARS),
        hash: z.string().regex(/^[0-9a-f]{64}$/),
      }),
    )
    .max(50),
  /** Slices of this deployment that no release holds: their notes stay in the combined release notes. */
  inNoRelease: z.array(z.string().min(1).max(100)).max(MAX_RELEASE_PACK_SLICES),
});
export type DocumentsBySubject = z.infer<typeof DocumentsBySubjectSchema>;

export const ReleasePackResponseSchema = z.object({
  /**
   * When the pack and its documents were drawn, what from, and for how many seconds a drawn
   * pack is held and served again. Beside the documents and no part of them or of the hash: a
   * date inside them would change the hash every time. Left out by a server from before it.
   */
  drawn: z
    .object({ at: z.iso.datetime(), from: z.string().max(300), heldSeconds: z.number().min(0) })
    .optional(),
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
  /** The same documents by their own subjects. Left out where a fix version still means a release, and by a server from before it. */
  bySubject: DocumentsBySubjectSchema.optional(),
  /** Identifies exactly this pack: the three documents and the list of tickets. */
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  tickets: z.array(z.string().min(1).max(100)).max(MAX_RELEASE_TICKETS),
  /**
   * Every decision the slices of the release hold for it, newest first. `slices` of `of` slices
   * hold it; `current` only when every slice holds it and it was made on this very pack.
   */
  decisions: z.array(ReleaseDecisionShownSchema).max(10),
  /** Whether the person asking may record a decision now, and, when not, why. */
  canDecide: z.boolean(),
  whyNot: z.string().max(600).nullable(),
  notes: z.array(z.string().max(600)).max(40),
  /**
   * Tickets of the slice type carrying the release that a decision is not written on, each with
   * why: no slice can be read for them, so there is no story to keep it on. Left out when none.
   * A decision's `of` counts the slices it can be written on, which are all the others.
   */
  leftOut: z
    .array(z.strictObject({ key: z.string().min(1).max(100), why: z.string().max(400) }))
    .max(100)
    .optional(),
});
export type ReleasePackResponse = z.infer<typeof ReleasePackResponseSchema>;

/** What the flag ladder of one slice shows. */
/** A gate answer as a slice's flag ladder shows it, with the step it belongs to. */
export const FlagGateAnswerSchema = z.object({
  rung: RungSchema,
  /** The step's own moment: with the rung, which step it is. */
  at: z.iso.datetime(),
  comment: z.string().min(1).max(MAX_GATE_COMMENT),
  gates: z.array(GateIdSchema).max(MAX_BROKEN_GATES),
  /**
   * When the comment was given, where that was with an earlier try at this step that was not
   * recorded: this later step took the answer up. Left out when it was given with this step.
   */
  givenAt: z.iso.datetime().optional(),
  /**
   * Set when the ticket holds this answer and no step it belongs to: "the step it answers was not
   * recorded: ...". `at` is then the moment the answer names, not a step's.
   */
  unrecorded: z.string().min(1).max(400).optional(),
});
export type FlagGateAnswer = z.infer<typeof FlagGateAnswerSchema>;

export const SliceFlagSchema = z.object({
  level: FlagLevelSchema,
  /** Empty where slices are released behind no flag at all. */
  rungs: z.array(RungSchema).max(4),
  /** Where the state comes from: `recorded` is a person's record on the slice. */
  source: z.string().min(1).max(60),
  /** Oldest first. The last is where the flag stands; empty when nothing is known. */
  steps: z.array(FlagStepSchema).max(40),
  /** Whether a person records the steps here. False where a flag service is the source. */
  recordable: z.boolean(),
  mismatch: z.string().max(300).nullable(),
  /**
   * Set where a release holds the slice: its stage is then held against the RELEASE's flag, not
   * this one, and `mismatch` and the offer to move it to Released are about that. `rung` is where
   * the release's flag stands, null where nothing is recorded for it.
   */
  heldBy: z
    .strictObject({
      release: z.string().min(1).max(100),
      name: z.string().min(1).max(255),
      rung: RungSchema.nullable(),
    })
    .optional(),
  /** How many of the oldest steps are no longer kept. */
  dropped: z.number().int().min(0),
  /**
   * The gate comments given with steps, each whole and with the step it belongs to: read from
   * the gate answer note beside the flag's record. Left out when there are none.
   */
  gateAnswers: z.array(FlagGateAnswerSchema).max(40).optional(),
  /**
   * The flag's one name: from the approved plan where it gives one, else as a person recorded
   * it, with what there is to point out (two different names). Left out by a server from before it.
   */
  name: SliceFlagNameSchema.optional(),
  /**
   * What a flag service says of this flag, read beside the record and never in place of it.
   * Left out where no flag service is configured (and by a server from before it).
   */
  service: FlagServiceViewSchema.optional(),
});
export type SliceFlag = z.infer<typeof SliceFlagSchema>;

/** One of the tester's two questions as somebody answered it: yes or no, with a line, who and when. */
export const MAX_TESTER_LINE = 300;
export const TesterAnswerSchema = z.object({
  answer: z.enum(['yes', 'no']),
  /** One line in the person's own words. May be empty. */
  line: z.string().max(MAX_TESTER_LINE),
  by: z.string().max(200),
  at: z.iso.datetime(),
});
export type TesterAnswer = z.infer<typeof TesterAnswerSchema>;

/**
 * The tester's two questions about a slice's proof. Null is "not said": nobody has answered.
 * They advise the people deciding on a release. Nothing is gated on them.
 */
export const TesterAnswersSchema = z.object({
  /** "Are the tests part of the automated build?" */
  automatedBuild: TesterAnswerSchema.nullable(),
  /** "Is anything left to test by hand?" */
  leftByHand: TesterAnswerSchema.nullable(),
});
export type TesterAnswers = z.infer<typeof TesterAnswersSchema>;

export const TESTER_QUESTIONS = {
  'automated-build': { field: 'automatedBuild', asks: 'Are the tests part of the automated build?' },
  'left-by-hand': { field: 'leftByHand', asks: 'Is anything left to test by hand?' },
} as const;
export type TesterQuestion = keyof typeof TESTER_QUESTIONS;

export const SliceProofResponseSchema = z.object({
  /** Whether anything can be recorded: writing to the tracker is switched on. */
  canWrite: z.boolean(),
  environments: z.array(EnvironmentSchema).min(1).max(10),
  proveIn: EnvironmentSchema,
  grid: z.array(ProofRowSchema).max(200),
  /** The system as a whole, by environment and flag state. */
  system: z.array(SystemProofSchema).max(20),
  proved: ProvedSchema,
  /** The runs reported, newest first, for their counts. */
  runs: z.array(EvidenceRunSchema).max(10),
  /**
   * True where the tracker shows this slice from several stories. What is recorded for it is
   * kept on the story it is shown under.
   */
  grouped: z.boolean(),
  flag: SliceFlagSchema,
  dark: z.object({
    label: z.string().max(255),
    slice: z.boolean(),
    tasks: z.array(z.string().min(1).max(100)).max(200),
    /** False when the tracker could not say which tickets carry the label. */
    known: z.boolean(),
  }),
  notes: z.array(z.string().max(600)).max(20),
  /**
   * The tester's two questions, as answered. Each is "not said" (null) until a person answers.
   * Left out by a server from before the questions: the page then reads both as not said.
   */
  tester: TesterAnswersSchema.optional(),
  /**
   * The tester's exploratory time, as a person recorded it. Left out until somebody does: "not
   * said". It advises the people deciding on a release. Nothing is gated on it.
   */
  exploratory: ExploratoryRecordSchema.optional(),
  /**
   * Only where the config file holds an environment map: for each environment here, whether it
   * talks to a stand-in or the real system by the map, or is not known (not on the map).
   */
  /**
   * Present, and true, only when the flag is recorded as on for everyone and the slice is not
   * yet in Released: the page then offers the move, as the person's own act. Never made for them.
   */
  offerReleased: z.literal(true).optional(),
  stoodAgainst: z.record(EnvironmentSchema, StoodAgainstSchema).optional(),
  /** With a map: the examples proved only against a stand-in. Advice; nothing is gated on it. */
  standInOnly: z.array(z.string().min(1).max(100)).max(200).optional(),
});
export type SliceProofResponse = z.infer<typeof SliceProofResponseSchema>;
