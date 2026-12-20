import { z } from 'zod';

/**
 * A person's own connection to GitHub, as only they may see it. The tokens are never in it. An admin
 * is told how many people have one, and nothing more.
 */
export const GithubConnectionResponseSchema = z.object({
  /** False unless the config file has a GitHub App for signing people in: nothing else here then means anything. */
  available: z.boolean(),
  connected: z.boolean(),
  /** The GitHub login connected, as GitHub names it. */
  login: z.string().max(200).nullable().default(null),
  /** True when GitHub has since refused the sign-in: it must be connected again. */
  needsReconnect: z.boolean().default(false),
  /** When the sign-in lapses if it is not renewed (an ISO time), or null when it does not lapse. */
  lapsesAt: z.string().max(40).nullable().default(null),
  /** True when it lapses within two weeks. */
  lapsesSoon: z.boolean().default(false),
  /** Why nobody can connect here, when sign-in is set up and that is so: no store, say. */
  unavailable: z.string().max(300).nullable().default(null),
  /** For admins only: how many people are connected. Null for anyone else. */
  connectedPeople: z.number().int().min(0).nullable().default(null),
});
export type GithubConnectionResponse = z.infer<typeof GithubConnectionResponseSchema>;

export const GITHUB_REFUSALS = {
  not_set_up: 'Connecting with GitHub is not set up here.',
  no_store: 'Nobody can connect here yet: the deployment has no store to keep a connection in.',
  store_unavailable: 'The store could not be used just now. Try again.',
  oauth_state: 'That sign-in did not start from here, was already used, or took too long. Start it again.',
  oauth_refused: 'GitHub did not complete the sign-in. Nothing was saved.',
  github_unavailable: 'GitHub could not be reached. Nothing was saved.',
  not_connected: 'You have no GitHub connection to remove.',
  connection_unreadable: 'Your GitHub connection could not be read. Connect again.',
  too_many_requests: 'Too many attempts in a short time: wait a minute and try again.',
  sign_in_lapsed: 'Your GitHub sign-in has ended. Connect again on the Connections page. Nothing was posted.',
} as const;
export type GithubRefusal = keyof typeof GITHUB_REFUSALS;
