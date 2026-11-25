import { DEFAULT_SPECIFY_LIMITS, type Deps, type Live } from '@rangefinder-dev/compose';
import {
  applySpecOperation,
  type BoardSpecify,
  brief,
  GATHER_BOUNDS,
  isTeamDone,
  type NotReadySlice,
  newSpecification,
  notReadyWords,
  readyConditions,
  type Slice,
  type Specification,
  type SpecifyChangeRequest,
  type SpecifyGatherAvailability,
  type SpecifyGatherRequest,
  type SpecifyGatherResponse,
  type SpecifyPageResponse,
  type SpecifyTryRequest,
  specRevision,
  stageIndex,
  type User,
} from '@rangefinder-dev/core';
import { agentFailureOf, DocumentRefusedError, PortUnavailableError } from '@rangefinder-dev/ports';
import {
  type GatherSource,
  gatherFromSources,
  type KeptSpecification,
  keepSpecification,
  readSpecification,
  readUpload,
  SpecTooLargeError,
  tidySourceText,
} from '@rangefinder-dev/specify';
import { recordGate } from './gate-log.js';
import { agentLabel } from './plan-draft.js';

/*
 * The Specify module's routes: reading a slice's specification, one person's one act on it, and
 * "gather from sources". The specification is kept on the slice's ticket and nowhere else; what is
 * handed to a gathering is held for that one request and then gone.
 */

type Code =
  | 'slice_not_found'
  | 'writes_off'
  | 'specification_changed'
  | 'specify_refused'
  | 'specification_too_long'
  | 'gather_not_configured'
  | 'documents_not_configured'
  | 'source_refused'
  | 'sources_too_large'
  | 'gather_person_running'
  | 'gather_busy'
  | 'gather_daily_limit'
  | 'gather_failed';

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

const NO_AGENT =
  'No agent is configured, so sources cannot be gathered here. Write the specification by hand, or set "agent" in the config file.';
const NO_DOCUMENTS =
  'Links to pages are not set up here, so no link was read. Paste the text, or upload it, instead.';
const UNREADABLE =
  "A comment on the ticket is marked as this slice's specification but does not read as one (it may have been edited by hand). It is not used, and the examples are the ones in the ticket's description. Starting a specification here replaces that comment.";
const LOG_UNREADABLE =
  'The decision log and sessions kept on the ticket could not be read (the comment may have been edited by hand), so none are shown. The next decision or session recorded here writes that comment afresh.';

async function sliceOrFail(deps: Deps, key: string): Promise<Slice> {
  const slice = await deps.tracker.getSlice(key);
  if (!slice) throw new SpecifyRequestError('slice_not_found', 404);
  return slice;
}

export class Specifying {
  readonly #live: Live;
  readonly #now: () => number;
  readonly #logError: (error: unknown) => void;
  /** Who has a gathering running. One each, and a few in all: each one spends money. */
  readonly #gathering = new Set<string>();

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

  #page(
    deps: Deps,
    slice: Slice,
    spec: Specification | null,
    user: User,
    notices: string[] = [],
  ): SpecifyPageResponse {
    return {
      canWrite: deps.trackerWriter !== null,
      specification: spec,
      revision: spec ? specRevision(spec) : null,
      // With a specification the slice is read with its examples, so the description's are not known here.
      descriptionExamples: spec ? 0 : slice.examples.length,
      conditions: readyConditions(spec),
      gather: this.#availability(deps, user),
      notices,
    };
  }

  /** The slice's specification and what the ready conditions say of it now. Reads only. */
  async page(deps: Deps, sliceKey: string, user: User): Promise<SpecifyPageResponse> {
    const slice = await sliceOrFail(deps, sliceKey);
    const kept = await readSpecification(deps.tracker, slice.key);
    return this.#page(deps, slice, kept.state === 'kept' ? kept.spec : null, user, noticesOf(kept));
  }

  /**
   * One person's one act on the specification kept on the ticket. Refused when what is kept has
   * changed since the person read it. The act is written for that person, and added to the gate log.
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
    const kept = await readSpecification(deps.tracker, slice.key);
    const current = kept.state === 'kept' ? kept.spec : null;
    // The act is on exactly what was on the screen. If that has changed, look again.
    if ((current ? specRevision(current) : null) !== request.revision) {
      throw new SpecifyRequestError('specification_changed', 409);
    }
    const done = applySpecOperation(current ?? newSpecification(slice), request.operation, {
      actor: user.name,
      now: deps.clock.now(),
    });
    if (!done.ok) throw new SpecifyRequestError('specify_refused', 400, done.reason);
    let written: boolean;
    try {
      // A comment that could not be read is written over whole, so nothing stale is read beside the new one.
      written = await keepSpecification(writer, slice.key, done.spec, current, user, {
        all: kept.state === 'unreadable',
      });
    } catch (error) {
      if (error instanceof SpecTooLargeError) {
        throw new SpecifyRequestError('specification_too_long', 400, error.message);
      }
      throw error;
    }
    if (!written) throw new SpecifyRequestError('slice_not_found', 404);
    await recordGate(deps, slice.key, done.did, user);
    const notices =
      current === null && slice.examples.length > 0
        ? [
            `Started the specification. ${slice.examples.length === 1 ? '1 example was' : `${slice.examples.length} examples were`} carried over from the ticket's description. From now on the slice's examples are the ones here, not the description's.`,
          ]
        : [];
    // What is answered is what the ticket now holds, read afresh.
    const after = await readSpecification(deps.tracker, slice.key);
    return this.#page(deps, slice, after.state === 'kept' ? after.spec : null, user, [
      ...notices,
      ...noticesOf(after),
    ]);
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
    const base = draftFor(slice, request.specification) ?? newSpecification(slice);
    const done = applySpecOperation(base, request.operation, { actor: user.name, now: deps.clock.now() });
    if (!done.ok) throw new SpecifyRequestError('specify_refused', 400, done.reason);
    return this.#page(deps, slice, done.spec, user);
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
      const total = sources.reduce((sum, source) => sum + source.text.length, 0);
      if (total > GATHER_BOUNDS.totalChars) {
        throw new SpecifyRequestError(
          'sources_too_large',
          400,
          `The sources hold ${total.toLocaleString('en-GB')} characters between them, and ${GATHER_BOUNDS.totalChars.toLocaleString('en-GB')} is the most one gathering reads. Give fewer, or the parts that matter.`,
        );
      }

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
      const outcome = await gatherFromSources({ slice, spec, sources, agent });
      if (!outcome.ok) {
        if (outcome.why === 'agent_unavailable') {
          this.#logError(outcome.cause);
          // An agent that was never set up asked nothing of anyone: that one is not counted.
          if (store && agentFailureOf(outcome.cause)?.code === 'not_configured') {
            try {
              store.usage.giveBack(use);
            } catch {
              // The count stays one too high: that errs on the side of asking less.
            }
          }
        }
        throw new SpecifyRequestError(
          'gather_failed',
          502,
          outcome.why === 'agent_unavailable'
            ? 'The agent could not be run, or did not answer. Nothing was gathered.'
            : 'The agent answered with nothing that could be read as what was asked for. Try again.',
        );
      }
      const { ok: _ok, leftOut, ...offers } = outcome;
      return {
        draftedBy: agentLabel(deps.config.agent) ?? 'the configured agent',
        sources: sources.map((source, index) => ({
          number: index + 1,
          kind: source.kind,
          label: brief(source.label, 200),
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

function noticesOf(kept: KeptSpecification): string[] {
  if (kept.state === 'unreadable') return [UNREADABLE];
  return kept.state === 'kept' && kept.logUnreadable ? [LOG_UNREADABLE] : [];
}

/** A draft the page sent, provided it is for this slice. */
function draftFor(slice: Slice, draft: Specification | null): Specification | null {
  if (draft !== null && draft.sliceKey !== slice.key) {
    throw new SpecifyRequestError('specify_refused', 400, 'That draft is for another slice.');
  }
  return draft;
}

/**
 * For the walk of the board: the slices in Ready or later, and not yet done for the team, whose
 * specification does not meet the ready conditions. It advises. Nothing is blocked or moved, and a
 * tracker that fails part way costs the rest of this reading, never the board.
 */
export async function boardSpecify(
  deps: Pick<Deps, 'tracker'>,
  slices: readonly Slice[],
): Promise<BoardSpecify> {
  const ready = stageIndex('ready');
  const candidates = slices
    .filter((slice) => stageIndex(slice.stage) >= ready && !isTeamDone(slice.stage))
    // Nearest to Ready first: that is where finding out is cheapest.
    .sort((a, b) => stageIndex(a.stage) - stageIndex(b.stage));
  const looked = candidates.slice(0, MAX_BOARD_SLICES_READ);
  const notReady: NotReadySlice[] = [];
  let unspecified = 0;
  let read = 0;
  try {
    for (let i = 0; i < looked.length; i += BOARD_READS_AT_ONCE) {
      const batch = looked.slice(i, i + BOARD_READS_AT_ONCE);
      const kept = await Promise.all(batch.map((slice) => readSpecification(deps.tracker, slice.key)));
      kept.forEach((one, index) => {
        const slice = batch[index] as Slice;
        read += 1;
        if (one.state !== 'kept') {
          unspecified += 1;
          return;
        }
        const why = notReadyWords(readyConditions(one.spec));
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
