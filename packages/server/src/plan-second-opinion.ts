import { randomUUID } from 'node:crypto';
import type { Deps, Live } from '@rangefinder-dev/compose';
import { planHash, type User } from '@rangefinder-dev/core';
import {
  judgePackClear,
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
  /** How many more this person may ask for today. Counted in the store, or in memory where there is none. */
  leftToday: z.number().int().min(0).nullable(),
  /** The opinion a person chose to keep, as the note on the ticket has it. */
  kept: z.object({ text: z.string(), by: z.string().nullable() }).nullable(),
});
export type SecondOpinionState = z.infer<typeof SecondOpinionStateSchema>;

/**
 * Keeping names an opinion by the id the server issued when it produced it. Nothing else is
 * accepted: text sent by a client is never recorded as what a model said.
 */
export const KeepSecondOpinionSchema = z.strictObject({ id: z.string().regex(/^[0-9a-f-]{36}$/) });
export type KeepSecondOpinion = z.infer<typeof KeepSecondOpinionSchema>;

/** How long an opinion is held for keeping, and how many: in memory, gone with a restart. */
export const OPINION_HELD_MS = 30 * 60_000;
export const MAX_OPINIONS_HELD_PER_PERSON = 5;
export const MAX_OPINIONS_HELD = 200;
const NOT_HELD =
  'That second opinion is no longer held here: it was asked for more than 30 minutes ago, or the server has restarted since. Ask again.';

export interface SecondOpinionResponse {
  /** What "keep" names. Issued here, held a short time, and good for this person and this slice only. */
  id: string;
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

interface Held {
  who: string;
  sliceKey: string;
  planHash: string;
  opinion: SecondOpinion;
  at: number;
}

/**
 * The same counting the store does, in memory, for a deployment with no store: so that asking a
 * model is never unbounded. It starts again with the server; the store's does not.
 */
export class MemoryUsage {
  readonly #counts = new Map<string, number>();
  #day = '';
  #roll(day: string): void {
    if (day !== this.#day) {
      this.#counts.clear();
      this.#day = day;
    }
  }
  count(use: { day: string; who: string }): { person: number; all: number } {
    this.#roll(use.day);
    let all = 0;
    for (const n of this.#counts.values()) all += n;
    return { person: this.#counts.get(use.who) ?? 0, all };
  }
  take(use: { day: string; who: string; perPerson: number; perDay: number }) {
    const { person, all } = this.count(use);
    if (person >= use.perPerson) return { ok: false as const, limit: 'person' as const };
    if (all >= use.perDay) return { ok: false as const, limit: 'all' as const };
    this.#counts.set(use.who, person + 1);
    return { ok: true as const };
  }
  giveBack(use: { day: string; who: string }): void {
    this.#roll(use.day);
    const n = this.#counts.get(use.who) ?? 0;
    if (n > 0) this.#counts.set(use.who, n - 1);
  }
}

export class SecondOpinions {
  readonly #live: Live;
  readonly #now: () => number;
  readonly #limits: SecondOpinionOptions['limits'];
  readonly #memory = new MemoryUsage();
  /** Opinions produced here, by the id each was issued: what "keep" may name. Oldest first. */
  readonly #held = new Map<string, Held>();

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

  /** Where the asks are counted: the store when there is one, else memory. Never nowhere. */
  #usage() {
    return this.#live.store?.usage ?? this.#memory;
  }

  #leftToday(actor: Pick<User, 'id'>): number | null {
    try {
      const use = this.#use(actor);
      const { person, all } = this.#usage().count(use);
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

    const usage = this.#usage();
    const use = this.#use(user);
    const taken = usage.take(use);
    if (!taken.ok) {
      throw new PlanRequestError(
        'second_opinion_limit',
        429,
        taken.limit === 'person'
          ? `You have asked for ${use.perPerson} second opinions today, which is as many as one person may here in a day. The count starts again at 00:00 UTC.`
          : `${use.perDay} second opinions have been asked for here today, which is as many as may be in a day. The count starts again at 00:00 UTC.`,
      );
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
      usage.giveBack(use);
      throw error;
    }
    if (result.status === 'failed') {
      // Counted and then did not happen.
      usage.giveBack(use);
      throw new PlanRequestError('second_opinion_failed', 502, result.reason);
    }
    const hash = planHash(stored.plan);
    const id = this.#hold({ who: user.id, sliceKey: slice.key, planHash: hash, opinion: result.opinion });
    return { id, opinion: result.opinion, planHash: hash, notices };
  }

  /** Holds an opinion for keeping, and lets go of what is too old or too many. */
  #hold(held: Omit<Held, 'at'>): string {
    const now = this.#now();
    for (const [id, one] of this.#held) if (now - one.at > OPINION_HELD_MS) this.#held.delete(id);
    const mine = [...this.#held].filter(([, one]) => one.who === held.who);
    for (const [id] of mine.slice(0, Math.max(0, mine.length - (MAX_OPINIONS_HELD_PER_PERSON - 1))))
      this.#held.delete(id);
    while (this.#held.size >= MAX_OPINIONS_HELD) {
      const oldest = this.#held.keys().next().value;
      if (oldest === undefined) break;
      this.#held.delete(oldest);
    }
    const id = randomUUID();
    this.#held.set(id, { ...held, at: now });
    return id;
  }

  /**
   * "Is it clear?", asked of the context pack by one model call, counted with the second opinions.
   * Gives the one line back. Writes nothing.
   */
  async packClear(deps: Deps, sliceKey: string, user: User): Promise<PackLine> {
    const agent = deps.agent;
    if (!agent) throw new PlanRequestError('second_opinion_no_model', 409, NO_MODEL);
    const pack = await readContextPack(deps, sliceKey);
    // What should not be given to an agent is not given to a model by this check either.
    if (pack.check.some((line) => line.id === 'should-have' && line.status === 'not met')) {
      throw new PlanRequestError(
        'pack_not_sent',
        409,
        'The pack was not sent to a model: "Should have this" is not met. Deal with what it names first. Giving the pack to an agent yourself is still yours to decide.',
      );
    }
    const usage = this.#usage();
    const use = this.#use(user);
    const taken = usage.take(use);
    if (!taken.ok) {
      throw new PlanRequestError(
        'second_opinion_limit',
        429,
        'As many questions have been put to the model about plans today as may be in a day. The count starts again at 00:00 UTC.',
      );
    }
    const line = await judgePackClear({ text: pack.text, agent });
    if (line.status === 'not checked') usage.giveBack(use);
    return line;
  }

  /**
   * Keeps an opinion as one note on the slice's ticket, in the name of the person who chose to.
   * What is kept is the opinion this server produced and still holds, named by the id it issued
   * to this person for this slice: never text a client sends. The plan and its approval are not
   * written.
   */
  async keep(
    deps: Deps,
    sliceKey: string,
    request: KeepSecondOpinion,
    user: User,
  ): Promise<SecondOpinionState> {
    const slice = await this.#sliceOrFail(deps, sliceKey);
    // With no model there is no opinion of a model to keep.
    if (!deps.agent) throw new PlanRequestError('second_opinion_no_model', 409, NO_MODEL);
    const writer = deps.trackerWriter;
    if (!writer) throw new PlanRequestError('writes_off', 409);
    const held = this.#held.get(request.id);
    if (
      !held ||
      held.who !== user.id ||
      held.sliceKey !== slice.key ||
      this.#now() - held.at > OPINION_HELD_MS
    ) {
      throw new PlanRequestError('second_opinion_not_held', 409, NOT_HELD);
    }
    const { stored } = await readStoredPlan(deps, slice);
    if (!stored) throw new PlanRequestError('no_plan', 409);
    if (planHash(stored.plan) !== held.planHash)
      throw new PlanRequestError('plan_changed', 409, PLAN_CHANGED);
    const kept = await writer.upsertNote(slice.key, {
      marker: SECOND_OPINION_MARKER,
      text: secondOpinionNote(held.opinion, held.planHash.slice(0, 12)),
      actor: user,
    });
    if (!kept) throw new PlanRequestError('slice_not_found', 404);
    this.#held.delete(request.id);
    deps.tracker.forgetNotes?.();
    return this.state(deps, sliceKey, user);
  }
}
