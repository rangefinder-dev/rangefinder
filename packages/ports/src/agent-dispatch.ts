import type { CloudProblemCode, CloudSummary, User } from '@rangefinder-dev/core';
import { PortUnavailableError } from './errors.js';

/**
 * Handing work to a run in the cloud. A dispatch starts a session on a branch, sends it the pack
 * and reads back one summary of what happened: nothing more. It has no method that pushes, opens
 * a pull request, moves a ticket, approves or merges, and none that reads or lists anything
 * beyond the sessions it started: whatever follows the run is the doing of the system behind the
 * port, which here is cloud-agents, and of people with their own tools.
 *
 * Cloud spaces (docs/design/cloud-spaces.md) add four things, and still no approval: make a space
 * for a slice, save a plan DRAFT in it, read where the space stands, and make a session inside it.
 * There is no method that approves a plan, decides a proposal, adds a member or changes a status:
 * the plan is approved in cloud-agents by the person who owns the space there, never from here.
 *
 * Every method that writes takes the signed-in person as `actor`: whose explicit act it is. The
 * token acts as the organisation, so the actor is not sent anywhere; it is what makes each write
 * attributable on this side (the ticket line, a log, a test).
 */

export interface DispatchSessionRequest {
  /** The repository the run is made in, as an https address. */
  repoUrl: string;
  /** The branch the work is made on and pushed to: `rf/<ticket-key>-<number>-<slug>`. */
  branch: string;
  /** Left out, the system behind the port chooses. */
  harness?: string | undefined;
  model?: string | undefined;
  /**
   * Make the session inside a space, in an area. Left out, the session is the plain one it always
   * was. While the space is `planning` only the area `planner` is taken: any other is refused with
   * the code `plan_not_approved`, and no session is made.
   */
  space?: { spaceId: string; area: string } | undefined;
}

/** Where a space stands in cloud-agents: `planning` until its owner approves a plan there. */
export const SPACE_STATUSES = ['planning', 'active', 'done', 'archived', 'unknown'] as const;
export type SpaceStatus = (typeof SPACE_STATUSES)[number];

export interface DispatchSpaceRequest {
  /** The ticket key of the slice, and nothing else: never a title or other text from the tracker. */
  name: string;
  /** The same key, kept by cloud-agents as the space's source reference. */
  sourceRef: string;
}

export interface SpaceReading {
  status: SpaceStatus;
  plan: {
    /** The version the owner approved in cloud-agents, or null while none is. */
    approvedVersion: string | null;
    /** The newest version of any state, or null while there is none. */
    latestVersion: string | null;
    latestStatus: 'draft' | 'approved' | 'superseded' | 'unknown' | null;
  };
}

export interface DispatchSent {
  /**
   * True when the system behind the port said the run began. False when no answer came in the
   * time given: the request may yet be accepted, so the run is read with `readSummary` and never
   * assumed either way.
   */
  confirmed: boolean;
}

export interface AgentDispatch {
  /** Starts a session. Starts no run. */
  createSession(request: DispatchSessionRequest, actor: User): Promise<{ sessionId: string }>;
  /**
   * Sends the pack as the session's first message, which starts the run. The text is the whole
   * of what is sent: no attachment, no other field.
   */
  sendMessage(sessionId: string, text: string, actor: User): Promise<DispatchSent>;
  /** One bounded reading of how the session's run stands. Changes nothing. */
  readSummary(sessionId: string): Promise<CloudSummary>;
  /** Makes a space, in the state `planning`, owned there as the token is. */
  createSpace(request: DispatchSpaceRequest, actor: User): Promise<{ spaceId: string; status: SpaceStatus }>;
  /**
   * Saves `body` as a new plan DRAFT version of the space. A draft is all it is: the plan is
   * approved in cloud-agents, by the person who owns the space there.
   */
  saveSpacePlanDraft(spaceId: string, body: string, actor: User): Promise<{ version: string }>;
  /** Where the space and its plan stand. Changes nothing. */
  readSpace(spaceId: string): Promise<SpaceReading>;
  /**
   * The text a read-only `planner` session recorded as its plan draft, or null where it has
   * recorded none yet. Untrusted text, at most `maxChars`: the caller validates it exactly as it
   * does a draft from a local agent. Changes nothing.
   */
  readPlannerResult(sessionId: string, maxChars: number): Promise<{ text: string | null }>;
  /** The address a person opens to see the space in cloud-agents, or null where it is not known. */
  spaceUrl(spaceId: string): string | null;
}

/** The cause inside a PortUnavailableError('agent-dispatch'): a code a caller chooses on, and what the system said. */
export class DispatchFailure extends Error {
  readonly code: CloudProblemCode;
  /** The HTTP status, where there was one. */
  readonly status: number | undefined;
  /** Seconds the system asked for before trying again, where it said. */
  readonly retryAfterSeconds: number | undefined;
  /** What the system said of its refusal: one bounded line, the token already removed. For reading, never for deciding. */
  readonly said: string | undefined;

  constructor(
    code: CloudProblemCode,
    message: string,
    detail: { status?: number; retryAfterSeconds?: number; said?: string } = {},
  ) {
    super(message);
    this.name = 'DispatchFailure';
    this.code = code;
    this.status = detail.status;
    this.retryAfterSeconds = detail.retryAfterSeconds;
    this.said = detail.said;
  }
}

/** The failure a dispatch outage carries, or null for anything else. */
export function dispatchFailureOf(error: unknown): DispatchFailure | null {
  if (!(error instanceof PortUnavailableError) || error.port !== 'agent-dispatch') return null;
  return error.cause instanceof DispatchFailure ? error.cause : null;
}

/** The outage for a failure. */
export const dispatchUnavailable = (
  code: CloudProblemCode,
  message: string,
  detail: ConstructorParameters<typeof DispatchFailure>[2] = {},
): PortUnavailableError =>
  new PortUnavailableError('agent-dispatch', new DispatchFailure(code, message, detail));

/**
 * What a person is told for each code: fixed words, chosen by the code alone, so a page many
 * people read carries nothing the other system said of itself.
 */
export const DISPATCH_PHRASES: Record<CloudProblemCode, string> = {
  token_not_set:
    'The cloud-agents token is not set here: the environment variable the config names holds no rf_ token.',
  token_invalid:
    'cloud-agents did not recognise the token. Ask an owner or admin of the organisation for a new hand-off token.',
  token_expired:
    'The cloud-agents token has expired. Ask an owner or admin of the organisation for a new one.',
  token_revoked:
    'The cloud-agents token has been revoked. Ask an owner or admin of the organisation for a new one.',
  minter_inactive:
    'The person who minted the cloud-agents token is no longer an owner or admin of the organisation, so cloud-agents refuses the token. Ask an owner or admin for a new one.',
  token_rejected:
    'cloud-agents refused the token (401). It may be invalid, expired or revoked: ask an owner or admin of the organisation for a new one.',
  route_not_allowed:
    'cloud-agents says this token may not call that route (403). A hand-off token is for hand-offs only: check it is an rf_ token, and that Rangefinder and cloud-agents are of versions that agree.',
  frozen:
    'cloud-agents is frozen for this organisation or deployment (the kill switch is on): no new run starts until an owner lifts it. Runs already read are unchanged.',
  forbidden: 'cloud-agents refused the request (403).',
  session_cap:
    'The token has started as many sessions as it may in 24 hours. Wait, or ask an owner or admin to raise the limit.',
  throttled: 'cloud-agents is limiting requests from here (429). Wait a little, then try again.',
  busy: 'cloud-agents says a run is already in progress for this session.',
  refused: 'cloud-agents refused the request as it was made (400).',
  not_found: 'cloud-agents has no such session for this token (404). It may belong to another token.',
  unavailable: 'cloud-agents is failing or busy (5xx). Try again shortly.',
  unreachable: 'cloud-agents could not be reached.',
  timeout: 'cloud-agents did not answer in time.',
  bad_answer: 'cloud-agents answered in a shape this version of Rangefinder does not understand.',
  plan_not_approved:
    'Waiting for plan approval in cloud-agents: the space is still planning, so it takes no task session until its owner approves the plan there.',
  space_closed: 'The space in cloud-agents is done or archived, so it takes no new session.',
  space_not_found:
    'cloud-agents has no such space for this token (404). It may have been removed, or made by another token.',
  spaces_unavailable:
    'This cloud-agents does not let a hand-off token use spaces yet. See docs/design/cloud-agents-requirements.md for what it must allow. Turn handoff.cloud.spaces.enabled off to hand off as before.',
};

/** The words for an outage of the dispatch port, by its code alone. */
export function dispatchFailurePhrase(error: unknown): string {
  const failure = dispatchFailureOf(error);
  return failure === null ? 'cloud-agents could not be used' : DISPATCH_PHRASES[failure.code];
}
