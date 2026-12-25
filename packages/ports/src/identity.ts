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
  ): Promise<SignInStep | { failed: SignInFailure; setCookies: string[] }>;
  /** Cookies that end the session here. It does not sign the person out at the provider. */
  end(): string[];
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
  | 'this account is not allowed in';
