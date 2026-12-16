import { createHash } from 'node:crypto';
import type { GroupMemberOutcome, IssueNow, MoveChoice, MoveRefusal, Stage } from '@rangefinder-dev/core';
import { z } from 'zod';

/**
 * `tracker.moves`: whether signed-in people may move work from the boards, each with their own
 * account in the tracker. Only ever set in the config file. Left out, or with `enabled` false,
 * nothing can be moved and nothing on any page says otherwise.
 */
export const TrackerMovesConfigSchema = z.strictObject({
  enabled: z.boolean().default(false),
  /**
   * Let a person connect a tracker account whose email address is not the one they signed in
   * with. Off, the two must be the same but for ASCII letter case.
   */
  allowOtherAccountEmail: z.boolean().default(false),
  /**
   * For one person on their own machine (local identity) only: move with the account the config
   * already names for the tracker, with nothing to connect.
   */
  useConfiguredAccount: z.boolean().default(false),
  /** The most moves, and checks of a connection, one person may make in a minute. */
  perMinute: z.number().int().min(1).max(600).default(60),
  /**
   * Let a person connect with Atlassian's own sign-in (OAuth 2.0, 3LO) instead of pasting an API
   * token. The app is registered by whoever runs the deployment (docs/oauth.md).
   */
  oauth: z
    .strictObject({
      /** Not a secret. */
      clientId: z.string().min(1).max(200),
      /** The NAME of the environment variable that holds the client secret, never the secret. */
      clientSecretEnv: z.string().regex(/^[A-Z_][A-Z0-9_]*$/),
      /**
       * The site's id. Left out, it is read from the site `tracker.baseUrl` names (its public
       * /_edge/tenant_info), so it is still the operator's site and never what a grant says. Written
       * here, it is used as it is: for a site that does not answer that.
       */
      cloudId: z
        .string()
        .regex(/^[A-Za-z0-9-]{8,100}$/)
        .optional(),
      /**
       * Exactly the callback the app was registered with: an https origin, or http://localhost for one
       * person's own machine, then /api/connection/oauth/callback. Left out, it is `server.publicUrl`
       * with that path.
       */
      redirectUri: z
        .string()
        .regex(
          /^(?:https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?|http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?)\/api\/connection\/oauth\/callback$/,
        )
        .optional(),
      /**
       * Scopes asked for besides the four every connection needs. Jira Software's rank route takes
       * granular scopes of its own, so ask for them here only where rank is used.
       */
      extraScopes: z
        .array(z.string().regex(/^[a-z:_-]{3,80}$/))
        .max(20)
        .default([]),
    })
    .optional(),
});
export type TrackerMovesConfig = z.infer<typeof TrackerMovesConfigSchema>;

/**
 * How one person's requests to the tracker are authorised. The moves ask this for each request
 * and know nothing of what is behind it: a pasted API token today, and an OAuth grant later (whose
 * access token is refreshed inside `authorization`), without the moves changing.
 *
 * What it returns is a secret: it goes into one request header and nowhere else.
 */
/** The marker of a gate note a person wrote themselves, apart from the gate log Rangefinder keeps. */
export const PERSON_GATE_MARKER = 'gate-comment';

/** What Atlassian gave for a code or a refresh token. Secrets: held only by the code that keeps them. */
export interface OAuthGrant {
  accessToken: string;
  refreshToken: string;
  expiresInSeconds: number;
}

/** Atlassian refused the code or the refresh token: the grant is over, or was never good. */
export class OAuthRefusedError extends Error {
  constructor() {
    super('The grant was not accepted');
    this.name = 'OAuthRefusedError';
  }
}

/**
 * Connecting with Atlassian's own sign-in. Everything fixed (the client, the secret, the callback,
 * the scopes, the two hosts) is the implementation's, from the config file; nothing here takes an
 * address. Rejects with OAuthRefusedError when Atlassian refuses a code or refresh token, and with
 * PortUnavailableError('tracker') when Atlassian cannot be reached or fails.
 */
export interface AtlassianOAuth {
  /** Where to send the browser. `state` is the caller's own, one use. */
  authorizeUrl(state: string): string;
  exchange(code: string): Promise<OAuthGrant>;
  refresh(refreshToken: string): Promise<OAuthGrant>;
  /** The ids of the sites the access token covers. */
  sites(accessToken: string): Promise<string[]>;
  /**
   * The id of the one site this deployment uses: the config's, or the configured site's own answer,
   * asked once and kept. Rejects with PortUnavailableError('tracker') when it cannot be found out.
   */
  cloudId(): Promise<string>;
}

export interface PersonCredential {
  /** The value of the Authorization header for one request. Asked afresh for every request. */
  authorization(): Promise<string>;
}

/** The tracker's account behind a credential, as the tracker itself names it. */
export interface TrackerAccount {
  accountId: string;
  displayName: string;
  /** Null when the tracker does not say (an account that hides its address). */
  email: string | null;
}

/**
 * One ticket of a slice shown from several stories, as a move found it or left it. Everything in
 * it is the adapter's own: a key it resolved itself, fixed words, and labels it worked out.
 */
export interface MoveMember {
  key: string;
  platform: string | null;
  /** Its own title as the tracker gave it, as one bounded line: only ever shown as text. */
  title: string | null;
  /** The site's own name for the status it was in when read. */
  status: string | null;
  /** Where it stood when read as the person. Null when it could not be read or has no stage. */
  from: Stage | null;
  to: Stage;
  outcome: GroupMemberOutcome;
  reason: MoveRefusal | null;
  /** A few safe words on why, such as "Jira answered 403". */
  why: string | null;
  /** What was written to this ticket, in a sentence of our own. Empty when nothing was. */
  written: string;
  url: string | null;
  choices: MoveChoice[];
  labels: { add: string[]; remove: string[] } | null;
}

/**
 * What stands for exactly one list of changes: which tickets, from where to where, by which
 * transition, with which labels. A person confirms a list; the request that follows carries this,
 * and is refused when the list worked out afresh is no longer the same. It guards against
 * staleness, not against the person, who could always confirm the new list.
 */
export function groupPlanDigest(
  members: ReadonlyArray<{
    key: string;
    from: Stage | null;
    to: Stage;
    outcome: GroupMemberOutcome;
    transitionId: string | null;
    labels: { add: readonly string[]; remove: readonly string[] } | null;
  }>,
): string {
  const lines = members.map((member) => [
    member.key,
    member.from,
    member.to,
    member.outcome,
    member.transitionId,
    [...(member.labels?.add ?? [])],
    [...(member.labels?.remove ?? [])],
  ]);
  return createHash('sha256').update(JSON.stringify(lines)).digest('hex');
}

/**
 * A bound on how many requests one person's acts may make of the tracker, kept by whoever calls a
 * move. `take` says whether that many more may be made now, and counts them when they may.
 */
export interface CallBudget {
  take(calls: number): boolean;
  /** So many that were taken were not made after all: they are not counted against the person. */
  giveBack?(calls: number): void;
}

/**
 * How many times in a minute, for everyone together, the stories may be read afresh from the
 * tracker to know which of them a slice is: a tenth of `tracker.moves.perMinute`, and never
 * fewer than six. Such a reading is made with the configured account and is what the boards
 * share, so it is bounded for the deployment as a whole, not for each person.
 */
export function freshReadingsPerMinute(moves: { perMinute: number } | undefined): number {
  return Math.max(6, Math.floor((moves?.perMinute ?? 60) / 10));
}

/**
 * A move that was not made, for a reason a person can act on. Only ever a word from the fixed
 * list, with a few safe additions: the tracker's own words are never carried.
 */
export class MoveRefusedError extends Error {
  readonly code: MoveRefusal;
  /** The issue in the tracker, when the person is best sent there. */
  readonly url: string | null;
  readonly choices: MoveChoice[];
  /** A few safe words of our own on why, such as "Jira answered 403". */
  readonly why: string | null;
  /** For `move_partial`: exactly what was done and what was not, in our own words. */
  readonly partial: { done: string; notDone: string } | null;
  /** For `confirm_labels`: exactly the labels the move would add and take off. */
  readonly labels: { add: string[]; remove: string[] } | null;
  /** True when the tracker had already accepted a write before this was thrown, or may have. */
  readonly wrote: boolean;
  /** For a slice shown from several stories: every ticket, with what would become or became of it. */
  readonly members: MoveMember[];
  /** For `owning_team_taken`: which team has the slice, and who set it and when, as the tracker says. */
  readonly taken: { team: string; by: string | null; at: string | null } | null;
  /** For `confirm_group`: what stands for the list in `members`. */
  readonly plan: string | null;
  constructor(
    code: MoveRefusal,
    detail: {
      url?: string | null;
      choices?: MoveChoice[];
      why?: string | null;
      partial?: { done: string; notDone: string };
      labels?: { add: string[]; remove: string[] };
      wrote?: boolean;
      members?: MoveMember[];
      plan?: string | null;
      taken?: { team: string; by: string | null; at: string | null };
    } = {},
  ) {
    super(code);
    this.name = 'MoveRefusedError';
    this.code = code;
    this.url = detail.url ?? null;
    this.choices = detail.choices ?? [];
    this.why = detail.why ?? null;
    this.partial = detail.partial ?? null;
    this.labels = detail.labels ?? null;
    this.wrote = detail.wrote === true;
    this.members = detail.members ?? [];
    this.plan = detail.plan ?? null;
    this.taken = detail.taken ?? null;
  }
}

/**
 * A move the tracker accepted. `now` is the issue read again as the person; null when the change
 * was made and the issue could not then be read back. That is still a move that was made: it is
 * never turned into a refusal. `written` says what was written, in a sentence of our own.
 */
export interface MoveDone {
  now: IssueNow | null;
  written: string;
  /** For a slice shown from several stories: every ticket, moved or already there. */
  members?: MoveMember[];
}

/**
 * The claim of a slice: the signed-in person's explicit act of taking it for a team. It is made with
 * their own connection and names the owning team and the slice owner. It is never made by itself.
 */
export interface ClaimOf {
  /** The team that takes the slice. */
  team: string;
  /** The person who owns it from here, as the person is named in Rangefinder. */
  owner: string;
}

/** What a move to a stage is asked with. */
export interface MoveTo {
  stage: Stage;
  /**
   * Set only by a claim, a move from Committed to Specifying that also sets the owning team and
   * names the slice owner, in the same act. Another team's setting is never written over: it is
   * an `owning_team_taken` refusal, said before anything is written. The writes are made after
   * every question of the move (the list of stories, the labels) is answered, and before the status
   * changes.
   */
  claim?: ClaimOf;
  /** The person's choice when the workflow offers several ways, for one issue moved on its own. */
  transitionId?: string;
  /**
   * The person has been shown which labels the move changes and said to go ahead. Without it, a
   * move of one issue that would change a label is a `confirm_labels` refusal naming them.
   */
  confirmLabels?: boolean;
  /**
   * For a slice shown from several stories: the person's choice of transition for each story
   * whose workflow offers several, by the story's key. A key that is not one of the slice's
   * stories, as the tracker finds them, is refused.
   */
  transitions?: Readonly<Record<string, string>>;
  /**
   * For a slice shown from several stories: the keys of the tickets the person was shown and
   * confirmed. They are only ever compared with what the tracker finds afresh; nothing is moved
   * because it is named here. Without them, or when they differ, the move is a `confirm_group`
   * refusal that lists what would change.
   */
  confirmMembers?: readonly string[];
  /** With `confirmMembers`: what stood for the list the person confirmed (`plan` of the refusal). */
  confirmPlan?: string;
  /**
   * Nothing is to be written: the move is asked for only to know what it would come to. Every
   * check is made and every question asked as without it (the list to confirm, the labels, the
   * ways the workflow offers, each refusal); where the move would then be made, it is a
   * `comment_needed` refusal in its place, with nothing written. For a move that breaks a gate
   * and has no comment yet.
   */
  hold?: boolean;
}

/**
 * The three things a person may change in the tracker from a board, each for one issue and each
 * as that person: where it stands in the workflow, where it stands in the order of priority, and
 * a defect's priority. And the comment that goes with a move that broke a gate.
 *
 * It is a port of its own, apart from `Tracker` and `TrackerWriter`: nothing here is ever called
 * but from a request a signed-in person made for one named issue, and every method takes that
 * person's credential. An implementation holds no credential of its own.
 *
 * Every method rejects with MoveRefusedError when the move cannot be made as asked, and with
 * PortUnavailableError('tracker') when the tracker cannot be reached or fails. Once the tracker
 * has accepted the write a method resolves, whatever becomes of reading the issue back.
 */
export interface TrackerMoves {
  /** Null unless `tracker.moves.oauth` is in the config file. */
  readonly oauth: AtlassianOAuth | null;
  /**
   * A token a person pasted, with the address of the account it belongs to, as a credential: how
   * such a token is sent is the tracker's own business. Nothing is asked of the tracker by this.
   */
  tokenCredential(account: { email: string; token: string }): PersonCredential;
  /** The account the credential acts as. Rejects with MoveRefusedError('reconnect_needed') when the tracker refuses it. */
  whoAmI(as: PersonCredential): Promise<TrackerAccount>;
  /**
   * Moves the issue to a stage, by one of the workflow's own transitions (and, for a stage said
   * by a label, the label). `transitionId` is the person's choice when the workflow offers
   * several; without it, several is a `choose_transition` refusal that lists them.
   *
   * A slice shown from several stories moves all of them together: none is changed unless every
   * one can make the move, the list of what will change must have been confirmed, and the stories
   * are whatever the tracker's grouping says at that moment, never what a caller names.
   */
  moveToStage(key: string, to: MoveTo, as: PersonCredential, budget?: CallBudget): Promise<MoveDone>;
  /**
   * Puts the issue just before, or just after, another in the tracker's order of priority. Slices
   * only. A slice shown from several stories is put there as one block, all its stories together.
   */
  rank(
    key: string,
    where: { before: string } | { after: string },
    as: PersonCredential,
    budget?: CallBudget,
  ): Promise<MoveDone>;
  /** The priorities the tracker allows this person to give this defect, and the one it has. */
  priorities(key: string, as: PersonCredential): Promise<{ current: string | null; allowed: string[] }>;
  /** Sets a defect's priority to one of those `priorities` lists. */
  setPriority(key: string, priority: string, as: PersonCredential): Promise<MoveDone>;
  /**
   * Adds a comment to the issue, as the person: their own words on why a move of theirs broke a
   * gate, written beside that move. Plain text, one paragraph for each line. Never called but
   * from the request that made the move.
   */
  addComment(key: string, text: string, as: PersonCredential): Promise<void>;
  /**
   * Adds the person's own gate note to the issue: the lines the slice's gate log gains for a move
   * of theirs that broke a gate. Written as the person, as a note of its own that is only ever
   * added, never read and written back, so no other account's credential is needed for it.
   * `Tracker.personGateNotes` reads such notes back.
   */
  addGateNote(key: string, text: string, as: PersonCredential): Promise<void>;
}
