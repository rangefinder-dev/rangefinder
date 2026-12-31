import { randomBytes } from 'node:crypto';
import { DEFAULT_SPECIFY_LIMITS, type Deps, type Live } from '@rangefinder-dev/compose';
import {
  accessibilityAdvice,
  applySpecOperation,
  type BoardSpecify,
  brief,
  type DraftedFrom,
  type DraftedRef,
  GATHER_BOUNDS,
  isTeamDone,
  type NotReadySlice,
  notReadyWords,
  openQuestionAges,
  readyConditions,
  type Slice,
  type Specification,
  type SpecifyAccessibilityResponse,
  type SpecifyChangeRequest,
  type SpecifyGatherAvailability,
  type SpecifyGatherRequest,
  type SpecifyGatherResponse,
  type SpecifyPageResponse,
  type SpecifyTermsResponse,
  type SpecifyTryRequest,
  type SpecOperation,
  specRevision,
  stageIndex,
  startSpecification,
  type User,
  workKind,
} from '@rangefinder-dev/core';
import { DocumentRefusedError, PortUnavailableError } from '@rangefinder-dev/ports';
import {
  type AccessibilityExample,
  checkTerms,
  DamagedLogError,
  damagedLog,
  type GatherSource,
  gatherFromSources,
  type KeptSpecification,
  keepSpecification,
  NewerSpecificationError,
  OtherSpecificationError,
  offerAccessibilityExamples,
  offerTermsCheck,
  readSpecification,
  readUpload,
  SpecTooLargeError,
  specificationOfAnother,
  termsFindingWords,
  tidySourceText,
} from '@rangefinder-dev/specify';
import { readGateLog, recordGate, sayBeside } from './gate-log.js';
import { agentLabel } from './plan-draft.js';
import { MemoryUsage } from './plan-second-opinion.js';
import { shapeForReady, shapeLinksFor } from './shape.js';

/*
 * The Specify module's routes: reading a slice's specification, one person's one act on it, and
 * "gather from sources". The specification is kept on the slice's ticket and nowhere else; what is
 * handed to a gathering is held for that one request and then gone.
 */

type Code =
  | 'slice_not_found'
  | 'writes_off'
  | 'specification_changed'
  | 'specification_newer'
  | 'specification_of_another'
  | 'specify_refused'
  | 'specification_too_long'
  | 'gather_not_configured'
  | 'documents_not_configured'
  | 'source_refused'
  | 'sources_too_large'
  | 'gather_person_running'
  | 'gather_busy'
  | 'gather_daily_limit'
  | 'gather_failed'
  | 'no_design';

/** Why a request about a specification could not be carried out. `code` is what the API answers with. */
export class SpecifyRequestError extends Error {
  constructor(
    readonly code: Code,
    readonly status: 400 | 404 | 409 | 429 | 502,
    /** One plain sentence a page can show. Fixed words, or words the rules made: never a model's. */
    readonly reason?: string,
  ) {
    super(reason ? `${code}: ${reason}` : code);
    this.name = 'SpecifyRequestError';
  }
}

export interface SpecifyOptions {
  /** Milliseconds since the epoch, for the day a gathering is counted on. Tests pass their own. */
  now?: () => number;
  logError?: (error: unknown) => void;
}

/** As many gatherings as run at once, for everyone together. */
const MAX_GATHERS_AT_ONCE = 2;
/** What the daily counts are kept under in the store. */
const USAGE = 'specify-gather';
/** As many slices as the walk of the board reads the specification of. */
const MAX_BOARD_SLICES_READ = 20;
const MAX_BOARD_SLICES_LISTED = 10;
const BOARD_READS_AT_ONCE = 4;
/** How long a gathering is remembered, so that an item accepted from it can be tied back to it. */
const GATHER_REMEMBERED_MS = 2 * 60 * 60 * 1000;
const MAX_GATHERS_REMEMBERED = 200;

const NO_AGENT =
  'No agent is configured, so sources cannot be gathered here. Write the specification by hand, or set "agent" in the config file.';
const NO_DOCUMENTS =
  'Links to pages are not set up here, so no link was read. Paste the text, or upload it, instead.';
const UNREADABLE_START =
  "A comment on the ticket is marked as this slice's specification but does not read as one (it may have been edited by hand). It is not used, and the examples are the ones in the ticket's description.";
/** Where the tracker does not say which comment it is, a write is made in its place. */
const UNREADABLE = `${UNREADABLE_START} Starting a specification here replaces that comment.`;
/** Where it does, the comment is spared: the new specification goes beside it. */
const UNREADABLE_SPARED = `${UNREADABLE_START} Starting a specification here writes a new one beside that comment, which is left as it is.`;
const NEWER =
  'The specification on this ticket was kept by a newer version of Rangefinder than this one, so it is not shown or changed here. Upgrade this deployment.';
const HISTORY_UNWRITTEN =
  'The decision log could not be written just now: your last act is kept, and its line in the log is written with the next change here.';
const ALREADY_DONE = 'That had already been done. Nothing was changed.';
const NOT_TIED =
  'That item could not be tied to a gathering made here, so it is recorded as written by you. (A gathering is remembered for two hours, by the server that made it.)';

async function sliceOrFail(deps: Deps, key: string): Promise<Slice> {
  const slice = await deps.tracker.getSlice(key);
  if (!slice) throw new SpecifyRequestError('slice_not_found', 404);
  return slice;
}

/** What the server knows of a gathering it issued: who asked, for which slice, and what was offered. */
interface Gathering {
  at: number;
  sliceKey: string;
  userId: string;
  draftedBy: string;
  /** Each offer by its id, with the label of the source it cited (null when it cited none). */
  offers: Map<string, string | null>;
}

/** The kind of offer each operation may be accepted from: an example is not a decision. */
const OFFER_KINDS: Partial<Record<SpecOperation['type'], string>> = {
  'add-example': 'e',
  'add-decision': 'd',
  'add-question': 'gc',
};

export class Specifying {
  readonly #live: Live;
  readonly #now: () => number;
  readonly #logError: (error: unknown) => void;
  /** Who has a gathering running. One each, and a few in all: each one spends money. */
  readonly #gathering = new Set<string>();
  /** With no store: the day's count of offers asked of the agent through `asking`, kept in memory. */
  readonly #offersCounted = new MemoryUsage();
  /** The gatherings issued lately, by the id each was given. In memory: gone with a restart. */
  readonly #issued = new Map<string, Gathering>();
  /** One act at a time for a slice: each waits for the one before it on the same slice. */
  readonly #acting = new Map<string, Promise<unknown>>();

  constructor(live: Live, options: SpecifyOptions = {}) {
    this.#live = live;
    this.#now = options.now ?? Date.now;
    this.#logError = options.logError ?? (() => undefined);
  }

  #limits() {
    return this.#live.file.specify?.limits ?? DEFAULT_SPECIFY_LIMITS;
  }

  /** What is counted for a person today: by the identity's id, exactly as given, on a UTC day. */
  #use(actor: Pick<User, 'id'>) {
    const limits = this.#limits();
    return {
      what: USAGE,
      day: new Date(this.#now()).toISOString().slice(0, 10),
      who: actor.id,
      perPerson: limits.perPersonPerDay,
      perDay: limits.perDay,
    };
  }

  /** How many more this person may ask for today. Null when nothing is counted or it cannot be read. */
  #leftToday(actor: Pick<User, 'id'>): number | null {
    const store = this.#live.store;
    if (!store) return null;
    try {
      const use = this.#use(actor);
      const { person, all } = store.usage.count(use);
      return Math.max(0, Math.min(use.perPerson - person, use.perDay - all));
    } catch {
      return null;
    }
  }

  #availability(deps: Deps, user: User): SpecifyGatherAvailability {
    const documents = deps.config.documents;
    return {
      available: deps.agent !== null,
      agent: deps.agent === null ? null : (agentLabel(deps.config.agent) ?? 'the configured agent'),
      reason: deps.agent === null ? NO_AGENT : null,
      // Said only where pages can really be read: the adapter is there, not just its config.
      documents:
        documents && deps.documents ? { site: documents.baseUrl, spaces: documents.allowedSpaces } : null,
      leftToday: deps.agent === null ? null : this.#leftToday(user),
    };
  }

  async #page(
    deps: Deps,
    slice: Slice,
    spec: Specification | null,
    user: User,
    notices: string[] = [],
  ): Promise<SpecifyPageResponse> {
    // Ready means shaped and specified: the two conditions that come from the shape are read
    // from the slice's shape note, beside the specification and never as part of it.
    const shape = await shapeForReady(deps, slice.key);
    const readAt = deps.clock.now().toISOString();
    const waitDays = deps.config.specify?.questionWaitDays ?? null;
    const designLinked = shape !== null && shape !== 'unreadable' && shape.design !== undefined;
    return {
      canWrite: deps.trackerWriter !== null,
      specification: spec,
      revision: spec ? specRevision(spec) : null,
      // With a specification the slice is read with its examples, so the description's are not known here.
      descriptionExamples: spec ? 0 : slice.examples.length,
      conditions: readyConditions(spec, shape),
      gather: this.#availability(deps, user),
      questionAges: spec ? openQuestionAges(spec.openQuestions, readAt, waitDays) : [],
      questionWaitDays: waitDays,
      readAt,
      accessibilityOffer: designLinked,
      advice: accessibilityAdvice({ designLinked, examples: spec?.examples ?? slice.examples }),
      // A spike or enabling work is not held to the conditions above, and its page says so.
      notices: [...new Set([...notices, ...(workKind(slice) === 'slice' ? [] : [notHeld(slice)])])].slice(
        0,
        10,
      ),
    };
  }

  /** The slice's specification and what the ready conditions say of it now. Reads only. */
  async page(deps: Deps, sliceKey: string, user: User): Promise<SpecifyPageResponse> {
    const slice = await sliceOrFail(deps, sliceKey);
    const kept = await readSpecification(deps.tracker, slice.key);
    return this.#page(deps, slice, specOf(kept), user, noticesOf(kept, slice.key));
  }

  /** What drafted an item, as the server knows it from the gathering the operation points at; null when it cannot be tied to one. */
  #drafted(operation: SpecOperation, sliceKey: string, user: User): DraftedFrom | null {
    const ref: DraftedRef | undefined = 'drafted' in operation ? operation.drafted : undefined;
    if (!ref) return null;
    const gathering = this.#issued.get(ref.gather);
    if (!gathering || this.#now() - gathering.at > GATHER_REMEMBERED_MS) return null;
    // The person's own gathering, for this slice, and an offer of the kind being accepted.
    if (gathering.sliceKey !== sliceKey || gathering.userId !== user.id) return null;
    if (!(OFFER_KINDS[operation.type] ?? '').includes(ref.offer.charAt(0))) return null;
    const source = gathering.offers.get(ref.offer);
    if (source === undefined) return null;
    return { draftedBy: gathering.draftedBy, source };
  }

  /** The act applied to a specification, or the refusal that says why not. */
  #apply(
    slice: Slice,
    current: Specification | null,
    operation: SpecOperation,
    user: User,
    now: Date,
    known: { healthSignalsEverAdded?: number } = {},
  ): { spec: Specification; did: string | null; notices: string[] } {
    let base = current;
    if (base === null) {
      // Exactly as they are, or not at all: an example that cannot be carried over stops the start.
      const started = startSpecification(slice);
      if (!started.ok) throw new SpecifyRequestError('specify_refused', 400, started.reason);
      base = started.spec;
    }
    const drafted = this.#drafted(operation, slice.key, user);
    const done = applySpecOperation(base, operation, { actor: user.name, now }, drafted, known);
    if (!done.ok) throw new SpecifyRequestError('specify_refused', 400, done.reason);
    const asked = 'drafted' in operation && operation.drafted !== undefined;
    return { spec: done.spec, did: done.did, notices: asked && drafted === null ? [NOT_TIED] : [] };
  }

  /** Runs `act` when every earlier act on the same slice has finished, whatever became of them. */
  async #oneAtATime<T>(sliceKey: string, act: () => Promise<T>): Promise<T> {
    const before = this.#acting.get(sliceKey) ?? Promise.resolve();
    const mine = before.then(act, act);
    const settled = mine.catch(() => undefined);
    this.#acting.set(sliceKey, settled);
    try {
      return await mine;
    } finally {
      if (this.#acting.get(sliceKey) === settled) this.#acting.delete(sliceKey);
    }
  }

  /**
   * One person's one act on the specification kept on the ticket. Refused when what is kept has
   * changed since the person read it. The act is written for that person, and added to the gate log.
   *
   * Acts on one slice go one at a time in this process: the read, the check of the revision and
   * the write are not interleaved with another's, so of several sent at once exactly one is kept
   * and the others are told to read again, with nothing of theirs written.
   */
  async change(
    deps: Deps,
    sliceKey: string,
    request: SpecifyChangeRequest,
    user: User,
  ): Promise<SpecifyPageResponse> {
    const slice = await sliceOrFail(deps, sliceKey);
    const writer = deps.trackerWriter;
    if (!writer) throw new SpecifyRequestError('writes_off', 409);
    return this.#oneAtATime(slice.key, async () => {
      // Read afresh, not from what was held a moment ago: the check below is against the ticket.
      deps.tracker.forget?.();
      const kept = await readSpecification(deps.tracker, slice.key);
      if (kept.state === 'newer') throw new SpecifyRequestError('specification_newer', 409, NEWER);
      const current = specOf(kept);
      // A health signal added to a note kept before the specification held the highest id it
      // gave: the slice's gate log says how many were ever added, so that no id is given twice.
      // One more reading, for that act on such a note only.
      const known =
        request.operation.type === 'add-health-signal' &&
        current !== null &&
        current.counters.healthSignal === undefined
          ? {
              healthSignalsEverAdded: (await readGateLog(deps, slice.key)).filter((entry) =>
                entry.what.startsWith('Specification: health signal added'),
              ).length,
            }
          : {};
      const applied = () => this.#apply(slice, current, request.operation, user, deps.clock.now(), known);
      // The act is on exactly what was on the screen. If that has changed, look again.
      if ((current ? specRevision(current) : null) !== request.revision) {
        // Unless it is the same act sent again after its reply was lost: then it is already done.
        if (current !== null && request.operation.type === 'answer-question') {
          let again: ReturnType<typeof applied> | null = null;
          try {
            again = applied();
          } catch {
            again = null;
          }
          if (again?.did === null) {
            return this.#page(deps, slice, current, user, [ALREADY_DONE, ...noticesOf(kept)]);
          }
        }
        throw new SpecifyRequestError('specification_changed', 409);
      }
      const done = applied();
      if (done.did === null)
        return this.#page(deps, slice, current, user, [ALREADY_DONE, ...noticesOf(kept)]);
      let result: Awaited<ReturnType<typeof keepSpecification>>;
      try {
        result = await keepSpecification(writer, slice.key, done.spec, kept, user);
      } catch (error) {
        if (error instanceof SpecTooLargeError) {
          throw new SpecifyRequestError('specification_too_long', 400, error.message);
        }
        if (error instanceof NewerSpecificationError) {
          throw new SpecifyRequestError('specification_newer', 409, NEWER);
        }
        if (error instanceof DamagedLogError) {
          throw new SpecifyRequestError('specify_refused', 409, error.message);
        }
        if (error instanceof OtherSpecificationError) {
          throw new SpecifyRequestError('specification_of_another', 409, error.message);
        }
        throw error;
      } finally {
        // Whatever was written, or half written: nobody is shown what was held before.
        deps.tracker.forget?.();
      }
      if (!result.written) throw new SpecifyRequestError('slice_not_found', 404);
      // A specification from before notes said their slice stops being the one used with this
      // write: the new one is beside it. Said in this answer, with where the earlier one is.
      if (kept.state === 'kept' && kept.legacy === true) {
        sayBeside(
          `The specification this slice had was written before notes said which slice they were for. What was just kept is a new note beside it, holding all of it and this change; the earlier one is left as it is on ${kept.legacyOn ?? slice.key}, and is named on the slice\u2019s page.`,
        );
      }
      // What is answered is what the ticket now holds, read afresh; and it must be this act's.
      const after = await readSpecification(deps.tracker, slice.key);
      const now = specOf(after);
      if (now === null || specRevision(now) !== specRevision(done.spec)) {
        // Someone else's write landed across this one (another server, or the tracker by hand).
        throw new SpecifyRequestError('specification_changed', 409);
      }
      await recordGate(deps, slice.key, done.did, user);
      const carried = now.examples.filter((example) => example.origin.kind === 'description').length;
      const started =
        current === null && carried > 0
          ? [
              `Started the specification. ${carried === 1 ? '1 example was' : `${carried} examples were`} carried over from the ticket's description, exactly as written. From now on the slice's examples are the ones here, not the description's.`,
            ]
          : [];
      return this.#page(deps, slice, now, user, [
        ...started,
        ...done.notices,
        ...(result.historyWritten ? [] : [HISTORY_UNWRITTEN]),
        ...noticesOf(after),
      ]);
    });
  }

  /**
   * One act on a specification the page holds itself, for where nothing can be kept. The result
   * is handed back with what the ready conditions say of it. Nothing is written and nothing logged.
   */
  async attempt(
    deps: Deps,
    sliceKey: string,
    request: SpecifyTryRequest,
    user: User,
  ): Promise<SpecifyPageResponse> {
    const slice = await sliceOrFail(deps, sliceKey);
    const done = this.#apply(
      slice,
      draftFor(slice, request.specification),
      request.operation,
      user,
      deps.clock.now(),
    );
    return this.#page(deps, slice, done.spec, user, done.did === null ? [ALREADY_DONE] : done.notices);
  }

  /** Remembers a gathering just issued, so that an item accepted from it can be tied back to it. */
  #remember(gathering: Gathering): string {
    const id = randomBytes(16).toString('hex');
    for (const [known, one] of this.#issued) {
      if (this.#now() - one.at > GATHER_REMEMBERED_MS) this.#issued.delete(known);
    }
    while (this.#issued.size >= MAX_GATHERS_REMEMBERED) {
      const oldest = this.#issued.keys().next().value;
      if (oldest === undefined) break;
      this.#issued.delete(oldest);
    }
    this.#issued.set(id, gathering);
    return id;
  }

  /**
   * Asks the configured agent one thing for one person, under the rules every gathering goes by:
   * one at a time for a person and a few in all, counted towards the day at the moment the model
   * is about to be asked, and not counted when it gave the person nothing. What `ask` returns is
   * offers and nothing else: nothing is kept and nothing is logged but an agent's failure.
   */
  async asking<T>(
    deps: Deps,
    user: User,
    ask: (
      agent: NonNullable<Deps['agent']>,
    ) => Promise<
      | ({ ok: true; leftOut: number } & T)
      | { ok: false; why: 'agent_unavailable' | 'no_answer'; cause?: unknown }
    >,
  ): Promise<{ made: T; draftedBy: string; notices: string[]; leftToday: number | null }> {
    const agent = deps.agent;
    if (!agent) throw new SpecifyRequestError('gather_not_configured', 409, NO_AGENT);
    if (this.#gathering.has(user.id)) {
      throw new SpecifyRequestError(
        'gather_person_running',
        429,
        'You already have a gathering running. Wait for it to finish before you start another.',
      );
    }
    if (this.#gathering.size >= MAX_GATHERS_AT_ONCE) {
      throw new SpecifyRequestError(
        'gather_busy',
        429,
        `${MAX_GATHERS_AT_ONCE} gatherings are running already, and that is as many as run at once. Try again when one has finished.`,
      );
    }
    this.#gathering.add(user.id);
    try {
      // Counted in the store where there is one, and in memory where there is none: asking a
      // model is never unbounded. The count in memory starts again with the server.
      const usage = this.#live.store?.usage ?? this.#offersCounted;
      const use = this.#use(user);
      {
        const taken = usage.take(use);
        if (!taken.ok) {
          const limits = this.#limits();
          throw new SpecifyRequestError(
            'gather_daily_limit',
            429,
            taken.limit === 'person'
              ? `You have asked the agent ${limits.perPersonPerDay} times today, which is as many as one person may here in a day (specify.limits.perPersonPerDay). The count starts again at 00:00 UTC.`
              : `The agent has been asked here ${limits.perDay} times today, which is as many as may be in a day (specify.limits.perDay). The count starts again at 00:00 UTC.`,
          );
        }
      }
      const left = (): number | null => {
        try {
          const { person, all } = usage.count(use);
          return Math.max(0, Math.min(use.perPerson - person, use.perDay - all));
        } catch {
          return null;
        }
      };
      const giveBack = () => {
        try {
          usage.giveBack(use);
        } catch {
          // The count stays one too high: that errs on the side of asking less.
        }
      };
      let outcome:
        | ({ ok: true; leftOut: number } & T)
        | { ok: false; why: 'agent_unavailable' | 'no_answer'; cause?: unknown };
      try {
        outcome = await ask(agent);
      } catch (error) {
        giveBack();
        throw error;
      }
      if (!outcome.ok) {
        giveBack();
        if (outcome.why === 'agent_unavailable') this.#logError(outcome.cause);
        throw new SpecifyRequestError(
          'gather_failed',
          502,
          outcome.why === 'agent_unavailable'
            ? 'The agent could not be run, or did not answer. Nothing was drafted, and this does not count towards the day.'
            : 'The agent answered with nothing that could be read as what was asked for. Try again; this does not count towards the day.',
        );
      }
      const { ok: _ok, leftOut, ...made } = outcome;
      return {
        made: made as unknown as T,
        draftedBy: agentLabel(deps.config.agent) ?? 'the configured agent',
        notices:
          leftOut > 0
            ? [
                `${leftOut === 1 ? '1 item' : `${leftOut} items`} the agent returned ${leftOut === 1 ? 'was' : 'were'} left out: not in the form asked for, or more than are taken.`,
              ]
            : [],
        leftToday: left(),
      };
    } finally {
      this.#gathering.delete(user.id);
    }
  }

  /**
   * "Accessibility examples" for a slice whose shape links a design: one or two examples for
   * people who use the product differently, as offers. Asked under the rules of a gathering, and
   * tied to it, so that an accepted example is recorded as drafted by the agent. Nothing is kept
   * until a person accepts one; a person with assistive tools is who checks it.
   */
  async accessibilityExamples(
    deps: Deps,
    sliceKey: string,
    user: User,
  ): Promise<SpecifyAccessibilityResponse> {
    const slice = await sliceOrFail(deps, sliceKey);
    if (!deps.agent) throw new SpecifyRequestError('gather_not_configured', 409, NO_AGENT);
    const links = await shapeLinksFor(deps, slice);
    if (!links.design) {
      throw new SpecifyRequestError(
        'no_design',
        409,
        'This slice has no design linked, so there is nothing to offer accessibility examples for. Link its design in its shape first.',
      );
    }
    const design = links.design;
    const spec = specOf(await readSpecification(deps.tracker, slice.key));
    const asked = await this.asking<{ examples: AccessibilityExample[] }>(deps, user, (agent) =>
      offerAccessibilityExamples({
        slice: { key: slice.key, title: slice.title, intent: slice.intent },
        examples: spec?.examples ?? slice.examples,
        design,
        agent,
      }),
    );
    const gather = this.#remember({
      at: this.#now(),
      sliceKey: slice.key,
      userId: user.id,
      draftedBy: asked.draftedBy,
      offers: new Map<string, string | null>(asked.made.examples.map((one) => [one.id, null] as const)),
    });
    return {
      gather,
      draftedBy: asked.draftedBy,
      examples: asked.made.examples,
      notices: asked.notices,
      leftToday: asked.leftToday,
    };
  }

  /**
   * The check of a slice's words against the program's business terms (`specify.terms`). By rule,
   * always; and a model's reading too, only when `model` is asked for, the setting allows it and an
   * agent is set, under the same limits as any other use of the agent. A report: it renames
   * nothing, keeps nothing, and writes nothing to the tracker.
   */
  async termsCheck(
    deps: Deps,
    sliceKey: string,
    user: User,
    options: { model: boolean },
  ): Promise<SpecifyTermsResponse> {
    const slice = await sliceOrFail(deps, sliceKey);
    const terms = (deps.config.specify?.terms ?? []).map((t) => ({
      term: t.term,
      meaning: t.meaning,
      notThese: [...t.notThese],
    }));
    const spec = specOf(await readSpecification(deps.tracker, slice.key));
    const examples = spec?.examples ?? slice.examples;
    const texts = [
      { where: 'The title', text: slice.title },
      { where: 'The intent', text: slice.intent },
      ...examples.map((e) => ({
        where: `Example ${e.id}`,
        text: `Given ${e.given}\nWhen ${e.when}\nThen ${e.then}`,
      })),
      ...(spec?.outOfScope ?? []).map((o) => ({ where: `Out of scope ${o.id}`, text: o.text })),
    ];
    const findings = checkTerms(terms, texts).map((f) => ({ kind: f.kind, words: termsFindingWords(f) }));
    const modelAllowed =
      terms.length > 0 &&
      deps.config.specify?.termsModelPass === true &&
      deps.agent !== undefined &&
      deps.agent !== null;
    const base = { terms, findings, modelAllowed, model: null };
    if (!options.model) return base;
    if (!modelAllowed) {
      throw new SpecifyRequestError(
        'gather_not_configured',
        409,
        terms.length === 0
          ? 'There is no list of business terms (specify.terms in the config file), so there is nothing to check the words against.'
          : 'The model pass on the words is off (specify.termsModelPass in the config file), or no agent is configured. The rules above are what is checked.',
      );
    }
    const asked = await this.asking(deps, user, (agent) => offerTermsCheck({ terms, texts, agent }));
    return {
      ...base,
      model: {
        draftedBy: asked.draftedBy,
        findings: asked.made.findings,
        notices: asked.notices,
        leftToday: asked.leftToday,
      },
    };
  }

  /**
   * Asks the configured agent to draft from the sources given. What comes back is offers and
   * nothing else: this method has no writer in reach, keeps nothing and logs nothing.
   */
  async gather(
    deps: Deps,
    sliceKey: string,
    request: SpecifyGatherRequest,
    user: User,
  ): Promise<SpecifyGatherResponse> {
    const slice = await sliceOrFail(deps, sliceKey);
    const agent = deps.agent;
    if (!agent) throw new SpecifyRequestError('gather_not_configured', 409, NO_AGENT);
    if (request.links.length > 0 && !deps.documents) {
      throw new SpecifyRequestError('documents_not_configured', 400, NO_DOCUMENTS);
    }
    // Pastes and files are read first: they cost nothing, and a refusal should not wait on a model.
    const sources: GatherSource[] = [];
    for (const [index, paste] of request.pasted.entries()) {
      const text = tidySourceText(paste.text).trim();
      if (text === '') {
        throw new SpecifyRequestError('source_refused', 400, `Pasted text ${index + 1} holds no text.`);
      }
      sources.push({ kind: 'pasted', label: paste.label.trim() || `Pasted text ${index + 1}`, text });
    }
    for (const [index, file] of request.files.entries()) {
      // Decoded into memory, read, and dropped with the request: never written anywhere.
      const read = readUpload(file.name, Buffer.from(file.base64, 'base64'));
      if (!read.ok) {
        throw new SpecifyRequestError(
          'source_refused',
          400,
          `File ${index + 1} was not read. ${read.reason}`,
        );
      }
      sources.push({ kind: 'file', label: file.name.trim() || `File ${index + 1}`, text: read.text });
    }
    const tooLarge = () => {
      const total = sources.reduce((sum, source) => sum + source.text.length, 0);
      if (total > GATHER_BOUNDS.totalChars) {
        throw new SpecifyRequestError(
          'sources_too_large',
          400,
          `The sources hold ${total.toLocaleString('en-GB')} characters between them, and ${GATHER_BOUNDS.totalChars.toLocaleString('en-GB')} is the most one gathering reads. Give fewer, or the parts that matter.`,
        );
      }
    };
    // Before any page is fetched: what was pasted and uploaded may already be too much.
    tooLarge();
    const spec =
      request.specification !== undefined
        ? draftFor(slice, request.specification)
        : specOf(await readSpecification(deps.tracker, slice.key));

    if (this.#gathering.has(user.id)) {
      throw new SpecifyRequestError(
        'gather_person_running',
        429,
        'You already have a gathering running. Wait for it to finish before you start another.',
      );
    }
    if (this.#gathering.size >= MAX_GATHERS_AT_ONCE) {
      throw new SpecifyRequestError(
        'gather_busy',
        429,
        `${MAX_GATHERS_AT_ONCE} gatherings are running already, and that is as many as run at once. Try again when one has finished.`,
      );
    }
    this.#gathering.add(user.id);
    try {
      for (const [index, link] of request.links.entries()) {
        try {
          const page = await (deps.documents as NonNullable<Deps['documents']>).fetchPage(link);
          sources.push({ kind: 'page', label: page.title, text: tidySourceText(page.text) });
        } catch (error) {
          if (error instanceof DocumentRefusedError) {
            throw new SpecifyRequestError(
              'source_refused',
              400,
              `Link ${index + 1} was not read. ${error.message}`,
            );
          }
          throw error;
        }
      }
      tooLarge();

      // Counted at the moment the model is about to be asked: nothing refused before this is.
      const store = this.#live.store;
      const use = this.#use(user);
      if (store) {
        const taken = store.usage.take(use);
        if (!taken.ok) {
          const limits = this.#limits();
          throw new SpecifyRequestError(
            'gather_daily_limit',
            429,
            taken.limit === 'person'
              ? `You have gathered from sources ${limits.perPersonPerDay} times today, which is as many as one person may here in a day (specify.limits.perPersonPerDay). The count starts again at 00:00 UTC.`
              : `Sources have been gathered here ${limits.perDay} times today, which is as many as may be in a day (specify.limits.perDay). The count starts again at 00:00 UTC.`,
          );
        }
      }
      /** A gathering that gave the person nothing is not one of their gatherings for the day. */
      const giveBack = () => {
        try {
          store?.usage.giveBack(use);
        } catch {
          // The count stays one too high: that errs on the side of asking less.
        }
      };
      let outcome: Awaited<ReturnType<typeof gatherFromSources>>;
      try {
        // The links kept for the slice and its feature: their labels and addresses, which are
        // text already held. No link is followed and no page behind one is read, here or anywhere.
        const links = await shapeLinksFor(deps, slice);
        outcome = await gatherFromSources({ slice, spec, sources, agent, links });
      } catch (error) {
        giveBack();
        throw error;
      }
      if (!outcome.ok) {
        giveBack();
        if (outcome.why === 'agent_unavailable') this.#logError(outcome.cause);
        throw new SpecifyRequestError(
          'gather_failed',
          502,
          outcome.why === 'agent_unavailable'
            ? 'The agent could not be run, or did not answer. Nothing was gathered, and this does not count towards the day.'
            : 'The agent answered with nothing that could be read as what was asked for. Try again; this does not count towards the day.',
        );
      }
      const { ok: _ok, leftOut, ...offers } = outcome;
      const draftedBy = agentLabel(deps.config.agent) ?? 'the configured agent';
      const labels = sources.map((source) => brief(source.label, 200));
      const cited = (item: { id: string; source: number }) =>
        [item.id, labels[item.source - 1] ?? null] as const;
      const uncited = (item: { id: string }) => [item.id, null] as const;
      const gather = this.#remember({
        at: this.#now(),
        sliceKey: slice.key,
        userId: user.id,
        draftedBy,
        offers: new Map<string, string | null>([
          ...offers.examples.map(cited),
          ...offers.decisions.map(cited),
          ...offers.decisionsNotFound.map(cited),
          ...offers.undecided.map(uncited),
          ...offers.challenges.map(uncited),
        ]),
      });
      return {
        gather,
        draftedBy,
        sources: sources.map((source, index) => ({
          number: index + 1,
          kind: source.kind,
          label: labels[index] ?? '',
          chars: source.text.length,
        })),
        ...offers,
        notices:
          leftOut > 0
            ? [
                `${leftOut === 1 ? '1 item' : `${leftOut} items`} the agent returned ${leftOut === 1 ? 'was' : 'were'} left out: not in the form asked for, or more than are taken.`,
              ]
            : [],
        leftToday: this.#leftToday(user),
      };
    } finally {
      this.#gathering.delete(user.id);
    }
  }
}

const specOf = (kept: KeptSpecification): Specification | null => (kept.state === 'kept' ? kept.spec : null);

function noticesOf(kept: KeptSpecification, sliceKey = ''): string[] {
  if (kept.state === 'unreadable') return [(kept.damaged?.length ?? 0) > 0 ? UNREADABLE_SPARED : UNREADABLE];
  if (kept.state === 'newer') return [NEWER];
  if (kept.state === 'other') return [specificationOfAnother(sliceKey, kept.key)];
  // A note under the marker that does not read as a specification, beside the slice's own or
  // where it would be: named with its story, left as it is.
  const unread = (kept.state === 'none' || kept.state === 'kept' ? (kept.damaged ?? []) : [])
    .slice(0, 3)
    .map(
      (one) =>
        `${one.on} holds a specification note that could not be read (it is damaged, or was written by a newer version). It is left as it is, and feeds nothing; this slice\u2019s specification is kept beside it.`,
    );
  // The same for the note that holds its decisions and sessions: named with its story, for as long as it is there.
  if (kept.state === 'kept')
    for (const one of (kept.logDamaged ?? []).slice(0, 2)) unread.push(damagedLog(one.on));
  if (kept.state !== 'kept') return unread;
  return [...unread, ...(kept.historyUnwritten ? [HISTORY_UNWRITTEN] : []), ...kept.problems];
}

/** What the page of a spike or of enabling work says of the ready conditions it shows. */
const notHeld = (work: Pick<Slice, 'kind'>): string =>
  `This is ${work.kind === 'spike' ? 'a spike' : 'enabling work'}, not a slice. It is not held to the ready conditions: the gate into Ready does not ask about them, and the walk of the board does not list it.`;

/** A draft the page sent, provided it is for this slice. */
function draftFor(slice: Slice, draft: Specification | null): Specification | null {
  if (draft !== null && draft.sliceKey !== slice.key) {
    throw new SpecifyRequestError('specify_refused', 400, 'That draft is for another slice.');
  }
  return draft;
}

/**
 * For the walk of the board: the slices in Planning or later, and not yet done for the team, whose
 * specification does not meet the ready conditions. It advises. Nothing is blocked or moved, and a
 * tracker that fails part way costs the rest of this reading, never the board.
 */
export async function boardSpecify(
  deps: Pick<Deps, 'tracker'>,
  slices: readonly Slice[],
): Promise<BoardSpecify> {
  const ready = stageIndex('planning');
  const candidates = slices
    // Slices only: a spike or enabling work is not held to the ready conditions, and is not counted here.
    .filter((slice) => workKind(slice) === 'slice')
    .filter((slice) => stageIndex(slice.stage) >= ready && !isTeamDone(slice.stage))
    // Nearest to Planning first: that is where finding out is cheapest.
    .sort((a, b) => stageIndex(a.stage) - stageIndex(b.stage));
  const looked = candidates.slice(0, MAX_BOARD_SLICES_READ);
  const notReady: NotReadySlice[] = [];
  let unspecified = 0;
  let read = 0;
  try {
    for (let i = 0; i < looked.length; i += BOARD_READS_AT_ONCE) {
      const batch = looked.slice(i, i + BOARD_READS_AT_ONCE);
      const kept = await Promise.all(batch.map((slice) => readSpecification(deps.tracker, slice.key)));
      // The shape is read only for a slice that has a specification: with none it is counted, not judged.
      const shapes = await Promise.all(
        batch.map((slice, index) =>
          kept[index]?.state === 'kept' ? shapeForReady(deps, slice.key) : Promise.resolve(null),
        ),
      );
      kept.forEach((one, index) => {
        const slice = batch[index] as Slice;
        read += 1;
        if (one.state !== 'kept') {
          unspecified += 1;
          return;
        }
        const why = notReadyWords(readyConditions(one.spec, shapes[index] ?? null));
        if (why !== null) notReady.push({ key: slice.key, title: slice.title, stage: slice.stage, why });
      });
    }
  } catch (error) {
    if (!(error instanceof PortUnavailableError)) throw error;
  }
  return {
    notReady: notReady.slice(0, MAX_BOARD_SLICES_LISTED),
    notReadyMore: Math.max(0, notReady.length - MAX_BOARD_SLICES_LISTED),
    unspecified,
    notLookedAt: candidates.length - read,
  };
}
