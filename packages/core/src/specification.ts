import { z } from 'zod';
import { isLinkUrl } from './slice.js';

/**
 * The specification of a slice (the book's chapter 8): what it must do, said as examples someone
 * could run; what it will not do; what nobody has decided yet; what was decided and why; and the
 * sessions in which three perspectives challenged the draft. It is kept in the tracker, on the
 * slice's own ticket, and nowhere else.
 *
 * Schemas and types only, so a browser can load this. The rules are in ./specification-rules.
 * Every object is strict and every text and list is bounded: it is read back from a comment that
 * people can edit, and it is sent to a model.
 */

/**
 * The newest version this Rangefinder reads. A specification is version 1 while no line of it
 * carries a why, exactly as it always was, and version 2 from the first why to the last: so a
 * Rangefinder from before whys says of such a note that a newer version kept it, and leaves it
 * alone, where it would otherwise find a field it does not know and call the note damaged.
 */
export const SPEC_VERSION = 3;
/** The version of a specification no line of which carries a why. */
export const SPEC_VERSION_PLAIN = 1;
/** The version of a specification that carries a why and no health signal. */
export const SPEC_VERSION_WHY = 2;
/**
 * The version of a specification that holds health signals: 3 from the first signal to the last,
 * for the reason whys made it 2. With none it is 1 or 2, exactly as before health signals.
 */
export const SPEC_VERSION_HEALTH = 3;

export const MAX_SPEC_EXAMPLES = 40;
export const MAX_SPEC_OUT_OF_SCOPE = 30;
export const MAX_SPEC_QUESTIONS = 40;
export const MAX_SPEC_DECISIONS = 60;
/** Sessions are a history: when there are more than this the oldest is dropped, and nothing else is. */
export const MAX_SPEC_SESSIONS = 12;
export const MAX_SPEC_TITLE = 120;
/** One part of an example: a Given, a When or a Then. */
export const MAX_SPEC_PART = 600;
export const MAX_SPEC_LINE = 600;
export const MAX_SPEC_NAME = 80;
/** A why: the rule, the risk, the cost or the number a line serves. One line. */
export const MAX_SPEC_WHY = 300;
/** Health signals: what healthy looks like once the slice is released. A few, so they are read. */
export const MAX_SPEC_HEALTH_SIGNALS = 5;
/** Where to look for a health signal: a name, or an https link. */
export const MAX_SPEC_WHERE = 300;
/** Who is told when a health signal is not met. */
export const MAX_SPEC_TELL = 200;

/** One paragraph of plain text: nothing that ends a line and no control or invisible characters. */
const line = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}]*$/u, 'must be plain text on one line');
const text = (max: number) => line(max).refine((value) => value.trim() !== '', 'must not be blank');
const name = text(MAX_SPEC_NAME);
/**
 * Why a line is there: what it serves, so that a person or an agent can tell when following the
 * letter would defeat the purpose. Left out when nobody has said: never kept blank.
 */
const whyOf = text(MAX_SPEC_WHY).optional();
/** A why as it is sent: blank means none. */
const whySent = line(MAX_SPEC_WHY);
const when = z.iso.datetime();
const id = (prefix: string) => z.string().regex(new RegExp(`^${prefix}[1-9][0-9]{0,5}$`));
/** An example's id: the slice's key and a number, as examples read from a description are named. */
const exampleId = z.string().regex(/^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]{1,100}$/u);
const hash = z.string().regex(/^[0-9a-f]{64}$/);

/** What drafted an item, and from which of the sources it was given. Never a person. */
export const DraftedFromSchema = z.strictObject({
  /** What drafted it, as the page named it: a provider and model, or a harness. */
  draftedBy: name,
  /** The source it was drafted from, by its label. Null when it came from the draft itself. */
  source: line(200).nullable(),
});
export type DraftedFrom = z.infer<typeof DraftedFromSchema>;

/**
 * Where an example came from. `description`: it was in the ticket's description when the
 * specification was started. `person`: someone wrote it here. `drafted`: a model drafted it and
 * the named person accepted that one item.
 */
export const SpecOriginSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('description') }),
  z.strictObject({ kind: z.literal('person'), by: name, at: when }),
  z.strictObject({
    kind: z.literal('drafted'),
    draftedBy: name,
    source: line(200).nullable(),
    acceptedBy: name,
    acceptedAt: when,
  }),
]);
export type SpecOrigin = z.infer<typeof SpecOriginSchema>;

export const SpecExampleSchema = z.strictObject({
  id: exampleId,
  /** A label for people. Not acceptance text: rewording it invalidates nothing. */
  title: line(MAX_SPEC_TITLE),
  /** Possibly blank or vague: that is for the ready conditions to say, not a reason to refuse. */
  given: line(MAX_SPEC_PART),
  when: line(MAX_SPEC_PART),
  then: line(MAX_SPEC_PART),
  origin: SpecOriginSchema,
  /** The reason for it, not a part of it: changing this leaves the wording hash as it was. */
  why: whyOf,
});
export type SpecExample = z.infer<typeof SpecExampleSchema>;

export const SpecOutOfScopeSchema = z.strictObject({
  id: id('O'),
  text: text(MAX_SPEC_LINE),
  /** The later slice it belongs to, when someone has said. */
  laterSlice: line(100).nullable(),
  by: name,
  at: when,
  why: whyOf,
});
export type SpecOutOfScope = z.infer<typeof SpecOutOfScopeSchema>;

/**
 * One health signal (the book's chapter 13): what healthy looks like once the slice is released,
 * where somebody would look to see it, and who is told when it is not so. Written by a person
 * before release. Rangefinder never looks: the place is shown, a link is never fetched.
 */
export const SpecHealthSignalSchema = z.strictObject({
  id: id('H'),
  healthy: text(MAX_SPEC_LINE),
  /** A name ("the claims dashboard") or a link that starts with https://. */
  where: text(MAX_SPEC_WHERE),
  /** Who is told when it is not healthy. Left out when nobody has said. */
  tell: text(MAX_SPEC_TELL).optional(),
  by: name,
  at: when,
});
export type SpecHealthSignal = z.infer<typeof SpecHealthSignalSchema>;

/**
 * Whether where-to-look reads as a link and not as a name: it begins with a scheme and a colon
 * with no space after ("http://...", "javascript:..."). "Grafana: the claims board" is a name.
 */
export function whereIsLink(where: string): boolean {
  return /^[a-z][a-z0-9+.-]*:\S/i.test(where.trim());
}
/** Whether where-to-look may be kept: a name, or a link the shared link rule allows (https only). */
export function whereIsAllowed(where: string): boolean {
  const value = where.trim();
  return !whereIsLink(value) || isLinkUrl(value);
}

export const SpecQuestionSchema = z.strictObject({
  id: id('Q'),
  question: text(MAX_SPEC_LINE),
  /** Who would know. Never an answer. */
  whoKnows: line(200),
  /** Whether its answer would change what gets built: only those hold a slice back. */
  changesBuild: z.boolean(),
  state: z.enum(['open', 'answered']),
  /** The decision that answered it. Null while it is open. */
  decisionId: id('D').nullable(),
  by: name,
  at: when,
  /** Set when a model raised it and the person named in `by` accepted it. */
  drafted: DraftedFromSchema.nullable(),
});
export type SpecQuestion = z.infer<typeof SpecQuestionSchema>;

/**
 * One line of the decision log: what was decided, when, why, and who put their name to it. A line
 * is never changed and never removed. A decision is changed by recording another that names it
 * in `replaces`: the earlier one stays as it was written, and is shown as replaced.
 */
export const SpecDecisionSchema = z.strictObject({
  id: id('D'),
  what: text(MAX_SPEC_LINE),
  why: line(MAX_SPEC_LINE),
  by: name,
  at: when,
  /** Set when a model found it in a source and the person named in `by` accepted it. */
  drafted: DraftedFromSchema.nullable(),
  /** The earlier decision this one stands in place of. Left out when it replaces none. */
  replaces: id('D').optional(),
});
export type SpecDecision = z.infer<typeof SpecDecisionSchema>;

/** How the line left in the log for a question removed unanswered begins. It is a record, not a decision. */
export const REMOVED_QUESTION_WORDS = 'Question removed without an answer:';
/**
 * Whether a decision should be pointed out as having no reason: its why is blank, and it is a
 * decision somebody made, not the line a removed question leaves behind.
 */
export function decisionLacksReason(decision: Pick<SpecDecision, 'what' | 'why'>): boolean {
  return decision.why.trim() === '' && !decision.what.startsWith(REMOVED_QUESTION_WORDS);
}

export const SpecViewsSchema = z.strictObject({
  business: name,
  technical: name,
  testing: name,
  /** Only when a screen is involved. */
  design: name.nullable(),
});
export type SpecViews = z.infer<typeof SpecViewsSchema>;

export const SpecSessionChangesSchema = z.strictObject({
  examplesAdded: z.number().int().min(0),
  examplesChanged: z.number().int().min(0),
  examplesRemoved: z.number().int().min(0),
  outOfScopeAdded: z.number().int().min(0),
  outOfScopeRemoved: z.number().int().min(0),
  /** Questions that were not there when the session began: raising one is a change to the draft. */
  questionsRaised: z.number().int().min(0),
  questionsAnswered: z.number().int().min(0),
  decisions: z.number().int().min(0),
});
export type SpecSessionChanges = z.infer<typeof SpecSessionChangesSchema>;

export const SpecSessionSchema = z.strictObject({
  startedAt: when,
  endedAt: when,
  startedBy: name,
  endedBy: name,
  views: SpecViewsSchema,
  /** Why one person held more than one view. Null when each view had its own person. */
  sameReason: line(300).nullable(),
  /** Worked out when the session ended, from what the specification held when it began. */
  changes: SpecSessionChangesSchema,
  /** The examples as they stood when it ended: the session speaks for those and no others. */
  examplesHash: hash,
});
export type SpecSession = z.infer<typeof SpecSessionSchema>;

export const SpecActiveSessionSchema = z.strictObject({
  startedAt: when,
  startedBy: name,
  views: SpecViewsSchema,
  sameReason: line(300).nullable(),
  /** What the specification held when the session began, as ids: enough to say what changed. */
  baseline: z.strictObject({
    examples: z
      .array(z.strictObject({ id: exampleId, hash: z.string().regex(/^[0-9a-f]{12}$/) }))
      .max(MAX_SPEC_EXAMPLES),
    outOfScope: z.array(id('O')).max(MAX_SPEC_OUT_OF_SCOPE),
    questions: z.array(id('Q')).max(MAX_SPEC_QUESTIONS),
    answered: z.array(id('Q')).max(MAX_SPEC_QUESTIONS),
    decisions: z.array(id('D')).max(MAX_SPEC_DECISIONS),
  }),
});
export type SpecActiveSession = z.infer<typeof SpecActiveSessionSchema>;

export const SpecificationSchema = z.strictObject({
  version: z.union([
    z.literal(SPEC_VERSION_PLAIN),
    z.literal(SPEC_VERSION_WHY),
    z.literal(SPEC_VERSION_HEALTH),
  ]),
  sliceKey: z.string().min(1).max(100),
  examples: z.array(SpecExampleSchema).max(MAX_SPEC_EXAMPLES),
  outOfScope: z.array(SpecOutOfScopeSchema).max(MAX_SPEC_OUT_OF_SCOPE),
  openQuestions: z.array(SpecQuestionSchema).max(MAX_SPEC_QUESTIONS),
  decisions: z.array(SpecDecisionSchema).max(MAX_SPEC_DECISIONS),
  sessions: z.array(SpecSessionSchema).max(MAX_SPEC_SESSIONS),
  activeSession: SpecActiveSessionSchema.nullable(),
  /**
   * The tester's own statement that test scenarios are drafted from the examples: who, when, and
   * for which examples. It speaks for those examples only, and lapses when they change.
   */
  scenariosDrafted: z.strictObject({ by: name, at: when, examplesHash: hash }).nullable(),
  /**
   * The health signals. Left out while there are none, never kept empty: a specification without
   * them is, character for character, what it was before they existed.
   */
  healthSignals: z.array(SpecHealthSignalSchema).min(1).max(MAX_SPEC_HEALTH_SIGNALS).optional(),
  /** The last number given out for each kind of id, so that a removed id is never given again. */
  counters: z.strictObject({
    example: z.number().int().min(0).max(999_999),
    outOfScope: z.number().int().min(0).max(999_999),
    question: z.number().int().min(0).max(999_999),
    decision: z.number().int().min(0).max(999_999),
    /**
     * The highest number given to a health signal, so that an id is never given twice. Left out
     * until the first signal is added: a specification that never held one is as it always was.
     */
    healthSignal: z.number().int().min(1).max(999_999).optional(),
  }),
});
export type Specification = z.infer<typeof SpecificationSchema>;

/**
 * Which offer of which gathering an accepted item came from. A reference and nothing more: what
 * drafted it, and from which source, is what the server recorded when it issued the gathering.
 * Nothing the caller says about the drafter is taken; a reference the server cannot find means
 * the item is recorded as the person's own.
 */
export const DraftedRefSchema = z.strictObject({
  gather: z.string().regex(/^[0-9a-f]{32}$/),
  offer: z.string().regex(/^[edgc][0-9]{1,2}$/),
});
export type DraftedRef = z.infer<typeof DraftedRefSchema>;

const exampleWords = {
  title: line(MAX_SPEC_TITLE).default(''),
  given: line(MAX_SPEC_PART),
  when: line(MAX_SPEC_PART),
  then: line(MAX_SPEC_PART),
};

/**
 * One thing one person does to a specification. Each takes exactly one item: there is no way to
 * add several at once, so nothing a model drafted can be let in wholesale. A new question has no
 * field for an answer: answering is a separate act, and it records a decision.
 */
export const SpecOperationSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('add-example'),
    ...exampleWords,
    why: whySent.optional(),
    /** Present when the person is accepting one item a model drafted. */
    drafted: DraftedRefSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('edit-example'),
    id: exampleId,
    ...exampleWords,
    /** Left out, the why the example has is kept: a page from before whys loses none. Blank removes it. */
    why: whySent.optional(),
  }),
  z.strictObject({ type: z.literal('remove-example'), id: exampleId }),
  z.strictObject({
    type: z.literal('add-out-of-scope'),
    text: text(MAX_SPEC_LINE),
    laterSlice: line(100).nullable().default(null),
    why: whySent.optional(),
  }),
  /** Writes, changes or (blank) takes away the why of one example or one out-of-scope line. */
  z.strictObject({
    type: z.literal('set-why'),
    on: z.enum(['example', 'out-of-scope']),
    id: z.string().min(1).max(100),
    why: whySent,
  }),
  z.strictObject({ type: z.literal('remove-out-of-scope'), id: id('O') }),
  z.strictObject({
    type: z.literal('add-question'),
    question: text(MAX_SPEC_LINE),
    whoKnows: line(200).default(''),
    changesBuild: z.boolean(),
    drafted: DraftedRefSchema.optional(),
  }),
  z.strictObject({
    type: z.literal('answer-question'),
    id: id('Q'),
    what: text(MAX_SPEC_LINE),
    why: line(MAX_SPEC_LINE).default(''),
  }),
  z.strictObject({ type: z.literal('remove-question'), id: id('Q') }),
  z.strictObject({
    type: z.literal('add-decision'),
    what: text(MAX_SPEC_LINE),
    why: line(MAX_SPEC_LINE).default(''),
    drafted: DraftedRefSchema.optional(),
    /**
     * The decision this one replaces: how an answer, or any decision, is changed. The earlier
     * line is kept as it was written, and a question it answered is answered by this one.
     */
    replaces: id('D').optional(),
  }),
  z.strictObject({
    type: z.literal('start-session'),
    business: name,
    technical: name,
    testing: name,
    design: name.nullable().default(null),
    sameReason: line(300).nullable().default(null),
  }),
  z.strictObject({ type: z.literal('end-session') }),
  /** Adds one health signal: what healthy looks like, where to look, and optionally who is told. */
  z.strictObject({
    type: z.literal('add-health-signal'),
    healthy: line(MAX_SPEC_LINE),
    where: line(MAX_SPEC_WHERE),
    tell: line(MAX_SPEC_TELL).default(''),
  }),
  z.strictObject({ type: z.literal('remove-health-signal'), id: id('H') }),
  z.strictObject({ type: z.literal('declare-scenarios') }),
]);
export type SpecOperation = z.infer<typeof SpecOperationSchema>;

export const READY_CONDITION_IDS = [
  'perspectives',
  'examples',
  'out-of-scope',
  'open-questions',
  'scenarios',
  'why',
  'design',
  'solution-design',
] as const;

/** One of the conditions for a slice to be ready to build (the book's five, that it says why, and the two that say it is shaped), answered with its reason. */
export const ReadyConditionSchema = z.object({
  id: z.enum(READY_CONDITION_IDS),
  met: z.boolean(),
  /** Why, in plain words. */
  reason: z.string().min(1).max(600),
  /** Something worth a second look that is not a failure. */
  note: z.string().min(1).max(600).optional(),
});
export type ReadyCondition = z.infer<typeof ReadyConditionSchema>;

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** What a session changed, in a few words. Empty when it changed nothing. */
export function changesWords(changes: SpecSessionChanges): string {
  const parts: string[] = [];
  if (changes.examplesAdded) parts.push(`${count(changes.examplesAdded, 'example', 'examples')} added`);
  if (changes.examplesChanged)
    parts.push(`${count(changes.examplesChanged, 'example', 'examples')} reworded`);
  if (changes.examplesRemoved) parts.push(`${count(changes.examplesRemoved, 'example', 'examples')} removed`);
  if (changes.outOfScopeAdded)
    parts.push(`${count(changes.outOfScopeAdded, 'out-of-scope line', 'out-of-scope lines')} added`);
  if (changes.outOfScopeRemoved)
    parts.push(`${count(changes.outOfScopeRemoved, 'out-of-scope line', 'out-of-scope lines')} removed`);
  if (changes.questionsRaised)
    parts.push(`${count(changes.questionsRaised, 'question', 'questions')} raised`);
  if (changes.questionsAnswered)
    parts.push(`${count(changes.questionsAnswered, 'question', 'questions')} answered`);
  if (changes.decisions) parts.push(`${count(changes.decisions, 'decision', 'decisions')} recorded`);
  return parts.join(', ');
}
