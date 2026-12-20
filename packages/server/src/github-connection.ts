import { randomBytes } from 'node:crypto';
import { type Deps, isAdmin, type Live } from '@rangefinder-dev/compose';
import {
  GITHUB_REFUSALS,
  type GithubConnectionResponse,
  type GithubRefusal,
  type User,
} from '@rangefinder-dev/core';
import {
  type GithubGrant,
  type GithubUserAuth,
  OAuthRefusedError,
  PortUnavailableError,
  type SourceControl,
} from '@rangefinder-dev/ports';
import { type Store, StoreError, VaultError } from '@rangefinder-dev/store';
import { z } from 'zod';

const PURPOSE = 'person-github' as const;
const WINDOW_MS = 60_000;
/** How many sign-in starts, callbacks and tests one person may make in a minute. */
const PER_MINUTE = 6;
/** How long a sign-in has to come back: ten minutes. */
const FLOW_MS = 600_000;
const MAX_FLOWS = 1000;
const MAX_COUNTED = 10_000;
/** A token with less than this left is renewed before it is used. */
const REFRESH_BEFORE_MS = 60_000;
/** The page warns from this long before a sign-in lapses. */
const LAPSE_WARNING_MS = 14 * 86_400_000;
/** What GitHub's authorisation code may look like: one line of URL-safe characters. */
const CODE = /^[A-Za-z0-9._~-]{1,2000}$/;

const STATUS: Record<GithubRefusal, 400 | 404 | 409 | 429 | 502 | 503> = {
  not_set_up: 404,
  no_store: 409,
  store_unavailable: 503,
  oauth_state: 400,
  oauth_refused: 400,
  github_unavailable: 502,
  not_connected: 409,
  connection_unreadable: 409,
  too_many_requests: 429,
  sign_in_lapsed: 409,
};

/** A refusal with its status and the body to send: a word and its fixed phrase, and nothing of GitHub's. */
export class GithubRequestError extends Error {
  readonly status: 400 | 404 | 409 | 429 | 502 | 503;
  readonly body: { error: GithubRefusal; message: string };
  constructor(code: GithubRefusal) {
    super(code);
    this.name = 'GithubRequestError';
    this.status = STATUS[code];
    this.body = { error: code, message: GITHUB_REFUSALS[code] };
  }
}

/** The row kept for a person: sealed in the store, and never sent to any page. */
const KeptSchema = z.object({
  v: z.literal(1),
  accessToken: z.string().min(1).max(20_000),
  /** Null when the token does not expire. */
  accessTokenExpiresAt: z.number().nullable(),
  refreshToken: z.string().min(1).max(20_000).nullable(),
  refreshTokenExpiresAt: z.number().nullable(),
  login: z.string().min(1).max(200),
  accountId: z.string().min(1).max(40),
});
type Kept = z.infer<typeof KeptSchema>;

type Held = { state: 'none' } | { state: 'unreadable' } | { state: 'kept'; kept: Kept; refused: boolean };

const actor = (user: User) => ({ name: user.name, email: user.email });

export interface GithubConnectionOptions {
  now?: () => number;
  logError?: (error: unknown) => void;
}

/**
 * Each person's own sign-in through GitHub. Nothing here writes to GitHub: it only keeps, renews and
 * checks the person's token. What is done with the token is the caller's act, as that person.
 */
export class GithubConnections {
  readonly #live: Live;
  readonly #now: () => number;
  readonly #logError: (error: unknown) => void;
  readonly #asked = new Map<string, number[]>();
  /** Sign-ins begun and not yet come back, by their `state`. In memory only, never stored. */
  readonly #flows = new Map<string, { userId: string; at: number }>();
  /** One renewal at a time for one person: a refresh token is used once. */
  readonly #refreshing = new Map<string, Promise<string>>();

  constructor(live: Live, options: GithubConnectionOptions = {}) {
    this.#live = live;
    this.#now = options.now ?? Date.now;
    this.#logError = options.logError ?? (() => undefined);
  }

  /** The person's own connection. An admin is told how many people have one. */
  connection(deps: Deps, user: User): GithubConnectionResponse {
    const off: GithubConnectionResponse = {
      available: false,
      connected: false,
      login: null,
      needsReconnect: false,
      lapsesAt: null,
      lapsesSoon: false,
      unavailable: null,
      connectedPeople: null,
    };
    if (!deps.githubUserAuth) return off;
    const store = this.#live.store;
    let people: number | null = null;
    if (store && isAdmin(this.#live.file, user)) {
      try {
        people = store.people.count(PURPOSE);
      } catch {
        people = null;
      }
    }
    const base = { ...off, available: true, connectedPeople: people };
    const held = this.#held(user);
    if (held.state === 'kept') {
      const lapsing = held.refused ? null : held.kept.refreshTokenExpiresAt;
      return {
        ...base,
        connected: !held.refused,
        login: held.kept.login,
        needsReconnect: held.refused,
        lapsesAt: lapsing === null ? null : new Date(lapsing).toISOString(),
        lapsesSoon: lapsing !== null && lapsing - this.#now() < LAPSE_WARNING_MS,
      };
    }
    if (held.state === 'unreadable') return { ...base, needsReconnect: true };
    return { ...base, unavailable: store ? null : GITHUB_REFUSALS.no_store };
  }

  /** Where to send the browser: GitHub's page, with a `state` good for this person, once. */
  start(deps: Deps, user: User): { redirect: string } {
    const auth = this.#auth(deps);
    this.#store();
    this.#count(user);
    const now = this.#now();
    for (const [state, flow] of this.#flows) if (now - flow.at > FLOW_MS) this.#flows.delete(state);
    if (this.#flows.size >= MAX_FLOWS) {
      const oldest = this.#flows.keys().next().value;
      if (oldest !== undefined) this.#flows.delete(oldest);
    }
    const state = randomBytes(24).toString('base64url');
    this.#flows.set(state, { userId: user.id, at: now });
    return { redirect: auth.authorizeUrl(state) };
  }

  /**
   * Where GitHub sends the browser back. Reached by a navigation, so `state` stands in for the
   * cross-site rule: it must have been issued to this same signed-in person, once, lately.
   */
  async callback(deps: Deps, user: User, query: { code?: string; state?: string }): Promise<void> {
    const auth = this.#auth(deps);
    const store = this.#store();
    const flow = typeof query.state === 'string' ? this.#flows.get(query.state) : undefined;
    // Used up whatever follows: a state is good for one callback.
    if (typeof query.state === 'string') this.#flows.delete(query.state);
    if (!flow || flow.userId !== user.id || this.#now() - flow.at > FLOW_MS) {
      throw new GithubRequestError('oauth_state');
    }
    if (typeof query.code !== 'string' || !CODE.test(query.code))
      throw new GithubRequestError('oauth_refused');
    this.#count(user);
    let grant: GithubGrant;
    let account: Awaited<ReturnType<GithubUserAuth['whoAmI']>>;
    try {
      grant = await auth.exchange(query.code);
      account = await auth.whoAmI(grant.accessToken);
    } catch (error) {
      throw this.#gone(error);
    }
    this.#keep(store, user, this.#rowOf(grant, account.login, account.id));
  }

  /** Asks GitHub whose the token is. A refusal is remembered, so the page says to connect again. */
  async test(deps: Deps, user: User): Promise<GithubConnectionResponse> {
    this.#auth(deps);
    this.#count(user);
    const held = this.#held(user);
    if (held.state === 'unreadable') throw new GithubRequestError('connection_unreadable');
    if (held.state !== 'kept') throw new GithubRequestError('not_connected');
    try {
      const token = await this.accessToken(deps, user);
      await this.#auth(deps).whoAmI(token);
      this.#mark(user, false);
    } catch (error) {
      if (error instanceof OAuthRefusedError) {
        this.#mark(user, true);
      } else {
        throw this.#gone(error);
      }
    }
    return this.connection(deps, user);
  }

  /** Removes the person's own connection. There is no way to name anyone else's. */
  disconnect(deps: Deps, user: User): GithubConnectionResponse {
    this.#auth(deps);
    const store = this.#store();
    if (!this.#guarded(() => store.people.delete(user.id, PURPOSE, actor(user)))) {
      throw new GithubRequestError('not_connected');
    }
    return this.connection(deps, user);
  }

  /**
   * The person's access token, renewed first when it has under a minute left. A refresh token is
   * used once: one renewal at a time for one person, and the new row is written before the new token
   * is used. Rejects with OAuthRefusedError when GitHub says the sign-in is over (and marks it),
   * and with GithubRequestError('not_connected') when there is none.
   */
  accessToken(deps: Deps, user: User): Promise<string> {
    const running = this.#refreshing.get(user.id);
    if (running) return running;
    const work = this.#openAccessToken(deps, user).finally(() => this.#refreshing.delete(user.id));
    this.#refreshing.set(user.id, work);
    return work;
  }

  /**
   * The deployment's source control acting as this person, when they have connected their GitHub: what
   * is posted through it is posted as them, with their own token. Null when they have not (or no GitHub
   * sign-in is set up, or the source control has no person to be): the deployment's account is used as
   * before. A sign-in that has ended is not quietly replaced by the shared account: the write is refused,
   * so that a comment is never left under a name the person did not mean.
   */
  async sourceControlFor(deps: Deps, user: User): Promise<SourceControl | null> {
    const source = deps.sourceControl;
    if (!source?.actingAs || !deps.githubUserAuth) return null;
    const held = this.#held(user);
    if (held.state === 'none') return null;
    if (held.state === 'unreadable') throw new GithubRequestError('connection_unreadable');
    let token: string;
    try {
      token = await this.accessToken(deps, user);
    } catch (error) {
      if (error instanceof OAuthRefusedError) throw new GithubRequestError('sign_in_lapsed');
      throw this.#gone(error);
    }
    return source.actingAs({ token, login: held.kept.login });
  }

  async #openAccessToken(deps: Deps, user: User): Promise<string> {
    const held = this.#held(user);
    if (held.state === 'unreadable') throw new GithubRequestError('connection_unreadable');
    if (held.state !== 'kept') throw new GithubRequestError('not_connected');
    if (held.refused) throw new OAuthRefusedError();
    const kept = held.kept;
    if (kept.accessTokenExpiresAt === null || kept.accessTokenExpiresAt - this.#now() > REFRESH_BEFORE_MS) {
      return kept.accessToken;
    }
    const auth = this.#auth(deps);
    const store = this.#store();
    if (kept.refreshToken === null) {
      this.#mark(user, true);
      throw new OAuthRefusedError();
    }
    let grant: GithubGrant;
    try {
      grant = await auth.refresh(kept.refreshToken);
    } catch (error) {
      // GitHub says the sign-in is over: remembered, so the page says to connect again. Anything
      // else (GitHub is down) is not the sign-in's fault: nothing is marked or thrown away.
      if (error instanceof OAuthRefusedError) this.#mark(user, true);
      throw error;
    }
    const next = this.#rowOf(grant, kept.login, kept.accountId);
    this.#keep(store, user, next);
    return next.accessToken;
  }

  #rowOf(grant: GithubGrant, login: string, accountId: string): Kept {
    const now = this.#now();
    return {
      v: 1,
      accessToken: grant.accessToken,
      accessTokenExpiresAt: grant.expiresInSeconds === null ? null : now + grant.expiresInSeconds * 1000,
      refreshToken: grant.refreshToken,
      refreshTokenExpiresAt:
        grant.refreshToken === null || grant.refreshTokenExpiresInSeconds === null
          ? null
          : now + grant.refreshTokenExpiresInSeconds * 1000,
      login: login.slice(0, 200),
      accountId: accountId.slice(0, 40),
    };
  }

  #keep(store: Store, user: User, row: Kept): void {
    this.#guarded(() => store.people.set(user.id, PURPOSE, JSON.stringify(row), actor(user)));
  }

  #mark(user: User, refused: boolean): void {
    const store = this.#live.store;
    if (store) this.#guarded(() => store.people.mark(user.id, PURPOSE, refused));
  }

  /** What went wrong in a call to GitHub, as a word of ours. Never GitHub's own text. */
  #gone(error: unknown): unknown {
    if (error instanceof GithubRequestError) return error;
    if (error instanceof OAuthRefusedError) return new GithubRequestError('oauth_refused');
    if (error instanceof PortUnavailableError) {
      this.#logError(error);
      return new GithubRequestError('github_unavailable');
    }
    return error;
  }

  #held(user: User): Held {
    const store = this.#live.store;
    if (!store) return { state: 'none' };
    try {
      const raw = store.people.reveal(user.id, PURPOSE);
      if (raw === null) return { state: 'none' };
      const parsed = KeptSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) return { state: 'unreadable' };
      return {
        state: 'kept',
        kept: parsed.data,
        refused: store.people.status(user.id, PURPOSE)?.refused === true,
      };
    } catch {
      return { state: 'unreadable' };
    }
  }

  #auth(deps: Deps): GithubUserAuth {
    if (!deps.githubUserAuth) throw new GithubRequestError('not_set_up');
    return deps.githubUserAuth;
  }

  #store(): Store {
    const store = this.#live.store;
    if (!store) throw new GithubRequestError('no_store');
    return store;
  }

  #guarded<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      if (error instanceof StoreError || error instanceof VaultError) {
        throw new GithubRequestError('store_unavailable');
      }
      throw error;
    }
  }

  #count(user: User): void {
    const now = this.#now();
    const recent = (this.#asked.get(user.id) ?? []).filter((at) => now - at < WINDOW_MS);
    if (recent.length >= PER_MINUTE) {
      this.#asked.set(user.id, recent);
      throw new GithubRequestError('too_many_requests');
    }
    recent.push(now);
    this.#asked.delete(user.id);
    this.#asked.set(user.id, recent);
    if (this.#asked.size > MAX_COUNTED) {
      const oldest = this.#asked.keys().next().value;
      if (oldest !== undefined) this.#asked.delete(oldest);
    }
  }
}
