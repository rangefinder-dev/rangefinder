import { createHash } from 'node:crypto';
import type { Example } from './example.js';
import { exampleHash } from './example-hash.js';
import { brief } from './plan-check.js';
import { type ShapeForReady, shapeReadyConditions } from './shape.js';
import type { Slice } from './slice.js';
import {
  changesWords,
  type DraftedFrom,
  MAX_SPEC_DECISIONS,
  MAX_SPEC_EXAMPLES,
  MAX_SPEC_HEALTH_SIGNALS,
  MAX_SPEC_NAME,
  MAX_SPEC_OUT_OF_SCOPE,
  MAX_SPEC_PART,
  MAX_SPEC_QUESTIONS,
  MAX_SPEC_SESSIONS,
  REMOVED_QUESTION_WORDS,
  type ReadyCondition,
  SPEC_VERSION_HEALTH,
  SPEC_VERSION_PLAIN,
  SPEC_VERSION_WHY,
  type SpecActiveSession,
  type SpecDecision,
  type SpecExample,
  type SpecHealthSignal,
  type Specification,
  type SpecOperation,
  type SpecSessionChanges,
  type SpecViews,
  whereIsAllowed,
} from './specification.js';
import { visibleOrBlank } from './visible.js';

/*
 * The rules of a specification. Pure: the same specification, operation, person and time always
 * give the same answer. Nothing here reads a clock, a tracker or a model.
 */

/** Sorted keys at every level, so the same specification always serialises the same way. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, inner]) => [key, canonical(inner)]),
    );
  }
  return value;
}

/** The specification's examples as the rest of Rangefinder knows an example: id, words and wording hash. */
export function specExamples(spec: Pick<Specification, 'examples'>): Example[] {
  return spec.examples.map((e) => ({
    id: e.id,
    given: e.given,
    when: e.when,
    then: e.then,
    hash: exampleHash(e.given, e.when, e.then),
  }));
}

/**
 * Identifies the examples as they are worded now: each one's id and wording hash, whatever order
 * they are listed in. What is recorded against the examples as a set (a session, the tester's
 * statement) is keyed by this and lapses when one is added, removed or reworded.
 */
export function specExamplesHash(spec: Pick<Specification, 'examples'>): string {
  const parts = specExamples(spec)
    .map((e) => `${e.id}\u0001${e.hash}`)
    .sort();
  return createHash('sha256').update(parts.join('\u0002')).digest('hex');
}

/** Identifies any plain value by its content, whatever order its keys were written in. */
export function contentHash(value: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical(value)))
    .digest('hex');
}

/** Identifies exactly this specification. A change is made against the one a person was shown. */
export function specRevision(spec: Specification): string {
  return createHash('sha256')
    .update(JSON.stringify(canonical(spec)))
    .digest('hex');
}

/** Whether any example or out-of-scope line says why it is there. */
export function specHasWhy(spec: Pick<Specification, 'examples' | 'outOfScope'>): boolean {
  return spec.examples.some((e) => e.why !== undefined) || spec.outOfScope.some((o) => o.why !== undefined);
}

/** The health signals a specification holds: none when the field is left out. */
export function specHealthSignals(spec: Pick<Specification, 'healthSignals'>): readonly SpecHealthSignal[] {
  return spec.healthSignals ?? [];
}

const fullStop = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);
/** One health signal as a sentence or three, the same wherever it is read: the ticket, the pack, a page. */
export function healthSignalWords(signal: Pick<SpecHealthSignal, 'healthy' | 'where' | 'tell'>): string {
  return `${fullStop(signal.healthy)} Where to look: ${fullStop(signal.where)}${
    signal.tell ? ` Told when it is not: ${fullStop(signal.tell)}` : ''
  }`;
}

/**
 * The version a specification is kept as: it follows what the specification holds, and nothing
 * else. 3 while it holds a health signal or the mark of the highest id it gave one (a field an
 * older Rangefinder does not know), 2 while a line says why, otherwise 1.
 */
export function specVersionFor(
  spec: Pick<Specification, 'examples' | 'outOfScope' | 'healthSignals' | 'counters'>,
): Specification['version'] {
  if (specHealthSignals(spec).length > 0 || spec.counters.healthSignal !== undefined) {
    return SPEC_VERSION_HEALTH;
  }
  return specHasWhy(spec) ? SPEC_VERSION_WHY : SPEC_VERSION_PLAIN;
}

export type StartedSpecification =
  | { ok: true; spec: Specification }
  | {
      ok: false /** One plain sentence naming what cannot be carried over, and what to do. */;
      reason: string;
    };

const NOT_PLAIN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const EXAMPLE_ID = /^[^\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]{1,100}$/u;

/**
 * A specification for a slice that has none. The examples already in the ticket's description are
 * carried over exactly, with their ids and their words, so their wording hashes are what they
 * were and a plan or evidence recorded against them still stands. Nothing is cut and no character
 * is changed: when an example cannot be carried over as it is, starting is refused and the reason
 * names it.
 */
export function startSpecification(slice: Pick<Slice, 'key' | 'examples'>): StartedSpecification {
  if (slice.examples.length > MAX_SPEC_EXAMPLES) {
    return {
      ok: false,
      reason: `The ticket's description holds ${slice.examples.length} examples, and a specification holds at most ${MAX_SPEC_EXAMPLES}. Nothing was carried over: a slice with this many wants splitting, or remove some from the ticket first.`,
    };
  }
  const seen = new Set<string>();
  for (const example of slice.examples) {
    const name = brief(example.id, 60);
    const cannot = (what: string, todo: string): StartedSpecification => ({
      ok: false,
      reason: `Example ${name} in the ticket's description cannot be carried over as it is: ${what}. ${todo} in the ticket, then start the specification. Nothing was carried over.`,
    });
    if (!EXAMPLE_ID.test(example.id)) return cannot('its id cannot be used', 'Put it right');
    if (seen.has(example.id)) return cannot('another example has the same id', 'Put it right');
    seen.add(example.id);
    for (const [part, words] of [
      ['Given', example.given],
      ['When', example.when],
      ['Then', example.then],
    ] as const) {
      if (words.length > MAX_SPEC_PART) {
        return cannot(`its ${part} is longer than ${MAX_SPEC_PART} characters`, 'Shorten it');
      }
      if (NOT_PLAIN.test(words)) {
        return cannot(
          `its ${part} holds a line break or a character that is not plain text`,
          'Put it on one line',
        );
      }
    }
  }
  const examples: SpecExample[] = slice.examples.map((e) => ({
    id: e.id,
    title: '',
    given: e.given,
    when: e.when,
    then: e.then,
    origin: { kind: 'description' },
  }));
  // New ids follow the highest number already in use, so none collides with one carried over.
  const highest = Math.max(0, ...examples.map((e) => Number(/-E(\d{1,6})$/.exec(e.id)?.[1] ?? 0)));
  return {
    ok: true,
    spec: {
      version: SPEC_VERSION_PLAIN,
      sliceKey: slice.key,
      examples,
      outOfScope: [],
      openQuestions: [],
      decisions: [],
      sessions: [],
      activeSession: null,
      scenariosDrafted: null,
      counters: { example: highest, outOfScope: 0, question: 0, decision: 0 },
    },
  };
}

const VAGUE: readonly RegExp[] = [
  /\b(?:works?|behaves?|functions?|runs?|is handled|are handled|is processed|responds?)\s+(?:as expected|as intended|as designed|correctly|properly|fine|well|ok|okay|gracefully|appropriately)\b/i,
  /\bas expected\b/i,
  /^(?:it |this |that |everything )?(?:just |should |still )*(?:works?|is fine|is ok|is okay|succeeds|passes)[.!]?$/i,
  /^no (?:errors?|problems?|issues?)(?: occur| happen| are shown)?[.!]?$/i,
  /^(?:tbd|tbc|todo|to be (?:decided|confirmed|defined)|\?+|\.+|n\/?a)[.!]?$/i,
  /\b(?:handles?|processes|deals with|manages|copes with) (?:it|this|that|them|the (?:request|case|error|input|situation))[.!]?$/i,
  /\b(?:is|are|be|stays?|remains?) (?:happy|satisfied|successful|fine|ok|okay|good|valid|correct|right|stable|secure|fast)[.!]?$/i,
  /\bthe (?:right|correct|expected|appropriate|proper|desired) (?:thing|outcome|result|behaviou?r|response|output|action)\b/i,
  /\b(?:succeeds|is successful|completes successfully|goes through)[.!]?$/i,
  /\b(?:an?|the) (?:appropriate|suitable|relevant|proper|helpful|meaningful|sensible|friendly) \w+/i,
  /\bdoes what it (?:should|is supposed to|is meant to)\b/i,
  /\b(?:is|are|gets?) (?:validated|verified|checked|handled|processed|dealt with|taken care of|supported)[.!]?$/i,
];

/**
 * What stops an example from being one someone could run, as short phrases; none when nothing
 * does. A rule about shape only: a Given, a When, and a Then that says what would be seen. It
 * cannot tell a true example from a false one.
 */
export function exampleShapeProblems(example: Pick<Example, 'given' | 'when' | 'then'>): string[] {
  const problems: string[] = [];
  if (example.given.trim() === '') problems.push('it has no Given');
  if (example.when.trim() === '') problems.push('it has no When');
  const then = example.then.trim();
  if (then === '') problems.push('it has no Then');
  else if (VAGUE.some((pattern) => pattern.test(then))) {
    problems.push(
      'its Then does not say what would be seen ("works as expected" and the like cannot be run)',
    );
  }
  return problems;
}

/** What changed in a specification since a session began. */
function sessionChanges(baseline: SpecActiveSession['baseline'], spec: Specification): SpecSessionChanges {
  const before = new Map(baseline.examples.map((e) => [e.id, e.hash]));
  const now = specExamples(spec);
  const nowIds = new Set(now.map((e) => e.id));
  const had = (list: readonly string[]) => new Set(list);
  const scope = had(baseline.outOfScope);
  const scopeNow = had(spec.outOfScope.map((o) => o.id));
  const questions = had(baseline.questions);
  const answered = had(baseline.answered);
  const decisions = had(baseline.decisions);
  return {
    examplesAdded: now.filter((e) => !before.has(e.id)).length,
    examplesChanged: now.filter((e) => before.has(e.id) && before.get(e.id) !== e.hash).length,
    examplesRemoved: baseline.examples.filter((e) => !nowIds.has(e.id)).length,
    outOfScopeAdded: spec.outOfScope.filter((o) => !scope.has(o.id)).length,
    outOfScopeRemoved: baseline.outOfScope.filter((o) => !scopeNow.has(o)).length,
    questionsRaised: spec.openQuestions.filter((q) => !questions.has(q.id)).length,
    questionsAnswered: spec.openQuestions.filter((q) => q.state === 'answered' && !answered.has(q.id)).length,
    decisions: spec.decisions.filter((d) => !decisions.has(d.id)).length,
  };
}

const changedNothing = (changes: SpecSessionChanges): boolean =>
  Object.values(changes).every((count) => count === 0);

export type SpecOperationResult =
  | {
      ok: true;
      spec: Specification;
      /** One short sentence for the gate log. Null when the act had already been done: nothing changed. */
      did: string | null;
    }
  | { ok: false /** One plain sentence saying why not. */; reason: string };

export interface SpecActor {
  /** The signed-in person's name. Untrusted: it is cut to one short line here. */
  actor: string;
  now: Date;
}

/**
 * The decision that stands in place of the one named, or null while it stands itself. A decision
 * that has been replaced is still in the log, as it was written: it is shown as replaced.
 */
export function replacedBy(decisions: readonly SpecDecision[], id: string): SpecDecision | null {
  return decisions.find((decision) => decision.replaces === id) ?? null;
}

const said = (text: string, max = 80): string => `"${brief(text, max)}"`;
const no = (reason: string): SpecOperationResult => ({ ok: false, reason });

/** The people holding the views, by name as compared: letter case and outer spaces do not make two people. */
function sharedViews(views: SpecViews): boolean {
  const names = [views.business, views.technical, views.testing, ...(views.design ? [views.design] : [])].map(
    (n) => n.trim().toLowerCase(),
  );
  return new Set(names).size !== names.length;
}

/**
 * Applies one person's one act to a specification and says what it did. The specification given is
 * not changed. Refused, with the reason, when the act cannot be carried out as asked: nothing is
 * ever cut or dropped to make it fit.
 */
export function applySpecOperation(
  current: Specification,
  op: SpecOperation,
  { actor, now }: SpecActor,
  /**
   * What drafted the item and from which source, as the server recorded it for the gathering the
   * operation points at. Left out (the reference could not be found, or there is none), the item
   * is the person's own.
   */
  drafted?: DraftedFrom | null,
  /**
   * What is known from outside the specification. `healthSignalsEverAdded`: how many health
   * signals the slice's log says were ever added, for a note kept before the specification held
   * the highest id it gave: with it no id is given twice even there.
   */
  known: { healthSignalsEverAdded?: number } = {},
): SpecOperationResult {
  const spec = structuredClone(current);
  const by = brief(actor.replace(/[\p{Cf}\p{Zl}\p{Zp}]+/gu, ' '), MAX_SPEC_NAME) || 'a signed-in person';
  const at = now.toISOString();
  const done = (did: string): SpecOperationResult => {
    // The version follows what is held: 2 while any line carries a why, 1 otherwise, as before whys.
    // And 3 while it holds a health signal. With none the field is left out, as before signals.
    if (spec.healthSignals !== undefined && spec.healthSignals.length === 0) delete spec.healthSignals;
    spec.version = specVersionFor(spec);
    return { ok: true, spec, did: `Specification: ${did}` };
  };

  switch (op.type) {
    case 'add-example': {
      if (spec.examples.length >= MAX_SPEC_EXAMPLES) {
        return no(
          `A specification holds at most ${MAX_SPEC_EXAMPLES} examples. A slice with more wants splitting.`,
        );
      }
      spec.counters.example += 1;
      const id = `${spec.sliceKey}-E${spec.counters.example}`;
      spec.examples.push({
        id,
        title: op.title.trim(),
        given: op.given.trim(),
        when: op.when.trim(),
        then: op.then.trim(),
        origin: drafted
          ? { kind: 'drafted', ...drafted, acceptedBy: by, acceptedAt: at }
          : { kind: 'person', by, at },
        ...(visibleOrBlank(op.why) ? { why: visibleOrBlank(op.why) } : {}),
      });
      const label = op.title.trim() || op.when.trim();
      return done(
        `example ${brief(id, 60)} ${drafted ? `accepted from a draft by ${brief(drafted.draftedBy, 60)}` : 'added'} (${said(label)})`,
      );
    }
    case 'edit-example': {
      const example = spec.examples.find((e) => e.id === op.id);
      if (!example) return no('That example is no longer in the specification.');
      const reworded =
        exampleHash(example.given, example.when, example.then) !==
        exampleHash(op.given.trim(), op.when.trim(), op.then.trim());
      Object.assign(example, {
        title: op.title.trim(),
        given: op.given.trim(),
        when: op.when.trim(),
        then: op.then.trim(),
      });
      // The why is the example's reason, not its wording: it is touched only when the edit names it.
      let whyDid = '';
      if (op.why !== undefined) {
        const why = visibleOrBlank(op.why);
        if (why !== (example.why ?? '')) {
          whyDid =
            why === '' ? ', why removed' : example.why === undefined ? ', why written' : ', why changed';
        }
        if (why === '') delete example.why;
        else example.why = why;
      }
      return done(`example ${brief(op.id, 60)} ${reworded ? 'reworded' : 'retitled'}${whyDid}`);
    }
    case 'remove-example': {
      const index = spec.examples.findIndex((e) => e.id === op.id);
      if (index === -1) return no('That example is no longer in the specification.');
      spec.examples.splice(index, 1);
      return done(`example ${brief(op.id, 60)} removed`);
    }
    case 'add-out-of-scope': {
      if (spec.outOfScope.length >= MAX_SPEC_OUT_OF_SCOPE) {
        return no(`A specification holds at most ${MAX_SPEC_OUT_OF_SCOPE} out-of-scope lines.`);
      }
      spec.counters.outOfScope += 1;
      spec.outOfScope.push({
        id: `O${spec.counters.outOfScope}`,
        text: op.text.trim(),
        laterSlice: op.laterSlice?.trim() || null,
        by,
        at,
        ...(visibleOrBlank(op.why) ? { why: visibleOrBlank(op.why) } : {}),
      });
      return done(`out of scope: ${said(op.text)}`);
    }
    case 'remove-out-of-scope': {
      const index = spec.outOfScope.findIndex((o) => o.id === op.id);
      if (index === -1) return no('That out-of-scope line is no longer in the specification.');
      const [removed] = spec.outOfScope.splice(index, 1);
      return done(`out-of-scope line removed (${said(removed?.text ?? '')})`);
    }
    case 'set-why': {
      const target =
        op.on === 'example'
          ? spec.examples.find((e) => e.id === op.id)
          : spec.outOfScope.find((o) => o.id === op.id);
      if (!target) {
        return no(
          op.on === 'example'
            ? 'That example is no longer in the specification.'
            : 'That out-of-scope line is no longer in the specification.',
        );
      }
      const why = visibleOrBlank(op.why);
      const had = target.why;
      // The same why sent again (a retry after a lost reply) is the act already done.
      if (why === (had ?? '')) return { ok: true, spec: current, did: null };
      if (why === '') delete target.why;
      else target.why = why;
      const named =
        op.on === 'example'
          ? `example ${brief(op.id, 60)}`
          : `the out-of-scope line ${said('text' in target ? target.text : '')}`;
      return done(
        why === ''
          ? `why removed from ${named}`
          : `why ${had === undefined ? 'written' : 'changed'} for ${named}`,
      );
    }
    case 'add-health-signal': {
      const signals = [...specHealthSignals(spec)];
      if (signals.length >= MAX_SPEC_HEALTH_SIGNALS) {
        return no(
          `A specification holds at most ${MAX_SPEC_HEALTH_SIGNALS} health signals. Remove one to add another.`,
        );
      }
      const healthy = visibleOrBlank(op.healthy);
      if (healthy === '') return no('Say what healthy looks like. Nothing was kept.');
      const where = visibleOrBlank(op.where);
      if (where === '') return no('Say where to look: a name, or a link. Nothing was kept.');
      if (!whereIsAllowed(where)) {
        return no('Where to look is a name or a link that starts with https://. Nothing was kept.');
      }
      const tell = visibleOrBlank(op.tell);
      // Never an id this specification has given before: the next after the highest it gave. A
      // note kept before it held that mark has none: it is worked out from the ids held and from
      // how many the log says were ever added, whichever is higher.
      const given = Math.max(
        spec.counters.healthSignal ?? 0,
        signals.reduce((most, s) => Math.max(most, Number(s.id.slice(1))), 0),
        spec.counters.healthSignal === undefined
          ? Math.max(0, Math.floor(known.healthSignalsEverAdded ?? 0))
          : 0,
      );
      const next = given + 1;
      if (next > 999_999) return no('This specification has given out every health signal id it can.');
      signals.push({ id: `H${next}`, healthy, where, ...(tell ? { tell } : {}), by, at });
      spec.healthSignals = signals;
      spec.counters.healthSignal = next;
      return done(`health signal added (${said(healthy)})`);
    }
    case 'remove-health-signal': {
      const signals = [...specHealthSignals(spec)];
      const index = signals.findIndex((s) => s.id === op.id);
      if (index === -1) return no('That health signal is no longer in the specification.');
      const [removed] = signals.splice(index, 1);
      spec.healthSignals = signals;
      // The mark stays, and is set where an older note had none: the id removed is never given again.
      spec.counters.healthSignal = Math.max(
        spec.counters.healthSignal ?? 0,
        Number(op.id.slice(1)),
        ...signals.map((s) => Number(s.id.slice(1))),
      );
      return done(`health signal removed (${said(removed?.healthy ?? '')})`);
    }
    case 'add-question': {
      if (spec.openQuestions.length >= MAX_SPEC_QUESTIONS) {
        return no(`A specification holds at most ${MAX_SPEC_QUESTIONS} questions.`);
      }
      spec.counters.question += 1;
      spec.openQuestions.push({
        id: `Q${spec.counters.question}`,
        question: op.question.trim(),
        whoKnows: op.whoKnows.trim(),
        changesBuild: op.changesBuild,
        state: 'open',
        decisionId: null,
        by,
        at,
        drafted: drafted ?? null,
      });
      return done(
        `open question ${drafted ? `accepted from a draft by ${brief(drafted.draftedBy, 60)}` : 'added'} (${said(op.question)})`,
      );
    }
    case 'answer-question': {
      const question = spec.openQuestions.find((q) => q.id === op.id);
      if (!question) return no('That question is no longer in the specification.');
      if (question.state === 'answered') {
        // The same answer sent again (a retry after a lost reply) is the act already done: one decision, not two.
        const decision = spec.decisions.find((d) => d.id === question.decisionId);
        if (decision && decision.what === op.what.trim() && decision.why === visibleOrBlank(op.why)) {
          return { ok: true, spec: current, did: null };
        }
        return no('That question has already been answered.');
      }
      if (spec.decisions.length >= MAX_SPEC_DECISIONS) {
        return no(`The decision log holds at most ${MAX_SPEC_DECISIONS} decisions.`);
      }
      spec.counters.decision += 1;
      const decisionId = `D${spec.counters.decision}`;
      spec.decisions.push({
        id: decisionId,
        what: op.what.trim(),
        why: visibleOrBlank(op.why),
        by,
        at,
        drafted: null,
      });
      question.state = 'answered';
      question.decisionId = decisionId;
      return done(`question ${op.id} answered: ${said(op.what)}`);
    }
    case 'remove-question': {
      const index = spec.openQuestions.findIndex((q) => q.id === op.id);
      if (index === -1) return no('That question is no longer in the specification.');
      const [removed] = spec.openQuestions.splice(index, 1);
      // A question that would have changed the build does not vanish: that it went unanswered is on the record.
      if (removed && removed.state === 'open' && removed.changesBuild) {
        if (spec.decisions.length >= MAX_SPEC_DECISIONS) {
          return no(
            `The decision log holds at most ${MAX_SPEC_DECISIONS} decisions, and removing this question adds a line to it.`,
          );
        }
        spec.counters.decision += 1;
        spec.decisions.push({
          id: `D${spec.counters.decision}`,
          what: `${REMOVED_QUESTION_WORDS} "${brief(removed.question, 500)}"`,
          why: '',
          by,
          at,
          drafted: null,
        });
      }
      return done(`question removed (${said(removed?.question ?? '')})`);
    }
    case 'add-decision': {
      // In place of an earlier one: the log is only ever added to, so the earlier line stays as
      // it was written and this one names it.
      const earlier =
        op.replaces === undefined ? undefined : spec.decisions.find((d) => d.id === op.replaces);
      if (op.replaces !== undefined) {
        if (!earlier) return no('That decision is no longer in the log.');
        const standing = replacedBy(spec.decisions, earlier.id);
        if (standing) {
          // The same replacement sent again (a retry after a lost reply) is the act already done.
          if (standing.what === op.what.trim() && standing.why === visibleOrBlank(op.why)) {
            return { ok: true, spec: current, did: null };
          }
          return no('That decision has already been replaced. Replace the one that stands in its place.');
        }
      }
      if (spec.decisions.length >= MAX_SPEC_DECISIONS) {
        return no(`The decision log holds at most ${MAX_SPEC_DECISIONS} decisions.`);
      }
      spec.counters.decision += 1;
      const decisionId = `D${spec.counters.decision}`;
      spec.decisions.push({
        id: decisionId,
        what: op.what.trim(),
        why: visibleOrBlank(op.why),
        by,
        at,
        drafted: drafted ?? null,
        ...(earlier ? { replaces: earlier.id } : {}),
      });
      if (earlier) {
        // A question the earlier decision answered is answered by this one now.
        for (const question of spec.openQuestions) {
          if (question.decisionId === earlier.id) question.decisionId = decisionId;
        }
        return done(`decision of ${earlier.at.slice(0, 10)} replaced: ${said(op.what)}`);
      }
      return done(
        `decision ${drafted ? `accepted from a draft by ${brief(drafted.draftedBy, 60)}` : 'recorded'}: ${said(op.what)}`,
      );
    }
    case 'start-session': {
      if (spec.activeSession) return no('A three-perspectives session is already open. End it first.');
      const views: SpecViews = {
        business: op.business.trim(),
        technical: op.technical.trim(),
        testing: op.testing.trim(),
        design: op.design?.trim() || null,
      };
      const sameReason = op.sameReason?.trim() || null;
      if (sharedViews(views) && sameReason === null) {
        return no('One person holds more than one view. Say why, or name someone else for each view.');
      }
      spec.activeSession = {
        startedAt: at,
        startedBy: by,
        views,
        // A reason is only kept where there is something to explain.
        sameReason: sharedViews(views) ? sameReason : null,
        baseline: {
          examples: specExamples(spec).map((e) => ({ id: e.id, hash: e.hash })),
          outOfScope: spec.outOfScope.map((o) => o.id),
          questions: spec.openQuestions.map((q) => q.id),
          answered: spec.openQuestions.filter((q) => q.state === 'answered').map((q) => q.id),
          decisions: spec.decisions.map((d) => d.id),
        },
      };
      return done('three-perspectives session started');
    }
    case 'end-session': {
      const open = spec.activeSession;
      if (!open) return no('No three-perspectives session is open.');
      const changes = sessionChanges(open.baseline, spec);
      spec.sessions.push({
        startedAt: open.startedAt,
        endedAt: at,
        startedBy: open.startedBy,
        endedBy: by,
        views: open.views,
        sameReason: open.sameReason,
        changes,
        examplesHash: specExamplesHash(spec),
      });
      // A history, not a rule: the oldest goes when there is no more room, and only the oldest.
      while (spec.sessions.length > MAX_SPEC_SESSIONS) spec.sessions.shift();
      spec.activeSession = null;
      return done(
        `three-perspectives session ended (${changedNothing(changes) ? 'no changes to the draft' : changesWords(changes)})`,
      );
    }
    case 'declare-scenarios': {
      if (spec.examples.length === 0) return no('There are no examples to draft test scenarios from.');
      spec.scenariosDrafted = { by, at, examplesHash: specExamplesHash(spec) };
      return done('test scenarios stated as drafted from the examples');
    }
  }
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
/** A name as compared: letter case and outer spaces do not make two people. */
const same = (name: string): string => name.trim().toLowerCase();

function viewsWords(views: SpecViews): string {
  const names = [views.business, views.technical, views.testing, ...(views.design ? [views.design] : [])].map(
    (n) => brief(n, MAX_SPEC_NAME),
  );
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/**
 * The conditions for a slice to be ready to build: ready means shaped and specified. The book's
 * five, a sixth (that the specification says why), and the two that say the slice is shaped (it
 * has a design, and it has a solution design), each answered met or not met with
 * the reason in plain words, always in the same order. With no specification none is met. It
 * advises: nothing is blocked or moved by it.
 */
export function readyConditions(
  spec: Specification | null,
  /** The slice's shape note, null when it has none, `unreadable` when one is there that does not read. */
  shape: ShapeForReady | null | 'unreadable',
): ReadyCondition[] {
  // 7 and 8. The slice is shaped: it has a design and a solution design, or says why it needs none.
  const shaped = shapeReadyConditions(shape);
  if (spec === null) {
    return [
      { id: 'perspectives', met: false, reason: 'No three-perspectives session has been held.' },
      { id: 'examples', met: false, reason: 'There is no specification yet.' },
      { id: 'out-of-scope', met: false, reason: 'Nothing is written down as out of scope.' },
      {
        id: 'open-questions',
        met: false,
        reason: 'Nobody has yet listed what is not decided, so it cannot be said that nothing is open.',
      },
      { id: 'scenarios', met: false, reason: 'The tester has not said that test scenarios are drafted.' },
      { id: 'why', met: false, reason: 'There is no specification yet, so nothing says why.' },
      ...shaped,
    ];
  }
  const day = (at: string) => at.slice(0, 10);
  const examplesHash = specExamplesHash(spec);

  // 1. The three perspectives have been through it together.
  const last = spec.sessions.at(-1);
  let perspectives: ReadyCondition;
  if (spec.activeSession) {
    perspectives = {
      id: 'perspectives',
      met: false,
      reason: `The three-perspectives session started on ${day(spec.activeSession.startedAt)} is still open.`,
    };
  } else if (!last) {
    perspectives = { id: 'perspectives', met: false, reason: 'No three-perspectives session has been held.' };
  } else if (last.examplesHash !== examplesHash) {
    perspectives = {
      id: 'perspectives',
      met: false,
      reason: `The examples have changed since the session on ${day(last.endedAt)}, so the three perspectives have not been through them as they are now.`,
    };
  } else {
    const names = [last.views.business, last.views.technical, last.views.testing, last.views.design]
      .filter((n): n is string => n !== null)
      .map((n) => n.trim());
    const one = new Set(names.map(same)).size === 1 ? (names[0] ?? '') : null;
    const recorders = [...new Map([last.startedBy, last.endedBy].map((n) => [same(n), n])).values()];
    const recorded = recorders.map((n) => brief(n, MAX_SPEC_NAME)).join(' and ');
    perspectives = {
      id: 'perspectives',
      met: true,
      // The views are names someone typed. Who entered them is what is known, so that is said too.
      reason:
        one !== null
          ? `${brief(one, MAX_SPEC_NAME)} is named for every view, ${recorders.every((n) => same(n) === same(one)) ? 'and recorded the session' : `as recorded by ${recorded}`}: one person went through it on ${day(last.endedAt)}, not three perspectives together.`
          : `${viewsWords(last.views)} went through it on ${day(last.endedAt)}, as recorded by ${recorded}.`,
      ...(changedNothing(last.changes)
        ? {
            note: 'The session ended with no changes to the draft. Be suspicious: a draft nobody changed may not have been challenged.',
          }
        : {}),
    };
  }

  // 2. Every acceptance criterion is an example someone could run.
  let examples: ReadyCondition;
  const unrunnable = spec.examples
    .map((e) => ({ id: e.id, problems: exampleShapeProblems(e) }))
    .filter((e) => e.problems.length > 0);
  const first = unrunnable[0];
  if (spec.examples.length === 0) {
    examples = { id: 'examples', met: false, reason: 'There are no examples yet.' };
  } else if (first) {
    const more = unrunnable.length - 1;
    examples = {
      id: 'examples',
      met: false,
      reason: `${brief(first.id, 60)} could not be run as written: ${first.problems.join('; ')}.${more > 0 ? ` So could ${count(more, 'other', 'others')} not.` : ''}`,
    };
  } else {
    examples = {
      id: 'examples',
      met: true,
      reason:
        spec.examples.length === 1
          ? '1 example has a Given, a When and a Then, and no vague wording was found. Whether it is the right example, and whether its Then can really be seen, is for people to say.'
          : `${spec.examples.length} examples each have a Given, a When and a Then, and no vague wording was found. Whether they are the right examples, and whether each Then can really be seen, is for people to say.`,
    };
  }

  // 3. What is out of scope is written down.
  const outOfScope: ReadyCondition =
    spec.outOfScope.length === 0
      ? {
          id: 'out-of-scope',
          met: false,
          reason: 'Nothing is written down as out of scope. If nothing is, write that down.',
        }
      : {
          id: 'out-of-scope',
          met: true,
          reason: `${count(spec.outOfScope.length, 'line says', 'lines say')} what this slice will not do.`,
        };

  // 4. No open question remains that would change what gets built.
  const open = spec.openQuestions.filter((q) => q.state === 'open');
  const blocking = open.filter((q) => q.changesBuild).length;
  const openQuestions: ReadyCondition =
    blocking > 0
      ? {
          id: 'open-questions',
          met: false,
          reason: `${count(blocking, 'open question', 'open questions')} would change what gets built.`,
        }
      : {
          id: 'open-questions',
          met: true,
          reason:
            open.length > 0
              ? `${count(open.length, 'question is', 'questions are')} open, and none would change what gets built.`
              : 'No question is open.',
        };

  // 5. The tester has test scenarios drafted from the examples.
  const stated = spec.scenariosDrafted;
  let scenarios: ReadyCondition;
  if (!stated) {
    scenarios = {
      id: 'scenarios',
      met: false,
      reason: 'The tester has not said that test scenarios are drafted from the examples.',
    };
  } else if (stated.examplesHash !== examplesHash) {
    scenarios = {
      id: 'scenarios',
      met: false,
      reason: `The examples have changed since ${brief(stated.by, MAX_SPEC_NAME)} said on ${day(stated.at)} that test scenarios were drafted from them.`,
    };
  } else {
    scenarios = {
      id: 'scenarios',
      met: true,
      reason: `${brief(stated.by, MAX_SPEC_NAME)} said on ${day(stated.at)} that test scenarios are drafted from these examples.${
        last && same(last.views.testing) !== same(stated.by)
          ? ` ${brief(stated.by, MAX_SPEC_NAME)} is not the person named as the testing view (${brief(last.views.testing, MAX_SPEC_NAME)}) in the last session.`
          : ''
      }`,
    };
  }

  // 6. The specification says why. One line with a reason meets it: a specification with no
  // reasons at all is pointed out, and a reason for every line is never asked for.
  const lines = spec.examples.length + spec.outOfScope.length;
  const withWhy =
    spec.examples.filter((e) => e.why !== undefined).length +
    spec.outOfScope.filter((o) => o.why !== undefined).length;
  const why: ReadyCondition =
    withWhy === 0
      ? {
          id: 'why',
          met: false,
          reason:
            'No example and no out-of-scope line says why it is there. Write down the rule, the risk, the cost or the number that at least one of them serves.',
        }
      : {
          id: 'why',
          met: true,
          reason: `${withWhy} of ${count(lines, 'line', 'lines')} ${withWhy === 1 ? 'says why it is' : 'say why they are'} there.`,
        };

  return [perspectives, examples, outOfScope, openQuestions, scenarios, why, ...shaped];
}

/**
 * Why a slice does not meet the ready conditions, as a few words to follow "in Ready, but": the
 * first condition not met in the order that matters most on a board, and how many more. Null when
 * all are met.
 */
export function notReadyWords(conditions: readonly ReadyCondition[]): string | null {
  const unmet = conditions.filter((c) => !c.met);
  if (unmet.length === 0) return null;
  // What would change the build comes first: that is the one that costs most to find out late.
  const order = [
    'open-questions',
    'examples',
    'perspectives',
    'out-of-scope',
    'scenarios',
    'design',
    'solution-design',
    'why',
  ];
  unmet.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const lead = (unmet[0]?.reason ?? '').replace(/\.$/, '');
  const more = unmet.length - 1;
  return `${lead}${more > 0 ? `, and ${count(more, 'other ready condition is', 'other ready conditions are')} not met` : ''}`;
}
