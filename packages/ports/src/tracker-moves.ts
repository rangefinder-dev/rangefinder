import type { IssueNow, MoveChoice, MoveRefusal, Stage } from '@rangefinder-dev/core';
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
});
export type TrackerMovesConfig = z.infer<typeof TrackerMovesConfigSchema>;

/**
 * How one person's requests to the tracker are authorised. The moves ask this for each request
 * and know nothing of what is behind it: a pasted API token today, and an OAuth grant later (whose
 * access token is refreshed inside `authorization`), without the moves changing.
 *
 * What it returns is a secret: it goes into one request header and nowhere else.
 */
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
  /** True when the tracker had already accepted a write before this was thrown. */
  readonly wrote: boolean;
  constructor(
    code: MoveRefusal,
    detail: {
      url?: string | null;
      choices?: MoveChoice[];
      why?: string | null;
      partial?: { done: string; notDone: string };
      labels?: { add: string[]; remove: string[] };
      wrote?: boolean;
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
}

/**
 * The three things a person may change in the tracker from a board, each for one issue and each
 * as that person: where it stands in the workflow, where it stands in the order of priority, and
 * a defect's priority.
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
   */
  moveToStage(
    key: string,
    /**
     * `confirmLabels`: the person has been shown which labels the move changes and said to go
     * ahead. Without it, a move that would change a label is a `confirm_labels` refusal naming them.
     */
    to: { stage: Stage; transitionId?: string; confirmLabels?: boolean },
    as: PersonCredential,
  ): Promise<MoveDone>;
  /** Puts the issue just before, or just after, another in the tracker's order of priority. Slices only. */
  rank(key: string, where: { before: string } | { after: string }, as: PersonCredential): Promise<MoveDone>;
  /** The priorities the tracker allows this person to give this defect, and the one it has. */
  priorities(key: string, as: PersonCredential): Promise<{ current: string | null; allowed: string[] }>;
  /** Sets a defect's priority to one of those `priorities` lists. */
  setPriority(key: string, priority: string, as: PersonCredential): Promise<MoveDone>;
}
