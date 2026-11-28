import type { Deps, Live } from '@rangefinder-dev/compose';
import { planHash, type User } from '@rangefinder-dev/core';
import {
  CHALLENGE_QUESTIONS,
  judgePackClear,
  MAX_OPINION_POINT_CHARS,
  MAX_OPINION_POINTS,
  type PackLine,
  type SecondOpinion,
  secondOpinion,
  secondOpinionNote,
} from '@rangefinder-dev/plan';
import { z } from 'zod';
import { readContextPack, standingGuidance } from './plan-draft.js';
import { PLAN_CHANGED, PlanRequestError, readStoredPlan } from './plan-page.js';

/**
 * "Ask for a second opinion" on a slice's plan: one model call given only the kept plan and the
 * standing guidance, asked the three challenge questions. The answer is advice shown beside the
 * plan check. It is kept nowhere unless the person keeps it, which leaves one note on the ticket
 * in their name. Nothing here reads or writes the plan's approval, and nothing changes the plan.
 */

/** The note a kept opinion lives in: one per slice, replaced in place. */
export const SECOND_OPINION_MARKER = 'plan-second-opinion';
/** What is counted for a person in a day, in the store. */
const USAGE = 'plan-second-opinion';
/** The limits in use where the config sets none for plans: the same numbers as a server draft's. */
export const DEFAULT_SECOND_OPINION_LIMITS = { perPersonPerDay: 20, perDay: 100 };

const NO_MODEL = 'No model is configured here, so there is nobody to ask for a second opinion.';

export const SecondOpinionStateSchema = z.object({
  /** False where no model is configured. */
  available: z.boolean(),
  reason: z.string().nullable(),
  /** How many more this person may ask for today. Null where nothing is counted (no store). */
  leftToday: z.number().int().min(0).nullable(),
  /** The opinion a person chose to keep, as the note on the ticket has it. */
  kept: z.object({ text: z.string(), by: z.string().nullable() }).nullable(),
});
export type SecondOpinionState = z.infer<typeof SecondOpinionStateSchema>;

const SectionSchema = z.strictObject({
  id: z.enum(['simpler', 'exists', 'asked']),
  heading: z.string().max(100).optional(),
  points: z.array(z.string().min(1).max(MAX_OPINION_POINT_CHARS)).max(MAX_OPINION_POINTS),
});
export const KeepSecondOpinionSchema = z.strictObject({
  /** The plan the opinion was given on: keeping is refused once the slice holds another. */
  planHash: z.string().regex(/^[0-9a-f]{64}$/),
  opinion: z.strictObject({ sections: z.array(SectionSchema).length(CHALLENGE_QUESTIONS.length) }),
});
export type KeepSecondOpinion = z.infer<typeof KeepSecondOpinionSchema>;

export interface SecondOpinionResponse {
  opinion: SecondOpinion;
  planHash: string;
  /** What had to be said about the asking: guidance that could not be read, say. */
  notices: string[];
}

export interface SecondOpinionOptions {
  now?: () => number;
  /** For tests. Left out, the numbers are plan.serverDraft.limits, or the defaults. */
  limits?: { perPersonPerDay: number; perDay: number };
}

const printable = (text: string): string =>
  text
    .replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩\s]+/g, ' ')
    .trim()
    .slice(0, MAX_OPINION_POINT_CHARS);

export class SecondOpinions {
  readonly #live: Live;
  readonly #now: () => number;
  readonly #limits: SecondOpinionOptions['limits'];

  constructor(live: Live, options: SecondOpinionOptions = {}) {
    this.#live = live;
    this.#now = options.now ?? Date.now;
    this.#limits = options.limits;
  }

  #use(actor: Pick<User, 'id'>) {
    const limits = this.#limits ?? this.#live.file.plan.serverDraft?.limits ?? DEFAULT_SECOND_OPINION_LIMITS;
    return {
      what: USAGE,
      day: new Date(this.#now()).toISOString().slice(0, 10),
      who: actor.id,
      perPerson: limits.perPersonPerDay,
      perDay: limits.perDay,
    };
  }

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

  async #sliceOrFail(deps: Deps, key: string) {
    const slice = await deps.tracker.getSlice(key);
    if (!slice) throw new PlanRequestError('slice_not_found', 404);
    return slice;
  }

  /** Whether one can be asked for here, and the one a person kept, if any. Reads only. */
  async state(deps: Deps, sliceKey: string, user: User): Promise<SecondOpinionState> {
    const slice = await this.#sliceOrFail(deps, sliceKey);
    const note = await deps.tracker.getNote(slice.key, SECOND_OPINION_MARKER);
    return {
      available: deps.agent !== null,
      reason: deps.agent === null ? NO_MODEL : null,
      leftToday: deps.agent === null ? null : this.#leftToday(user),
      kept: note ? { text: note.text, by: note.by } : null,
    };
  }

  /** Asks the model once. Writes nothing: no note, no gate line, nothing on the plan. */
  async ask(deps: Deps, sliceKey: string, user: User): Promise<SecondOpinionResponse> {
    const slice = await this.#sliceOrFail(deps, sliceKey);
    const { stored } = await readStoredPlan(deps, slice);
    if (!stored) throw new PlanRequestError('no_plan', 409);
    const agent = deps.agent;
    if (!agent) throw new PlanRequestError('second_opinion_no_model', 409, NO_MODEL);

    const store = this.#live.store;
    const use = this.#use(user);
    if (store) {
      const taken = store.usage.take(use);
      if (!taken.ok) {
        throw new PlanRequestError(
          'second_opinion_limit',
          429,
          taken.limit === 'person'
            ? `You have asked for ${use.perPerson} second opinions today, which is as many as one person may here in a day. The count starts again at 00:00 UTC.`
            : `${use.perDay} second opinions have been asked for here today, which is as many as may be in a day. The count starts again at 00:00 UTC.`,
        );
      }
    }
    // Only the plan and the standing guidance go to the model: not the slice, not the context
    // pack, not a draft's conversation or its notes.
    let result: Awaited<ReturnType<typeof secondOpinion>>;
    let notices: string[] = [];
    try {
      const guidance = await standingGuidance(deps, stored.plan);
      notices = guidance.notices;
      result = await secondOpinion({ plan: stored.plan, guidance: guidance.files, agent });
    } catch (error) {
      store?.usage.giveBack(use);
      throw error;
    }
    if (result.status === 'failed') {
      // Counted and then did not happen.
      store?.usage.giveBack(use);
      throw new PlanRequestError('second_opinion_failed', 502, result.reason);
    }
    return { opinion: result.opinion, planHash: planHash(stored.plan), notices };
  }

  /**
   * "Is it clear?", asked of the context pack by one model call, counted with the second opinions.
   * Gives the one line back. Writes nothing.
   */
  async packClear(deps: Deps, sliceKey: string, user: User): Promise<PackLine> {
    const agent = deps.agent;
    if (!agent) throw new PlanRequestError('second_opinion_no_model', 409, NO_MODEL);
    const pack = await readContextPack(deps, sliceKey);
    const store = this.#live.store;
    const use = this.#use(user);
    if (store) {
      const taken = store.usage.take(use);
      if (!taken.ok) {
        throw new PlanRequestError(
          'second_opinion_limit',
          429,
          'As many questions have been put to the model about plans today as may be in a day. The count starts again at 00:00 UTC.',
        );
      }
    }
    const line = await judgePackClear({ text: pack.text, agent });
    if (line.status === 'not checked') store?.usage.giveBack(use);
    return line;
  }

  /**
   * Keeps an opinion as one note on the slice's ticket, in the name of the person who chose to.
   * The server held nothing, so what is kept is what the person sends back, held to the same
   * shape and size the model's answer was. The plan and its approval are not read for writing.
   */
  async keep(
    deps: Deps,
    sliceKey: string,
    request: KeepSecondOpinion,
    user: User,
  ): Promise<SecondOpinionState> {
    const slice = await this.#sliceOrFail(deps, sliceKey);
    const writer = deps.trackerWriter;
    if (!writer) throw new PlanRequestError('writes_off', 409);
    const { stored } = await readStoredPlan(deps, slice);
    if (!stored) throw new PlanRequestError('no_plan', 409);
    if (planHash(stored.plan) !== request.planHash)
      throw new PlanRequestError('plan_changed', 409, PLAN_CHANGED);
    const sent = new Map(request.opinion.sections.map((s) => [s.id, s.points]));
    const opinion: SecondOpinion = {
      sections: CHALLENGE_QUESTIONS.map((q) => ({
        id: q.id,
        heading: q.heading,
        points: (sent.get(q.id) ?? []).map(printable).filter((p) => p !== ''),
      })),
    };
    const kept = await writer.upsertNote(slice.key, {
      marker: SECOND_OPINION_MARKER,
      text: secondOpinionNote(opinion, request.planHash.slice(0, 12)),
      actor: user,
    });
    if (!kept) throw new PlanRequestError('slice_not_found', 404);
    deps.tracker.forgetNotes?.();
    return this.state(deps, sliceKey, user);
  }
}
