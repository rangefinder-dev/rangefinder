import { z } from 'zod';
import {
  MAX_SPEC_LINE,
  MAX_SPEC_PART,
  MAX_SPEC_TITLE,
  ReadyConditionSchema,
  SpecificationSchema,
  SpecOperationSchema,
} from './specification.js';
import { StageSchema } from './stage.js';

/** The HTTP contract of the Specify module, and the bounds on what may be sent to a model. */

/** How much may be handed to "Gather from sources" in one request. Each is refused past its bound, never cut. */
export const GATHER_BOUNDS = {
  pasted: 5,
  pastedChars: 60_000,
  files: 5,
  fileBytes: 150_000,
  links: 5,
  /** All the sources of one request together, as text. */
  totalChars: 300_000,
} as const;
/** The longest passage of a source that an offer may quote. */
export const MAX_PASSAGE_CHARS = 300;
/** The most a model may offer of each kind in one answer. More is left out and counted. */
export const MAX_OFFERS = {
  examples: 12,
  decisions: 12,
  undecided: 12,
  challenges: 8,
  /** States nobody drew: offered among the challenges. */
  states: 8,
  /** Where a decision record linked on the feature appears to be contradicted: offered among the challenges. */
  contradictions: 5,
} as const;

const line = (max: number) => z.string().max(max);

/** Where an offer says it came from: one of the sources given, by number, and the passage. */
const cited = {
  /** The source's number, from 1, in the order the sources are listed. */
  source: z.number().int().min(1).max(50),
  /** The words of the source the model says it drew on. */
  passage: line(MAX_PASSAGE_CHARS),
  /**
   * Whether those words are in that source as quoted. False is worth a second look: a model can
   * misquote, and an offer whose passage cannot be found may not be from the source at all.
   */
  verbatim: z.boolean(),
};

/** Which offer of its gathering this is: a letter for the kind and a number. Given by the server. */
const offerId = z.string().regex(/^[edgc][0-9]{1,2}$/);

export const OfferedExampleSchema = z.strictObject({
  id: offerId,
  title: line(MAX_SPEC_TITLE),
  given: line(MAX_SPEC_PART),
  when: line(MAX_SPEC_PART),
  then: line(MAX_SPEC_PART),
  ...cited,
});
export type OfferedExample = z.infer<typeof OfferedExampleSchema>;

/**
 * Something a source says was already decided: a candidate for the decision log, no more. Whether
 * its passage is in its source is not carried here: it decides which list the offer is in.
 */
export const OfferedDecisionSchema = z.strictObject({
  id: offerId,
  what: line(MAX_SPEC_LINE),
  why: line(MAX_SPEC_LINE),
  source: cited.source,
  passage: cited.passage,
});
export type OfferedDecision = z.infer<typeof OfferedDecisionSchema>;

/**
 * Something the sources leave undecided, and who would know. There is no field for an answer, and
 * none for whether the answer would change what gets built: that is the person's to say when they
 * accept it. An item that carries anything else is left out. What this does not do is read the
 * question's own words: a model can still phrase a guess as a question, and a person reads it.
 */
export const OfferedGapSchema = z.strictObject({
  id: offerId,
  question: line(MAX_SPEC_LINE),
  whoWouldKnow: line(200),
});
export type OfferedGap = z.infer<typeof OfferedGapSchema>;

/** A question a sceptical tester would ask of the draft as it stands. */
export const OfferedChallengeSchema = z.strictObject({
  id: offerId,
  question: line(MAX_SPEC_LINE),
  /** The example it is about, when it is about one. */
  about: z.string().max(100).nullable(),
  /**
   * What kind of question it is, when it is not the tester's own. `state`: a state or case the
   * examples imply that none covers ("the states nobody drew"). `decision-record`: a decision
   * record linked on the feature appears to be contradicted by an example or a decision here.
   */
  kind: z.enum(['state', 'decision-record']).optional(),
  /** For `decision-record`: the record, by its label, or its address when it has no label. Never its content. */
  record: z.string().min(1).max(500).optional(),
});
export type OfferedChallenge = z.infer<typeof OfferedChallengeSchema>;

/**
 * What a model drafted from the sources. Offers: nothing here is in the specification, and each
 * enters it only when a person accepts that one item.
 */
export const SpecifyGatherResponseSchema = z.object({
  /**
   * Names this gathering. An accepted item points back at it, and the server records what drafted
   * the item from what it knows of the gathering, never from what the page says.
   */
  gather: z.string().regex(/^[0-9a-f]{32}$/),
  /** What drafted it, for the page to name. */
  draftedBy: z.string().max(80),
  /** The sources as they were numbered, with where each came from. Labels are untrusted text. */
  sources: z
    .array(
      z.object({
        number: z.number().int().min(1),
        kind: z.enum(['pasted', 'file', 'page']),
        label: z.string().max(300),
        chars: z.number().int().min(0),
      }),
    )
    .max(20),
  examples: z.array(OfferedExampleSchema).max(MAX_OFFERS.examples),
  /** Decisions whose quoted passage was found in the source they name. */
  decisions: z.array(OfferedDecisionSchema).max(MAX_OFFERS.decisions),
  /**
   * Decisions whose passage was not found in the source they name. A model can dress its own
   * answer as something already decided: these are set apart, and a page shows them folded away.
   */
  decisionsNotFound: z.array(OfferedDecisionSchema).max(MAX_OFFERS.decisions).default([]),
  undecided: z.array(OfferedGapSchema).max(MAX_OFFERS.undecided),
  challenges: z
    .array(OfferedChallengeSchema)
    .max(MAX_OFFERS.challenges + MAX_OFFERS.states + MAX_OFFERS.contradictions),
  /** What the person should know: items left out because they were not in the form asked for, say. */
  notices: z.array(z.string().max(600)).max(10).default([]),
  /** How many more the person may ask for today. Null when it is not counted or not known. */
  leftToday: z.number().int().min(0).nullable().default(null),
});
export type SpecifyGatherResponse = z.infer<typeof SpecifyGatherResponseSchema>;

/**
 * An accessibility example a model offered for a slice with a linked design. It has no source:
 * it rests on the slice and the design's label, and a person checks it with assistive tools.
 */
export const OfferedAccessibilityExampleSchema = z.strictObject({
  id: z.string().regex(/^e[0-9]{1,2}$/),
  title: line(MAX_SPEC_TITLE),
  given: line(MAX_SPEC_PART),
  when: line(MAX_SPEC_PART),
  then: line(MAX_SPEC_PART),
});
export type OfferedAccessibilityExample = z.infer<typeof OfferedAccessibilityExampleSchema>;

export const SpecifyAccessibilityResponseSchema = z.object({
  /** Names this gathering: an accepted example points back at it, as with any gathering. */
  gather: z.string().regex(/^[0-9a-f]{32}$/),
  draftedBy: z.string().max(80),
  examples: z.array(OfferedAccessibilityExampleSchema).max(2),
  notices: z.array(z.string().max(600)).max(10).default([]),
  leftToday: z.number().int().min(0).nullable().default(null),
});
export type SpecifyAccessibilityResponse = z.infer<typeof SpecifyAccessibilityResponseSchema>;

/**
 * The check of a slice's words against the program's business terms: what the rules found, and,
 * where it was asked for and allowed, what a model said besides. A report: nothing is renamed or kept.
 */
export const SpecifyTermsResponseSchema = z.object({
  /** The terms on the list, for the copy prompt. Empty: no list is set, and nothing is checked. */
  terms: z
    .array(
      z.object({
        term: z.string().max(60),
        meaning: z.string().max(300),
        notThese: z.array(z.string().max(60)).max(10),
      }),
    )
    .max(100),
  /** What the rules found, each as a sentence with the line it is in. */
  findings: z
    .array(z.object({ kind: z.enum(['other-name', 'one-word-two-meanings']), words: z.string().max(800) }))
    .max(50),
  /** Whether a model may also be asked: only where an admin turned it on and an agent is set. */
  modelAllowed: z.boolean(),
  model: z
    .object({
      draftedBy: z.string().max(80),
      findings: z
        .array(
          z.object({
            kind: z.enum(['more-than-one-sense', 'more-than-one-name', 'not-on-the-list']),
            quote: z.string().max(400),
            note: z.string().max(400),
          }),
        )
        .max(30),
      notices: z.array(z.string().max(600)).max(10).default([]),
      leftToday: z.number().int().min(0).nullable().default(null),
    })
    .nullable()
    .default(null),
});
export type SpecifyTermsResponse = z.infer<typeof SpecifyTermsResponseSchema>;

/** Whether "Gather from sources" can be used here, and what it would do. */
export const SpecifyGatherAvailabilitySchema = z.object({
  available: z.boolean(),
  /** What the configured agent is called. Null when there is none. */
  agent: z.string().max(80).nullable(),
  /** When not available: why, in one sentence. */
  reason: z.string().max(600).nullable(),
  /** Whether links to pages can be read, and if so from where: the site and the allowed spaces. */
  documents: z.object({ site: z.string().max(300), spaces: z.array(z.string().max(300)).max(50) }).nullable(),
  leftToday: z.number().int().min(0).nullable().default(null),
});
export type SpecifyGatherAvailability = z.infer<typeof SpecifyGatherAvailabilitySchema>;

/** A slice's specification as its page needs it. */
export const SpecifyPageResponseSchema = z.object({
  /** False where writing to the tracker is off: everything can be drafted and checked, nothing kept. */
  canWrite: z.boolean(),
  /** Null when the slice has none: its examples are then the ones in the ticket's description. */
  specification: SpecificationSchema.nullable(),
  /**
   * Names exactly the specification that was read. A change is made against it, and refused when
   * the one kept has changed since. Null when there is none.
   */
  revision: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  /** How many examples the ticket's description holds: what starting a specification carries over. */
  descriptionExamples: z.number().int().min(0),
  /** The eight ready conditions, in order, against the specification and the shape as they are now. */
  conditions: z.array(ReadyConditionSchema).length(8),
  gather: SpecifyGatherAvailabilitySchema,
  /** What the last act, or the reading, had to say for itself. */
  notices: z.array(z.string().max(600)).max(10).default([]),
  /** Whether the slice's shape links a design: only then are accessibility examples offered. */
  accessibilityOffer: z.boolean().default(false),
  /** Things worth a second look that no ready condition asks for. Advice only. */
  advice: z.array(z.string().max(700)).max(10).default([]),
  /** How long each open question has waited, in whole days, as of `readAt`. */
  questionAges: z
    .array(z.strictObject({ id: z.string().max(20), days: z.number().int().min(0), overLimit: z.boolean() }))
    .max(40)
    .default([]),
  /** `specify.questionWaitDays`: the days after which a question is pointed out. Null is off. */
  questionWaitDays: z.number().int().min(1).nullable().default(null),
  /** When the ages were worked out. They are as fresh as this. */
  readAt: z.iso.datetime().nullable().default(null),
});
export type SpecifyPageResponse = z.infer<typeof SpecifyPageResponseSchema>;

/** One act on the specification kept on the ticket, against the revision the person was shown. */
export const SpecifyChangeRequestSchema = z.strictObject({
  revision: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable(),
  operation: SpecOperationSchema,
});
export type SpecifyChangeRequest = z.infer<typeof SpecifyChangeRequestSchema>;

/** One act on a specification the page holds itself, where nothing can be kept. Nothing is written. */
export const SpecifyTryRequestSchema = z.strictObject({
  specification: SpecificationSchema.nullable(),
  operation: SpecOperationSchema,
});
export type SpecifyTryRequest = z.infer<typeof SpecifyTryRequestSchema>;

/** The sources for one gathering. Sent to the model for this one request and kept nowhere. */
export const SpecifyGatherRequestSchema = z.strictObject({
  pasted: z
    .array(
      z.strictObject({
        label: z.string().max(120).default(''),
        text: z.string().min(1).max(GATHER_BOUNDS.pastedChars),
      }),
    )
    .max(GATHER_BOUNDS.pasted)
    .default([]),
  /** A file's name and its bytes in base64. What it is, is decided from the bytes, not the name. */
  files: z
    .array(
      z.strictObject({
        name: z.string().max(200),
        // Four characters carry three bytes.
        base64: z
          .string()
          .min(1)
          .max(Math.ceil(GATHER_BOUNDS.fileBytes / 3) * 4 + 4)
          .regex(/^[A-Za-z0-9+/]*={0,2}$/),
      }),
    )
    .max(GATHER_BOUNDS.files)
    .default([]),
  links: z.array(z.string().min(1).max(2000)).max(GATHER_BOUNDS.links).default([]),
  /**
   * The draft the page holds, where nothing can be kept: the model is asked about this one. Left
   * out, the specification kept on the ticket is used.
   */
  specification: SpecificationSchema.nullable().optional(),
});
export type SpecifyGatherRequest = z.infer<typeof SpecifyGatherRequestSchema>;

/** A slice in Ready or later that does not meet the ready conditions, for the walk of the board. */
export const NotReadySliceSchema = z.object({
  key: z.string().min(1),
  /** As the tracker gave it: untrusted text. */
  title: z.string(),
  stage: StageSchema,
  /** A few words to follow "but": the condition that matters most, and how many more are not met. */
  why: z.string().min(1).max(700),
});
export type NotReadySlice = z.infer<typeof NotReadySliceSchema>;

/** What the walk of the board says of specifications. Advice: nothing is blocked or moved by it. */
export const BoardSpecifySchema = z.object({
  notReady: z.array(NotReadySliceSchema).max(20),
  /** How many more are not ready than are listed. */
  notReadyMore: z.number().int().min(0),
  /** Slices in Ready or later with no specification at all: counted, not listed. */
  unspecified: z.number().int().min(0),
  /** How many slices in Ready or later were not looked at: more than are read in one go. */
  notLookedAt: z.number().int().min(0),
});
export type BoardSpecify = z.infer<typeof BoardSpecifySchema>;
