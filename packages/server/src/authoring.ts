import type { Deps } from '@rangefinder-dev/compose';
import type { AuthoredResponse, AuthoringRefusedResponse, User } from '@rangefinder-dev/core';
import {
  type AuthoringRefusal,
  AuthoringRefusedError,
  checkOutcome,
  checkTitle,
  type PersonCredential,
  type TrackerAuthoring,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { type Moves, MovesRequestError } from './moves.js';

/**
 * Making a feature, and making, editing and deleting slices, from the app: the routes of
 * `app.ts` call this. It only validates, remembers a repeat and finds the person's own
 * credential (through `Moves`, whose bound on acts it shares); the Jira requests are the
 * adapter's. It is not there at all unless `tracker.authoring.enabled` made a `trackerAuthoring`.
 */

/** How long a repeat of the same client token by the same person is answered with the first answer. */
const REPEAT_WINDOW_MS = 60_000;
/** How many remembered answers are held at once: past this the oldest are dropped. */
const MAX_REMEMBERED = 5_000;

const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,49}-\d{1,12}$/;
// A feature's key is as the tracker has it (the sample's are bare words); the port finds it or it does not.
const FEATURE_KEY = /^[^\s\p{Cc}]{1,100}$/u;
const TokenSchema = z.string().min(1).max(100);
// Titles and outcomes are only known to be strings here: whether they will do is the port's own
// check (`checkTitle`, `checkOutcome`), made before any credential is looked for.
const CreateFeatureBody = z.strictObject({ title: z.string().max(5_000), clientToken: TokenSchema });
const CreateSliceBody = z.strictObject({
  title: z.string().max(5_000),
  outcome: z.string().max(5_000),
  clientToken: TokenSchema,
});
const UpdateSliceBody = z.strictObject({
  title: z.string().max(5_000).optional(),
  outcome: z.string().max(5_000).optional(),
});
const OrderSliceBody = z.union([
  z.strictObject({ key: z.string().max(100), before: z.string().max(100) }),
  z.strictObject({ key: z.string().max(100), after: z.string().max(100) }),
]);
const DeleteSliceBody = z.strictObject({ confirmKey: z.string().max(100) });

const STATUS: Record<AuthoringRefusal, 400 | 403 | 404 | 409 | 422 | 429> = {
  title_empty: 400,
  title_too_long: 400,
  title_not_one_line: 400,
  outcome_empty: 400,
  outcome_too_long: 400,
  outcome_not_one_line: 400,
  nothing_to_change: 400,
  confirm_mismatch: 400,
  bad_key: 400,
  feature_not_found: 404,
  not_a_feature: 409,
  not_found: 404,
  not_a_slice: 409,
  has_sub_tasks: 409,
  not_in_feature: 409,
  not_allowed: 403,
  missing_field: 422,
  rejected: 422,
  reconnect_needed: 409,
  busy: 429,
};

/** A refusal with its status and the body to send: a code and a sentence of our own. */
export class AuthoringRequestError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 422 | 429 | 502;
  readonly body: AuthoringRefusedResponse;
  constructor(status: AuthoringRequestError['status'], code: string, reason: string) {
    super(code);
    this.name = 'AuthoringRequestError';
    this.status = status;
    this.body = { error: code, code, reason };
  }
}

const notFound = () => new AuthoringRequestError(404, 'not_found', 'This is not switched on.');
const badRequest = () =>
  new AuthoringRequestError(400, 'bad_request', 'That was not what this takes. Nothing was changed.');

/** Whatever was refused, as the one error the app answers with. Nothing of the tracker's words is in it. */
function refusal(error: unknown): unknown {
  if (error instanceof AuthoringRefusedError) {
    return new AuthoringRequestError(STATUS[error.code], error.code, error.reason);
  }
  if (error instanceof MovesRequestError) {
    // Not connected, too many acts, Jira out of reach: a fixed phrase already, said the same way.
    const { error: code, message } = error.body as { error?: unknown; message?: unknown };
    if (typeof code === 'string' && typeof message === 'string') {
      const status =
        error.status === 404 || error.status === 400 ? 409 : error.status === 503 ? 502 : error.status;
      return new AuthoringRequestError(status, code, message);
    }
  }
  return error;
}

export interface AuthoringOptions {
  /** Milliseconds since the epoch, for tests that must not wait a minute. */
  now?: () => number;
}

interface Remembered {
  at: number;
  answer: Promise<AuthoredResponse>;
}

export class Authoring {
  readonly #moves: Moves;
  readonly #now: () => number;
  readonly #remembered = new Map<string, Remembered>();

  constructor(moves: Moves, options: AuthoringOptions = {}) {
    this.#moves = moves;
    this.#now = options.now ?? Date.now;
  }

  async createFeature(deps: Deps, user: User, body: unknown): Promise<AuthoredResponse> {
    const authoring = this.#authoring(deps);
    const sent = CreateFeatureBody.safeParse(body);
    if (!sent.success) throw badRequest();
    const title = this.#checked(() => checkTitle(sent.data.title));
    return this.#once(user, 'feature', sent.data.clientToken, () =>
      this.#moves.authoredAs(deps, user, async (as) => authoring.createFeature({ actor: user, as, title })),
    );
  }

  async createSlice(deps: Deps, user: User, featureKey: string, body: unknown): Promise<AuthoredResponse> {
    const authoring = this.#authoring(deps);
    const sent = CreateSliceBody.safeParse(body);
    if (!sent.success) throw badRequest();
    if (!FEATURE_KEY.test(featureKey)) throw refusal(new AuthoringRefusedError('bad_key'));
    const title = this.#checked(() => checkTitle(sent.data.title));
    const outcome = this.#checked(() => checkOutcome(sent.data.outcome));
    return this.#once(user, `slice:${featureKey}`, sent.data.clientToken, () =>
      this.#moves.authoredAs(deps, user, async (as) =>
        authoring.createSlice({ actor: user, as, featureKey, title, outcome }),
      ),
    );
  }

  async updateSlice(deps: Deps, user: User, key: string, body: unknown): Promise<AuthoredResponse> {
    const authoring = this.#authoring(deps);
    const sent = UpdateSliceBody.safeParse(body);
    if (!sent.success) throw badRequest();
    if (!ISSUE_KEY.test(key)) throw refusal(new AuthoringRefusedError('bad_key'));
    const { title: rawTitle, outcome: rawOutcome } = sent.data;
    if (rawTitle === undefined && rawOutcome === undefined) {
      throw refusal(new AuthoringRefusedError('nothing_to_change'));
    }
    const title = rawTitle === undefined ? undefined : this.#checked(() => checkTitle(rawTitle));
    const outcome = rawOutcome === undefined ? undefined : this.#checked(() => checkOutcome(rawOutcome));
    await this.#run(() =>
      this.#moves.authoredAs(deps, user, async (as: PersonCredential) =>
        authoring.updateSlice({
          actor: user,
          as,
          key,
          ...(title === undefined ? {} : { title }),
          ...(outcome === undefined ? {} : { outcome }),
        }),
      ),
    );
    return { key };
  }

  async deleteSlice(deps: Deps, user: User, key: string, body: unknown): Promise<AuthoredResponse> {
    const authoring = this.#authoring(deps);
    const sent = DeleteSliceBody.safeParse(body);
    if (!sent.success) throw badRequest();
    if (!ISSUE_KEY.test(key)) throw refusal(new AuthoringRefusedError('bad_key'));
    // The key typed must be this slice's, exactly: otherwise nothing is asked of anyone.
    if (sent.data.confirmKey !== key) throw refusal(new AuthoringRefusedError('confirm_mismatch'));
    await this.#run(() =>
      this.#moves.authoredAs(deps, user, async (as) =>
        authoring.deleteSlice({ actor: user, as, key, confirmKey: sent.data.confirmKey }),
      ),
    );
    return { key };
  }

  /**
   * Puts one slice of a feature just before or just after another slice of the same feature, in the
   * tracker's order, as the person (rank, counted against the same bound as a move). A slice of any
   * other feature, on either side, is refused in words before anything is asked of the tracker.
   */
  async orderSlice(deps: Deps, user: User, featureKey: string, body: unknown): Promise<AuthoredResponse> {
    this.#authoring(deps);
    const sent = OrderSliceBody.safeParse(body);
    if (!sent.success) throw badRequest();
    if (!FEATURE_KEY.test(featureKey)) throw refusal(new AuthoringRefusedError('bad_key'));
    const { key } = sent.data;
    const other = 'before' in sent.data ? sent.data.before : sent.data.after;
    if (!ISSUE_KEY.test(key) || !ISSUE_KEY.test(other)) throw refusal(new AuthoringRefusedError('bad_key'));
    if (key === other) throw badRequest();
    for (const each of [key, other]) {
      const slice = await deps.tracker.getSlice(each);
      if (!slice) throw refusal(new AuthoringRefusedError('not_found'));
      if (slice.featureKey !== featureKey) throw refusal(new AuthoringRefusedError('not_in_feature'));
    }
    const where = 'before' in sent.data ? { before: other } : { after: other };
    await this.#run(() => this.#moves.rank(deps, user, key, where));
    return { key };
  }

  #authoring(deps: Deps): TrackerAuthoring {
    if (!deps.trackerAuthoring) throw notFound();
    return deps.trackerAuthoring;
  }

  #checked<T>(check: () => T): T {
    try {
      return check();
    } catch (error) {
      throw refusal(error);
    }
  }

  async #run<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw refusal(error);
    }
  }

  /**
   * One act for each client token, for each person and thing made, within a minute: a repeat gets
   * the first answer and asks nothing of the tracker. Held as the pending answer, so that two
   * submits at once also make one. An act that was refused is forgotten, so that it may be tried again.
   */
  #once(
    user: User,
    what: string,
    token: string,
    make: () => Promise<AuthoredResponse>,
  ): Promise<AuthoredResponse> {
    const now = this.#now();
    for (const [held, entry] of this.#remembered) {
      if (now - entry.at >= REPEAT_WINDOW_MS) this.#remembered.delete(held);
    }
    const id = JSON.stringify([user.id, what, token]);
    const held = this.#remembered.get(id);
    if (held) return held.answer;
    const answer = this.#run(make);
    this.#remembered.set(id, { at: now, answer });
    if (this.#remembered.size > MAX_REMEMBERED) {
      const oldest = this.#remembered.keys().next().value;
      if (oldest !== undefined) this.#remembered.delete(oldest);
    }
    answer.catch(() => {
      if (this.#remembered.get(id)?.answer === answer) this.#remembered.delete(id);
    });
    return answer;
  }
}
