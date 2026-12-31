import type { User } from '@rangefinder-dev/core';

export interface IdentityRequest {
  /** Header names are lower-case. */
  headers: Record<string, string | undefined>;
  remoteAddress: string;
}

/** Who is making this request. Null means nobody we can vouch for. */
export interface Identity {
  identify(request: IdentityRequest): Promise<User | null>;
}

/** What a browser is sent to after a step of signing in, and the cookies to set on the way. */
export interface SignInStep {
  redirectTo: string;
  /** Whole `Set-Cookie` header values. */
  setCookies: string[];
}

/**
 * For an identity that signs people in itself (rather than a proxy in front doing it). The server
 * offers it at `/auth/login`, `/auth/callback` and `/auth/logout`, none of which need a person.
 */
export interface SignIn {
  /** Where to send a browser that is not signed in. `returnTo` is a path on this site, or nothing. */
  begin(returnTo: string | undefined): Promise<SignInStep>;
  /** The browser is back from the provider. Returns a fixed reason when nobody is signed in. */
  finish(
    query: { code?: string | undefined; state?: string | undefined; error?: string | undefined },
    cookieHeader: string | undefined,
    /** What the request itself says, for the record of the session. Never used to decide who is let in. */
    context?: { userAgent?: string | undefined },
  ): Promise<SignInStep | { failed: SignInFailure; setCookies: string[] }>;
  /**
   * Cookies that end the session here. It does not sign the person out at the provider. Given the
   * request's cookies, it also ends the session's record on the server, where there is one.
   */
  end(cookieHeader?: string): string[];
  /**
   * The value of this request's session cookie (never shown to anyone, and kept nowhere but as a
   * hash), or null when the sign-in keeps no sessions on the server or there is none. The server
   * turns it into the id that lists and revocations go by.
   */
  currentSession?(cookieHeader: string | undefined): string | null;
  /**
   * The address of a person who is signed in here but not let in (not a member), from the request's
   * cookie, or null. It is their own address, read from their own session: it says nothing of anyone else.
   */
  declined?(cookieHeader: string | undefined): string | null;
}

export type SignInFailure =
  | 'sign-in was not started here, took too long, or was used twice'
  | 'the provider refused the sign-in'
  | 'the provider could not be reached'
  | 'the provider sent something we would not accept'
  | 'this account is not allowed in'
  | 'the sign-in could not be recorded on the server'
  | 'this sign-in needs a second factor, and the provider did not say that one was used'
  | 'this sign-in needs a second factor, and what the provider said was not one that is accepted';

/** What a sign-in that keeps sessions on the server asks of that record. The store's `sessions` is one. */
export interface SessionRegistry {
  start(session: {
    sid: string;
    who: string;
    email: string;
    name: string;
    at: string;
    expiresAt: string;
    authTime?: string | null;
    mfa?: boolean | null;
    agent?: string | null;
  }): string;
  check(
    sid: string,
    limits: { absoluteMs: number; idleMs: number },
    now: Date,
  ): 'ok' | 'unknown' | 'revoked' | 'expired' | 'idle';
  end(sid: string, now: Date): boolean;
}

/** How long a session lasts and how long it may sit unused. Asked afresh each time, so a change applies at once. */
export interface SessionPolicy {
  /** From when the person signed in. */
  hours: number;
  /** Unused for this long ends it. 0: no idle limit. */
  idleMinutes: number;
}

/** Sessions kept on the server, for a sign-in that is given them (docs/design/identity-sessions-audit.md). */
export interface SessionHooks {
  registry: SessionRegistry;
  policy(): SessionPolicy;
  /** Whether this person may sign in at all (false: deactivated). Asked at sign-in and on every request. */
  admit(email: string): boolean;
}
