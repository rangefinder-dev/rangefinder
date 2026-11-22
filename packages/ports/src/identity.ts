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
