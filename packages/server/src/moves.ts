import { randomBytes } from 'node:crypto';
import {
  asciiLower,
  type Deps,
  isAdmin,
  type Live,
  moveCallsPerMinute,
  movesOf,
} from '@rangefinder-dev/compose';
import {
  type BrokenGate,
  CONNECTION_REFUSALS,
  type ConnectionRefusal,
  type ConnectionResponse,
  commentCounts,
  GATE_ID,
  GateIdSchema,
  GROUP_MOVE_CAP,
  type GroupMember,
  GroupPlanSchema,
  gateCommentLine,
  hasVisibleCharacter,
  healthNotAskedLine,
  isNotStarted,
  MAX_BROKEN_GATES,
  MAX_GATE_COMMENT,
  MOVE_PHRASES,
  type MoveRefusal,
  type MoveRefusedResponse,
  type MoveResponse,
  type PrioritiesResponse,
  RIGHT_SIZE_AFTER,
  RIGHT_SIZE_OFFER,
  RIGHT_SIZE_QUESTION,
  RightSizeAnswerSchema,
  readyNotAskedLine,
  rightSizeLine,
  rightSizeReason,
  type Stage,
  StageSchema,
  stageSaid,
  type User,
  workKind,
} from '@rangefinder-dev/core';
import {
  AuthoringRefusedError,
  type CallBudget,
  type MoveDone,
  type MoveMember,
  MoveRefusedError,
  type MoveTo,
  OAuthRefusedError,
  type PersonCredential,
  PortUnavailableError,
  type TrackerMovesConfig,
} from '@rangefinder-dev/ports';
import { type Store, StoreError, VaultError } from '@rangefinder-dev/store';
import { z } from 'zod';
import {
  brokenGates,
  brokenIncidentGates,
  GATES,
  gatesGuarding,
  healthExemption,
  incidentGatesGuarding,
  isClaimStage,
  readyExemption,
} from './gates.js';
import { ITEM_KEY } from './incidents.js';

/**
 * Moving work from the boards, and each person's own connection to the tracker.
 *
 * Everything here runs inside a request a signed-in person made, for one named issue, and is the
 * only place in Rangefinder that calls a move: nothing scheduled, nothing a model says and no
 * rule ever does. A move is made with the credential of the person who asked; on a shared server
 * that is only ever the token they pasted themselves, read from their own sealed row at the
 * moment it is used.
 */

/** What a person's own row holds, sealed. Nothing outside this file reads it. */
const KeptTokenSchema = z.strictObject({
  v: z.literal(1),
  email: z.string().min(1).max(254),
  token: z.string().min(1).max(2000),
  displayName: z.string().max(200),
  accountId: z.string().max(200),
});
/** A grant from Atlassian's own sign-in: the short-lived access token, and the refresh token behind it. */
const KeptOAuthSchema = z.strictObject({
  v: z.literal(2),
  accessToken: z.string().min(1).max(20_000),
  /** Milliseconds since the epoch. */
  accessTokenExpiresAt: z.number().int(),
  refreshToken: z.string().min(1).max(20_000),
  /** When the grant was last given or renewed, in milliseconds. Left out of a row kept before this was told. */
  renewedAt: z.number().int().optional(),
  email: z.string().max(254).nullable(),
  displayName: z.string().max(200),
  accountId: z.string().max(200),
});
const KeptConnectionSchema = z.union([KeptTokenSchema, KeptOAuthSchema]);
type KeptConnection = z.infer<typeof KeptConnectionSchema>;

/** What a pasted API token may look like: one line of printable ASCII, of a believable length. */
const API_TOKEN = /^[\x21-\x7e]{8,2000}$/;
const ConnectBodySchema = z.strictObject({
  token: z.string(),
  /** The Atlassian account's email, when it is not the one the person signed in with. */
  email: z.email().max(254).optional(),
});
const EmptyBodySchema = z.strictObject({});

/** An issue key by its shape. Whether it is of the tracker's project is asked next. */
const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,49}-\d{1,12}$/;
const MoveBodySchema = z.strictObject({
  toStage: StageSchema,
  /** The person's choice, when the workflow offers several ways. */
  transitionId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,40}$/)
    .optional(),
  /** The person has been shown which labels the move changes, and said to go ahead. Only ever `true`. */
  confirmLabels: z.literal(true).optional(),
  /**
   * For a slice shown from several stories: the person's choice of transition for each story
   * whose workflow offers several. Never more entries than a slice may have stories.
   */
  transitions: z
    .record(z.string().regex(ISSUE_KEY), z.string().regex(/^[A-Za-z0-9_-]{1,40}$/))
    .refine((chosen) => Object.keys(chosen).length <= GROUP_MOVE_CAP)
    .optional(),
  /**
   * For a slice shown from several stories: the keys of the tickets the person was shown and
   * confirmed. They are compared with what the tracker finds; they never say what to move.
   */
  confirmMembers: z.array(z.string().regex(ISSUE_KEY)).min(1).max(GROUP_MOVE_CAP).optional(),
  /** What stood for the list that was confirmed: `plan` of the answer that listed it. */
  confirmPlan: GroupPlanSchema.optional(),
  /**
   * Why, in the person's own words, where the move breaks a gate. Only its length is bounded:
   * whether it has anything in it is asked when a gate is broken, and nothing else ever is.
   */
  comment: z.string().max(MAX_GATE_COMMENT).optional(),
  /** The gates the comment answers: the ids the answer that asked for it named. */
  gates: z.array(GateIdSchema).max(MAX_BROKEN_GATES).optional(),
  /** Right-sizing at the pull: the person's answer to the one question, for a slice into In build. */
  rightSize: RightSizeAnswerSchema.optional(),
});
/** A claim: the move body without a stage, and the team that takes the slice. The owner is the signed-in person, never sent. */
const ClaimBodySchema = MoveBodySchema.omit({ toStage: true }).extend({
  team: z.string().trim().min(1).max(100).refine(hasVisibleCharacter),
});
const KeySchema = z.string().regex(ISSUE_KEY);
/** Exactly one of the two. */
const RankBodySchema = z.union([z.strictObject({ before: KeySchema }), z.strictObject({ after: KeySchema })]);
const PriorityBodySchema = z.strictObject({ priority: z.string().min(1).max(100) });

const STATUS: Record<MoveRefusal, 400 | 403 | 404 | 409 | 429 | 502> = {
  not_connected: 409,
  reconnect_needed: 409,
  bad_issue_key: 400,
  not_movable: 409,
  unmapped_stage: 409,
  stage_not_on_board: 400,
  no_such_move: 409,
  move_in_jira: 409,
  workflow_refused: 409,
  choose_transition: 409,
  confirm_labels: 409,
  move_partial: 502,
  rank_unavailable: 409,
  not_a_defect: 409,
  priority_not_allowed: 400,
  not_allowed_by_jira: 403,
  issue_not_found: 404,
  jira_conflict: 409,
  jira_unavailable: 502,
  too_many_requests: 429,
  move_the_slice: 409,
  confirm_group: 409,
  group_refused: 409,
  group_too_large: 409,
  grouping_unavailable: 409,
  nothing_to_move: 409,
  slice_busy: 409,
  grouping_busy: 429,
  jira_busy: 502,
  changed_meanwhile: 409,
  owning_team_taken: 409,
  not_claimable: 409,
  comment_needed: 409,
};
const CONNECTION_STATUS: Record<ConnectionRefusal, 400 | 404 | 409 | 429 | 502 | 503> = {
  moves_off: 404,
  oauth_not_set_up: 404,
  oauth_state: 400,
  oauth_refused: 400,
  oauth_wrong_site: 400,
  no_store: 409,
  store_unavailable: 503,
  bad_token: 400,
  token_refused: 400,
  email_mismatch: 400,
  email_unknown: 400,
  jira_unavailable: 502,
  not_connected: 409,
  connection_unreadable: 409,
  too_many_requests: 429,
};

/** A refusal with its status and the body to send: a word, its fixed phrase, and nothing of Jira's. */
export class MovesRequestError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 429 | 502 | 503;
  readonly body: Record<string, unknown>;
  constructor(status: MovesRequestError['status'], body: Record<string, unknown>) {
    super(String(body.error));
    this.name = 'MovesRequestError';
    this.status = status;
    this.body = body;
  }
}

const notFound = () => new MovesRequestError(404, { error: 'not_found' });
const badRequest = () => new MovesRequestError(400, { error: 'bad_request' });

/**
 * A body that is not what a move takes. Not a gate, and said plainly where it is the comment
 * or the gates that are wrong, since a person wrote the one and a page sent the other: nothing
 * of what was sent is repeated but a length.
 */
function notAMove(body: unknown): MovesRequestError {
  const sent = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  let reason: string | null = null;
  if (typeof sent.comment === 'string' && sent.comment.length > MAX_GATE_COMMENT) {
    reason = `A comment can be at most ${MAX_GATE_COMMENT.toLocaleString('en')} characters: this one is ${sent.comment.length.toLocaleString('en')}.`;
  } else if (
    Array.isArray(sent.gates) &&
    sent.gates.some((gate) => typeof gate !== 'string' || !GATE_ID.test(gate))
  ) {
    reason = 'A gate named in the request is not a gate id. Reload the page and make the move again.';
  }
  return new MovesRequestError(400, { error: 'bad_request', ...(reason === null ? {} : { reason }) });
}

function refusedConnection(code: ConnectionRefusal): MovesRequestError {
  return new MovesRequestError(CONNECTION_STATUS[code], { error: code, message: CONNECTION_REFUSALS[code] });
}

function refusedMove(
  code: MoveRefusal,
  detail: Partial<
    Pick<
      MoveRefusedResponse,
      | 'url'
      | 'choices'
      | 'cause'
      | 'labels'
      | 'changed'
      | 'members'
      | 'plan'
      | 'gates'
      | 'rightSize'
      | 'taken'
    >
  > & {
    message?: string;
  } = {},
): MovesRequestError {
  const body: MoveRefusedResponse = {
    error: code,
    message: detail.message ?? MOVE_PHRASES[code],
    url: detail.url ?? null,
    choices: detail.choices ?? [],
    cause: detail.cause ?? null,
    labels: detail.labels ?? null,
    members: detail.members ?? [],
    plan: detail.plan ?? null,
    taken: detail.taken ?? null,
    changed: detail.changed === true,
    gates: detail.gates ?? [],
    // The right-size question, wherever a move is held for want of its answer: never dropped.
    ...(detail.rightSize ? { rightSize: detail.rightSize } : {}),
  };
  return new MovesRequestError(STATUS[code], body);
}

/**
 * One ticket of a slice as the page is told of it: the adapter's own findings, with the fixed
 * phrase for its reason. Nothing of Jira's own words is in what the adapter gave.
 */
function memberSaid(member: MoveMember): GroupMember {
  const why = member.why ? ` (${member.why})` : '';
  const said =
    member.outcome === 'unknown'
      ? // Not "not moved": Jira did not answer the change, so whether it was made is not known.
        `It may or may not have been moved: Jira did not answer${why}.`
      : member.outcome === 'partial'
        ? `${member.written} Its label was not changed${why}.`
        : member.reason !== null
          ? `${MOVE_PHRASES[member.reason]}${why}`
          : member.written === ''
            ? null
            : member.written;
  return {
    key: member.key,
    platform: member.platform,
    title: member.title,
    status: member.status,
    from: member.from,
    to: member.to,
    outcome: member.outcome,
    reason: member.reason,
    said: said === null ? null : said.slice(0, 600),
    url: member.url,
    choices: member.choices,
    labels: member.labels,
  };
}

/** What a move that was made is answered with. The tickets are listed only where there were several. */
export type MoveSaid = Omit<MoveResponse, 'members' | 'beside'> & {
  members?: GroupMember[];
  beside?: string[];
};

/**
 * The answers a move that is held for a comment may be given, each carrying the gates to answer:
 * the plain one, and the three questions a move asks first, so that one answer from the person
 * serves both. Any other refusal is of a move that cannot be made, and says nothing of gates.
 */
const ASKS_WITH_GATES: readonly MoveRefusal[] = [
  'comment_needed',
  'confirm_group',
  'confirm_labels',
  'choose_transition',
];

const counted = (count: number, one: string, many: string): string => `${count} ${count === 1 ? one : many}`;

/**
 * What became of a move of several tickets that stopped half way, in a sentence of fixed words
 * and counts. A ticket Jira did not answer for is counted on its own, as one that may or may
 * not have been moved: never among those that were not.
 */
function partlySaid(members: readonly MoveMember[]): string {
  const of = (...outcomes: MoveMember['outcome'][]) =>
    members.filter((member) => outcomes.includes(member.outcome)).length;
  const unknown = of('unknown');
  const counts = [
    counted(of('moved'), 'ticket was moved', 'tickets were moved'),
    counted(of('failed', 'partial'), 'was not', 'were not'),
    ...(unknown > 0 ? [`${unknown} may or may not have been moved (Jira did not answer)`] : []),
  ];
  return [
    MOVE_PHRASES.move_partial,
    `${counts.join(', ')}, and ${counted(of('not_attempted'), 'was not attempted', 'were not attempted')}: each is listed.`,
    'Nothing was put back, so what moved stays moved.',
    unknown > 0
      ? 'Read the board again to see where each one is, then make the move again to move the rest, or finish it in Jira.'
      : 'Make the move again to move the rest, or finish it in Jira.',
  ].join(' ');
}

/** Our own adapter's few words on an outage, such as "Jira answered 503": never Jira's text. */
function causeOf(error: PortUnavailableError): string | null {
  const said = error.cause instanceof Error ? error.cause.message.replace(/\s+/g, ' ').trim() : '';
  return said === '' ? null : said.slice(0, 200);
}

const actor = (user: User) => ({ name: user.name, email: user.email });
const PURPOSE = 'person-tracker' as const;
const WINDOW_MS = 60_000;
/** How long a sign-in has to come back: ten minutes. */
const OAUTH_FLOW_MS = 600_000;
const MAX_FLOWS = 1000;
/** A grant with less than this left is refreshed before it is used. */
const REFRESH_BEFORE_MS = 60_000;
/** Atlassian ends a refresh token that has gone this long unused: ninety days. */
const GRANT_IDLE_MS = 90 * 86_400_000;
/** The page and the boards warn from this long before. */
const LAPSE_WARNING_MS = 14 * 86_400_000;
/** What Atlassian's authorisation code may look like: one line of URL-safe characters. */
const OAUTH_CODE = /^[A-Za-z0-9._~-]{1,2000}$/;
/**
 * Reads made as a person (the priorities a defect may be given) have a bound of their own, this
 * many times the bound on moves: opening a few controls must not use up the moves a person has.
 */
const READS_PER_MOVE = 5;
/** How many people's counts are held at once: past this the longest idle are dropped. */
const MAX_COUNTED = 10_000;
/** How long "this item is a slice" is used past the bound on gate readings: 30 seconds. "Not a slice" is never kept. */
const REMEMBERED_AS_SLICE_MS = 30_000;

export interface MovesOptions {
  /** Milliseconds since the epoch, for tests that must not wait a minute. */
  now?: () => number;
  logError?: (error: unknown) => void;
}

type Held =
  | { state: 'none' }
  | { state: 'unreadable' }
  | { state: 'kept'; kept: KeptConnection; refused: boolean };

export class Moves {
  readonly #live: Live;
  readonly #now: () => number;
  readonly #logError: (error: unknown) => void;
  /** When each person last asked for something that changes Jira, or checks a connection: newest last. */
  readonly #asked = new Map<string, number[]>();
  /** The same for reads made as the person, which are counted apart. */
  readonly #read = new Map<string, number[]>();
  /** And for the readings made to look at gates, which use up neither a person's moves nor their reads. */
  readonly #gateReads = new Map<string, number[]>();
  /**
   * The keys a reading lately found to be a slice, with when. Never a key found not to be one.
   * Looked at only when no reading may be made, to know whom to ask for a gate comment.
   */
  readonly #readAsSlice = new Map<string, { slice: true; at: number }>();
  /** What each person's moves asked of Jira lately, in requests: when, and how many. Newest last. */
  readonly #calls = new Map<string, Array<{ at: number; calls: number }>>();
  /** Sign-ins begun and not yet come back, by their `state`. In memory only, never stored. */
  readonly #flows = new Map<string, { userId: string; at: number }>();
  /** One refresh at a time for one person: their refresh token rotates. */
  readonly #refreshing = new Map<string, Promise<string>>();

  constructor(live: Live, options: MovesOptions = {}) {
    this.#live = live;
    this.#now = options.now ?? Date.now;
    this.#logError = options.logError ?? (() => undefined);
  }

  /** Only the file says whether moves are on: no setting changed in the app can switch them on. */
  get #moves(): TrackerMovesConfig | null {
    return movesOf(this.#live.file);
  }

  get enabled(): boolean {
    return this.#moves !== null;
  }

  /** The person's own connection, as only they may see it. An admin is told how many people have one. */
  connection(deps: Deps, user: User): ConnectionResponse {
    const moves = this.#moves;
    const off: ConnectionResponse = {
      enabled: false,
      connected: false,
      via: null,
      displayName: null,
      needsReconnect: false,
      lapsesAt: null,
      lapsesSoon: false,
      unavailable: null,
      otherEmailAllowed: false,
      oauthAvailable: false,
      connectedPeople: null,
    };
    if (!moves) return off;
    const store = this.#live.store;
    let people: number | null = null;
    if (store && isAdmin(this.#live.file, user)) {
      try {
        people = store.people.count(PURPOSE);
      } catch {
        people = null;
      }
    }
    const base = {
      ...off,
      enabled: true,
      otherEmailAllowed: moves.allowOtherAccountEmail,
      oauthAvailable: deps.trackerMoves?.oauth != null,
      connectedPeople: people,
    };
    const held = this.#held(user);
    if (held.state === 'kept') {
      // A grant lapses ninety days after it was last renewed; a row from before that was recorded is
      // reckoned from its access token, the latest time it is known to have been good.
      const lapsing =
        held.kept.v === 2 && !held.refused
          ? (held.kept.renewedAt ?? held.kept.accessTokenExpiresAt) + GRANT_IDLE_MS
          : null;
      return {
        ...base,
        connected: !held.refused,
        via: held.kept.v === 2 ? 'oauth' : 'token',
        displayName: held.kept.displayName,
        needsReconnect: held.refused,
        lapsesAt: lapsing === null ? null : new Date(lapsing).toISOString(),
        lapsesSoon: lapsing !== null && lapsing - this.#now() < LAPSE_WARNING_MS,
      };
    }
    if (held.state === 'unreadable') return { ...base, needsReconnect: true };
    if (deps.configuredAccount) {
      return {
        ...base,
        connected: true,
        via: this.#live.file.tracker.kind === 'memory' ? 'sample-data' : 'configured-account',
      };
    }
    return { ...base, unavailable: store ? null : CONNECTION_REFUSALS.no_store };
  }

  /** Saves the person's own token, once Jira has said whose it is. */
  async connect(deps: Deps, user: User, body: unknown): Promise<ConnectionResponse> {
    const moves = this.#need();
    const store = this.#store();
    const sent = ConnectBodySchema.safeParse(body);
    // Why is not said: the words of a parse failure can repeat what was sent, and that is a token.
    if (!sent.success) throw badRequest();
    if (!API_TOKEN.test(sent.data.token)) throw refusedConnection('bad_token');
    const email = sent.data.email ?? user.email;
    // Compared exactly but for ASCII letter case, as admins are: a look-alike is somebody else.
    const own = (address: string) => asciiLower(address) === asciiLower(user.email);
    // Before Jira is asked anything: a token for an account that is plainly not theirs goes nowhere.
    if (!moves.allowOtherAccountEmail && !own(email)) throw refusedConnection('email_mismatch');
    this.#count(user, 'connection');
    const tracker = this.#tracker(deps);
    let account: Awaited<ReturnType<typeof tracker.whoAmI>>;
    try {
      account = await tracker.whoAmI(tracker.tokenCredential({ email, token: sent.data.token }));
    } catch (error) {
      if (error instanceof MoveRefusedError) throw refusedConnection('token_refused');
      if (error instanceof PortUnavailableError) {
        this.#logError(error);
        throw refusedConnection('jira_unavailable');
      }
      throw error;
    }
    if (!moves.allowOtherAccountEmail) {
      // What Jira says the account's address is decides, not what was typed.
      if (account.email === null) throw refusedConnection('email_unknown');
      if (!own(account.email)) throw refusedConnection('email_mismatch');
    }
    const kept: KeptConnection = {
      v: 1 as const,
      email,
      token: sent.data.token,
      displayName: account.displayName.slice(0, 200),
      accountId: account.accountId.slice(0, 200),
    };
    this.#guarded(() => store.people.set(user.id, PURPOSE, JSON.stringify(kept), actor(user)));
    return this.connection(deps, user);
  }

  /** Asks Jira whether the person's kept token is still taken, and remembers the answer. */
  async test(deps: Deps, user: User, body: unknown): Promise<ConnectionResponse> {
    this.#need();
    if (!EmptyBodySchema.safeParse(body).success) throw badRequest();
    const store = this.#store();
    const held = this.#held(user);
    // There is a row, and it does not open for this person: not the same as there being none.
    if (held.state === 'unreadable') throw refusedConnection('connection_unreadable');
    if (held.state !== 'kept') throw refusedConnection('not_connected');
    this.#count(user, 'connection');
    const tracker = this.#tracker(deps);
    try {
      await tracker.whoAmI(await this.#keptCredential(deps, user, held.kept));
      this.#guarded(() => store.people.mark(user.id, PURPOSE, false));
    } catch (error) {
      if (error instanceof MoveRefusedError) this.#guarded(() => store.people.mark(user.id, PURPOSE, true));
      else if (error instanceof PortUnavailableError) {
        this.#logError(error);
        throw refusedConnection('jira_unavailable');
      } else throw error;
    }
    return this.connection(deps, user);
  }

  /** Where Atlassian's own sign-in begins: the address to send the browser to. */
  oauthStart(deps: Deps, user: User, body: unknown): { redirect: string } {
    this.#need();
    const oauth = this.#oauth(deps);
    if (!EmptyBodySchema.safeParse(body).success) throw badRequest();
    this.#store();
    this.#count(user, 'connection');
    const now = this.#now();
    for (const [state, flow] of this.#flows) if (now - flow.at > OAUTH_FLOW_MS) this.#flows.delete(state);
    if (this.#flows.size >= MAX_FLOWS) {
      const oldest = this.#flows.keys().next().value;
      if (oldest !== undefined) this.#flows.delete(oldest);
    }
    const state = randomBytes(24).toString('base64url');
    this.#flows.set(state, { userId: user.id, at: now });
    return { redirect: oauth.authorizeUrl(state) };
  }

  /**
   * Where Atlassian sends the browser back. The one route reached by a navigation, so `state` stands
   * in for the cross-site rule: it must be one issued to this same signed-in person, once, lately.
   */
  async oauthCallback(deps: Deps, user: User, query: { code?: string; state?: string }): Promise<void> {
    const moves = this.#need();
    const oauth = this.#oauth(deps);
    const store = this.#store();
    const flow = typeof query.state === 'string' ? this.#flows.get(query.state) : undefined;
    // Used up whatever follows: a state is good for one callback.
    if (typeof query.state === 'string') this.#flows.delete(query.state);
    if (!flow || flow.userId !== user.id || this.#now() - flow.at > OAUTH_FLOW_MS) {
      throw refusedConnection('oauth_state');
    }
    // Atlassian sent no code: the person said no there, or it failed. Nothing to keep.
    if (typeof query.code !== 'string' || !OAUTH_CODE.test(query.code))
      throw refusedConnection('oauth_refused');
    this.#count(user, 'connection');
    const tracker = this.#tracker(deps);
    const gone = (error: unknown): never => {
      if (error instanceof OAuthRefusedError || error instanceof MoveRefusedError) {
        throw refusedConnection('oauth_refused');
      }
      if (error instanceof PortUnavailableError) {
        this.#logError(error);
        throw refusedConnection('jira_unavailable');
      }
      throw error;
    };
    let grant: Awaited<ReturnType<typeof oauth.exchange>>;
    let account: Awaited<ReturnType<typeof tracker.whoAmI>>;
    try {
      grant = await oauth.exchange(query.code);
      // The site is the operator's choice, checked: a grant for another site is thrown away.
      const sites = await oauth.sites(grant.accessToken);
      if (!sites.includes(await oauth.cloudId())) throw refusedConnection('oauth_wrong_site');
      account = await tracker.whoAmI({ authorization: async () => `Bearer ${grant.accessToken}` });
    } catch (error) {
      if (error instanceof MovesRequestError) throw error;
      return gone(error);
    }
    const own = (address: string) => asciiLower(address) === asciiLower(user.email);
    if (!moves.allowOtherAccountEmail) {
      if (account.email === null) throw refusedConnection('email_unknown');
      if (!own(account.email)) throw refusedConnection('email_mismatch');
    }
    const kept: KeptConnection = {
      v: 2 as const,
      accessToken: grant.accessToken,
      accessTokenExpiresAt: this.#now() + grant.expiresInSeconds * 1000,
      refreshToken: grant.refreshToken,
      renewedAt: this.#now(),
      email: account.email,
      displayName: account.displayName.slice(0, 200),
      accountId: account.accountId.slice(0, 200),
    };
    this.#guarded(() => store.people.set(user.id, PURPOSE, JSON.stringify(kept), actor(user)));
  }

  /** Removes the person's own connection. There is no way to name anyone else's. */
  disconnect(deps: Deps, user: User): ConnectionResponse {
    this.#need();
    const store = this.#store();
    if (!this.#guarded(() => store.people.delete(user.id, PURPOSE, actor(user)))) {
      throw refusedConnection('not_connected');
    }
    return this.connection(deps, user);
  }

  /**
   * The signed-in person claims a slice for a team: a move to Shaping (to Specifying where Jira has no Shaping status) that also writes the owning
   * team and the slice owner, with their own connection. The owner is who is signed in; nothing in
   * the request can say another. Every gate, question and list of stories of a move applies.
   */
  async claim(deps: Deps, user: User, key: string, body: unknown): Promise<MoveSaid> {
    this.#need();
    const sent = ClaimBodySchema.safeParse(body);
    if (!sent.success) throw notAMove(body);
    const { team, ...rest } = sent.data;
    // A Jira whose workflow has no Shaping status (it is optional) takes the claim to Specifying, as it
    // did before the stage existed; the claim is never stopped for want of a status that was not asked for.
    const tracker = this.#live.file.tracker;
    const hasShaping = tracker.kind !== 'jira' || Object.values(tracker.statusMap).includes('shaping');
    return this.move(
      deps,
      user,
      key,
      { ...rest, toStage: hasShaping ? 'shaping' : 'specifying' },
      { team, owner: user.name },
    );
  }

  async move(
    deps: Deps,
    user: User,
    key: string,
    body: unknown,
    claim?: { team: string; owner: string },
  ): Promise<MoveSaid> {
    this.#need();
    const own = this.#issueKey(key);
    const sent = MoveBodySchema.safeParse(body);
    if (!sent.success) throw notAMove(body);
    // Where stories are not shown together there is no slice of several stories, and what
    // belongs to a move of one is no field of this route: refused as any unknown field is.
    const tracker = this.#live.file.tracker;
    const together = tracker.kind === 'memory' || (tracker.kind === 'jira' && tracker.platformStories);
    if (
      !together &&
      (sent.data.confirmMembers !== undefined ||
        sent.data.confirmPlan !== undefined ||
        sent.data.transitions !== undefined)
    ) {
      throw badRequest();
    }
    // Every key the body names is checked as the issue's own is, before the person's credential
    // is read or anything is sent: a key of another project goes nowhere, even to be compared.
    const to: MoveTo = {
      stage: sent.data.toStage,
      ...(sent.data.transitionId === undefined ? {} : { transitionId: sent.data.transitionId }),
      ...(sent.data.confirmLabels === true ? { confirmLabels: true } : {}),
      ...(sent.data.transitions === undefined
        ? {}
        : {
            transitions: Object.fromEntries(
              Object.entries(sent.data.transitions).map(([name, id]) => [this.#issueKey(name), id]),
            ),
          }),
      ...(sent.data.confirmMembers === undefined
        ? {}
        : { confirmMembers: sent.data.confirmMembers.map((name) => this.#issueKey(name)) }),
      ...(sent.data.confirmPlan === undefined ? {} : { confirmPlan: sent.data.confirmPlan }),
      ...(claim ? { claim } : {}),
    };
    // The gates the move breaks, from a reading made now. A move that breaks one is held until
    // the request carries a comment and answers every gate broken: asked for exactly as it would
    // be made, with nothing written, so that whatever else it has to ask is asked in the same
    // answer. With the comment it goes ahead: a gate never refuses a move.
    const stage = sent.data.toStage;
    const comment = sent.data.comment ?? '';
    const commented = commentCounts(comment);
    // What only a slice's move carries: an answer to gates it was asked about, or its stories.
    // Gates answered count only where they are a slice's: answering the incident gate says
    // nothing of what the issue is, and never stands in for a reading.
    const incidentGateIds = new Set(incidentGatesGuarding(deps.config, stage).map((gate) => gate.id));
    const saysSlice =
      (sent.data.gates ?? []).some((id) => !incidentGateIds.has(id)) ||
      sent.data.confirmMembers !== undefined ||
      sent.data.confirmPlan !== undefined ||
      sent.data.transitions !== undefined;
    const looked = await this.#gates(deps, user, own, stage, saysSlice, claim?.team);
    // Right-sizing at the pull: one question when a slice goes into In build, asked with the
    // gates in the same answer and never apart. "Yes" moves. "No" or "not sure" behaves as the
    // too-big gate does: it asks for the comment, and never prevents. Nothing is estimated.
    const sized = sent.data.rightSize;
    const asks = looked.rightSize === true && deps.config.board.askRightSize !== false;
    const tooBig = GATES.find((gate) => gate.id === 'too-big');
    const gates =
      asks &&
      tooBig &&
      (sized === 'no' || sized === 'not-sure') &&
      !looked.gates.some((gate) => gate.id === tooBig.id)
        ? [...looked.gates, { id: tooBig.id, name: tooBig.name, reason: rightSizeReason(sized) }]
        : looked.gates;
    const unsized = asks && sized === undefined;
    const question = unsized ? { rightSize: { question: RIGHT_SIZE_QUESTION, offer: RIGHT_SIZE_OFFER } } : {};
    const answered = new Set(sent.data.gates ?? []);
    const held =
      unsized || (gates.length > 0 && !(commented && gates.every((gate) => answered.has(gate.id))));
    // Asked too often for a reading to be made: nothing was read. A request that does not answer
    // every gate there is for the stage is asked for the comment, with nothing asked of Jira.
    // One that does goes ahead as a move: a bound on readings never refuses one.
    if (!looked.read && held) throw refusedMove('comment_needed', { gates: [...gates], ...question });
    let done: MoveDone;
    try {
      done = await this.#as(
        deps,
        user,
        (tracker, credential) =>
          tracker.moveToStage(own, held ? { ...to, hold: true } : to, credential, this.#budget(user)),
        true,
        held ? gates : [],
      );
    } catch (error) {
      // Held with the question unanswered: whatever the move asks first, the question is in it.
      if (unsized && error instanceof MovesRequestError && !error.body.changed) {
        error.body.rightSize = question.rightSize;
      }
      // Part of a slice was moved past a gate: what was said of it is written all the same.
      if (
        !held &&
        gates.length > 0 &&
        error instanceof MovesRequestError &&
        error.body.error === 'move_partial'
      ) {
        this.#noteMove(user, own, stage);
        const beside = await this.#written(deps, user, own, stage, gates, comment, true);
        if (beside.length > 0) {
          error.body.message = `${String(error.body.message)} ${beside.join(' ')}`.slice(0, 600);
        }
      }
      if (
        error instanceof MovesRequestError &&
        error.body.error === 'move_partial' &&
        (held || gates.length === 0)
      ) {
        this.#noteMove(user, own, stage);
      }
      throw error;
    }
    this.#noteMove(user, own, stage);
    const said = this.#said(done);
    // A spike or enabling work now in Ready, not asked the ready conditions: one line of its
    // gate log says so and why. Nobody is asked for a comment, and the move is already made.
    // The same for one now in Released, not asked the health signals.
    const notAsked = looked.notAsked ? await this.#notAsked(deps, user, own, looked.notAsked) : [];
    // The answer to the right-size question: one line of the slice's gate log, by the person.
    if (asks && sized !== undefined) {
      notAsked.push(
        ...(await this.#notAsked(deps, user, own, {
          line: rightSizeLine(sized),
          about: 'the right-size answer',
        })),
        ...(sized === 'yes' ? [] : [RIGHT_SIZE_AFTER]),
      );
    }
    if (gates.length === 0) {
      // Words were sent and there was no gate for them to answer: not written, and said so.
      const beside = [
        ...(commented
          ? ['No gate was broken when the move was made, so your comment was not recorded.']
          : []),
        ...notAsked,
      ];
      return beside.length > 0 ? { ...said, beside } : said;
    }
    // The move is made first, and what goes beside it after: see `#written` for why.
    const beside = [...(await this.#written(deps, user, own, stage, gates, comment, false)), ...notAsked];
    return beside.length > 0 ? { ...said, beside } : said;
  }

  /**
   * Writes that this person moved this issue, into the audit log (docs/audit-log.md). The key and the
   * stage only: nothing of the ticket. The move is made already, so a log that cannot be written to
   * does not undo it or fail it: it is told to the error log, and the move stands.
   */
  #noteMove(user: User, key: string, stage: Stage): void {
    try {
      this.#live.store?.audit.record({
        action: 'move.made',
        by: { name: user.name, email: user.email },
        target: key,
        detail: { to: stage },
      });
    } catch (error) {
      this.#logError(error);
    }
  }

  /**
   * The incident page's own move: for an incident and nothing else. The item is read once, to
   * refuse what is read to be no incident (`null`: nothing was moved). That one read is a
   * reading for gates and is counted against the same bound for the person: past the bound it
   * is not made, and neither is it when the tracker cannot say. The move is then passed on
   * unread, exactly as the ordinary route would take it: what the item is is decided where its
   * gates are, and a bound on readings never refuses a move.
   */
  async moveIncident(deps: Deps, user: User, key: string, body: unknown): Promise<MoveSaid | null> {
    if (!ITEM_KEY.test(key) || !deps.tracker.getIncident) return null;
    if (this.#mayLook(user)) {
      try {
        if ((await deps.tracker.getIncident(key.toUpperCase())) === null) return null;
      } catch (error) {
        if (!(error instanceof PortUnavailableError)) throw error;
        // A move is not refused for a reading that failed.
        this.#logError(error);
      }
    }
    return this.move(deps, user, key, body);
  }

  /**
   * The gates a move of this issue to that stage breaks, each with its reason. None for a stage
   * no gate guards here (nothing is then read), and none for anything but a slice: a gate is a
   * rule about moving a slice. Read afresh, with the account the boards are read with, and
   * counted against the person's bound on reads so that asking again and again asks little.
   */
  async #gates(
    deps: Deps,
    user: User,
    key: string,
    stage: Stage,
    /** The request itself says the issue is a slice: it carries what only a slice's move does. */
    saysSlice: boolean,
    /** For a claim: the team that takes the slice. Its limit is the one asked, whoever the slice names. */
    claimTeam?: string,
  ): Promise<{
    gates: BrokenGate[];
    read: boolean;
    /** What was not asked of a spike or enabling work, as the line its gate log gets and what that line is about. */
    notAsked?: { line: string; about: string } | null;
    /** True when what is moved is a slice (not a spike, not enabling work) being claimed, or is taken for one. */
    rightSize?: boolean;
  }> {
    const guarding = gatesGuarding(deps.config, stage);
    // The gates there for an incident at this stage: asked of an incident and of nothing else.
    const ofIncidents = incidentGatesGuarding(deps.config, stage);
    if (guarding.length === 0 && ofIncidents.length === 0) return { gates: [], read: true };
    // Somebody who cannot move anything is told so before anything is read for them.
    await this.#credential(deps, user);
    const uncheckedIncident = (why: string): BrokenGate[] =>
      ofIncidents.map((gate) => ({ id: gate.id, name: gate.name, reason: `${gate.name} ${why}` }));
    // No gate guards this stage for a slice: only an incident can be asked anything, so only
    // whether the issue is one is read (one item, never a board), and then its note.
    if (guarding.length === 0) {
      if (!this.#mayLook(user)) {
        // Past the bound on readings: that one item is still read, as it is for a slice.
        if (!(await this.#knownIncident(deps, key))) return { gates: [], read: false };
        return { read: false, gates: uncheckedIncident('could not be checked just now.') };
      }
      try {
        deps.tracker.forgetNotes?.();
        const incident = (await deps.tracker.getIncident?.(key)) ?? null;
        if (!incident || incident.stage === stage) return { gates: [], read: true };
        return { gates: await brokenIncidentGates(deps, { incident, stage }), read: true };
      } catch (error) {
        if (!(error instanceof PortUnavailableError)) throw error;
        this.#logError(error);
        // What it is could not be read: a gate is never skipped for an incident, so it asks.
        return {
          read: true,
          gates: uncheckedIncident('could not be checked just now: the tracker could not be read.'),
        };
      }
    }
    // The readings made for gates are bounded for each person. Past the bound nothing is read
    // and nothing held for the boards is touched, and nothing is refused: the gates there are
    // for the stage are said to be ones that could not be checked, and ask for the comment. A
    // request that carries a comment answering them then goes ahead, as a move.
    //
    // A gate is never skipped, so where nothing was read for the gates it must still be known
    // what the issue is: that one item is read, for its type alone. A slice is asked a slice's
    // gates, an incident its own, a task or a defect none. Where it cannot be known, every gate
    // that could apply to any kind is asked. A request never chooses the kind.
    const unchecked = (gates: ReadonlyArray<{ id: string; name: string }>, why: string): BrokenGate[] =>
      gates.map((gate) => ({ id: gate.id, name: gate.name, reason: `${gate.name} ${why}` }));
    if (!this.#mayLook(user)) {
      const why = 'could not be checked just now.';
      // Where no gate for an incident guards the stage, what only a slice's move carries still
      // says it is one, as before: there is then no other kind's gate it could be dodging.
      const kind =
        ofIncidents.length === 0 && saysSlice
          ? 'slice'
          : await this.#knownKind(deps, key, ofIncidents.length > 0);
      if (kind === 'other') return { gates: [], read: false };
      if (kind === 'incident') return { read: false, gates: unchecked(ofIncidents, why) };
      return {
        read: false,
        rightSize: isClaimStage(stage),
        gates: [...unchecked(guarding, why), ...(kind === 'unknown' ? unchecked(ofIncidents, why) : [])],
      };
    }
    // What the reading has settled so far: undefined until the slice has been read.
    let slice: Awaited<ReturnType<Deps['tracker']['getSlice']>> | undefined;
    try {
      // Only the notes are dropped (a specification changed a moment ago is read as it now is).
      // What the tracker holds for the boards is left: it is never more than a few seconds old,
      // and dropping it would make every board read again for one person's question.
      deps.tracker.forgetNotes?.();
      slice = await deps.tracker.getSlice(key);
      this.#remember(key, slice !== null);
      if (!slice && ofIncidents.length > 0) {
        // No slice: an incident is asked its own gate, and never a slice's or the size question.
        const incident = (await deps.tracker.getIncident?.(key)) ?? null;
        if (incident && incident.stage !== stage) {
          return { gates: await brokenIncidentGates(deps, { incident, stage }), read: true };
        }
      }
      if (!slice || slice.stage === stage) return { gates: [], read: true };
      const gates = await brokenGates(deps, {
        slice,
        stage,
        team: claimTeam ?? slice.owningTeam ?? deps.config.defaultTeam,
        sitting: false,
      });
      // A spike or enabling work going into Ready is not asked the ready conditions: said in its gate log.
      const ready = readyExemption(deps.config, slice, stage);
      // Nor is one going to Released asked the health signals. A stage is one or the other.
      const health = healthExemption(deps.config, slice, stage);
      return {
        gates,
        read: true,
        rightSize:
          workKind(slice) === 'slice' &&
          (stage === 'in-build' || (isClaimStage(stage) && isNotStarted(slice.stage))),
        notAsked: ready
          ? { line: readyNotAskedLine(ready), about: 'the ready conditions' }
          : health
            ? { line: healthNotAskedLine(health), about: 'the health signals' }
            : null,
      };
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      // The reading failed, so it is not known whether a gate is broken. That never refuses the
      // move: the gates that guard the stage ask for the comment, and say that they could not be
      // checked. Whether Jira takes the move is then Jira's to say, when it is tried.
      this.#logError(error);
      const why = 'could not be checked just now: the tracker could not be read.';
      // It was read to be no slice, and whether it is an incident could not be read: no slice's
      // gate applies, and the incident's asks.
      if (slice === null) return { read: true, gates: unchecked(ofIncidents, why) };
      return {
        read: true,
        // What it is could not be read: it may be a slice, so the size question is asked too.
        rightSize: isClaimStage(stage),
        // Known to be a slice: its own gates. Not known at all: every gate that could apply to
        // any kind, a slice's and an incident's, and each is to be answered.
        gates: [...unchecked(guarding, why), ...(slice === undefined ? unchecked(ofIncidents, why) : [])],
      };
    }
  }

  /**
   * What the issue is, for when no reading for gates may be made: from what a reading found no
   * more than 30 seconds ago ("is a slice" only), or else one small read of that one item,
   * for its type and parent only (never a board), and for an item that is no slice, where a gate for incidents guards the
   * stage, one more of the same item. `unknown` when a read failed or the tracker cannot say:
   * the caller then asks every gate that could apply. Nothing in the request is looked at.
   */
  async #knownKind(
    deps: Deps,
    key: string,
    incidents: boolean,
  ): Promise<'slice' | 'incident' | 'other' | 'unknown'> {
    const held = this.#readAsSlice.get(key);
    if (held !== undefined && this.#now() - held.at < REMEMBERED_AS_SLICE_MS) return 'slice';
    if (!deps.tracker.isSlice) return incidents ? 'unknown' : 'slice';
    try {
      const slice = await deps.tracker.isSlice(key);
      this.#remember(key, slice);
      if (slice) return 'slice';
      if (!incidents || !deps.tracker.getIncident) return 'other';
      return (await deps.tracker.getIncident(key)) !== null ? 'incident' : 'other';
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      this.#logError(error);
      // Taken for a slice where only a slice could be gated, as before; not known otherwise.
      return incidents ? 'unknown' : 'slice';
    }
  }

  /**
   * Whether the issue is an incident, for when no reading for gates may be made: one small read
   * of that one item, each time, and nothing is remembered. When it cannot be read it is taken
   * for an incident: a gate is never skipped for one. Only asked of an item known to be no slice.
   */
  async #knownIncident(deps: Deps, key: string): Promise<boolean> {
    if (!deps.tracker.getIncident) return false;
    try {
      return (await deps.tracker.getIncident(key)) !== null;
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      this.#logError(error);
      return true;
    }
  }

  /**
   * What a reading just found the item to be, with when. Every reading that says what the item
   * is comes through here, so an answer is never used across a change of type that a reading
   * has seen: the newer reading takes its place at once, whatever the older one said.
   */
  #remember(key: string, slice: boolean): void {
    this.#readAsSlice.delete(key);
    // Only "is a slice" is kept. "Not a slice" is never remembered: a task can be made a story
    // at any moment, and a gate is never skipped for a slice on the strength of an old answer.
    if (!slice) return;
    this.#readAsSlice.set(key, { slice: true, at: this.#now() });
    if (this.#readAsSlice.size > MAX_COUNTED) {
      const oldest = this.#readAsSlice.keys().next().value;
      if (oldest !== undefined) this.#readAsSlice.delete(oldest);
    }
  }

  /** Whether one more reading for an ask may be made for this person now; counted when it may. */
  #mayLook(user: User): boolean {
    const limit = (this.#moves?.perMinute ?? 1) * READS_PER_MOVE;
    const now = this.#now();
    const recent = (this.#gateReads.get(user.id) ?? []).filter((at) => now - at < WINDOW_MS);
    const may = recent.length < limit;
    if (may) recent.push(now);
    this.#gateReads.delete(user.id);
    this.#gateReads.set(user.id, recent);
    if (this.#gateReads.size > MAX_COUNTED) {
      const oldest = this.#gateReads.keys().next().value;
      if (oldest !== undefined) this.#gateReads.delete(oldest);
    }
    return may;
  }

  /**
   * What is written beside a move that broke a gate, after the move: the person's comment on the
   * ticket, as the person, and a line for each gate in the slice's gate log. Answers with what
   * there is to say when one of them was not written.
   *
   * The order is the move, then the comment, then the log, because that loses least. A move
   * that fails has then left nothing behind: no comment claims a move that was not made. A
   * comment that fails does not undo or hold up the move (nothing is ever prevented): the person
   * is told plainly, and the gate-log line, which carries their words too, is still attempted.
   * The other order would either let a failed comment stop a move, or leave on the ticket a
   * statement that is not true. Nothing here is tried twice, and a move is never made again.
   */
  async #written(
    deps: Deps,
    user: User,
    key: string,
    stage: Stage,
    gates: readonly BrokenGate[],
    comment: string,
    partly: boolean,
  ): Promise<string[]> {
    const beside: string[] = [];
    const made = partly ? 'Part of the move was made' : 'The move was made';
    const text = [
      `${partly ? 'Partly moved' : 'Moved'} to ${stageSaid(stage)} through Rangefinder, with a comment because the move breaks ${gates.length === 1 ? 'a gate' : `${gates.length} gates`}.`,
      ...gates.map((gate) => `Gate: ${gate.name}. ${gate.reason}`),
      `Why: ${comment.trim()}`,
    ].join('\n');
    const whyNot = (error: unknown): string => {
      let why: string;
      if (error instanceof MoveRefusedError) why = error.why ?? MOVE_PHRASES[error.code];
      else if (error instanceof MovesRequestError) why = String(error.body.message ?? 'it was refused');
      else if (error instanceof PortUnavailableError) why = causeOf(error) ?? 'Jira could not be reached';
      else why = 'writing it failed';
      // What failed is logged as it is; what is said is a few words of our own.
      this.#logError(error);
      return why.replace(/\.$/, '');
    };
    let commentWritten = true;
    try {
      await this.#tracker(deps).addComment(key, text, await this.#credential(deps, user));
    } catch (error) {
      commentWritten = false;
      beside.push(
        `${made}, but your comment could not be written on ${key} (${whyNot(error)}). Add it to the ticket in Jira.`,
      );
    }
    // The gate-log lines are the person's too, and written with their own connection: a note of
    // their own beside the log, one line for each gate. The shared account writes nothing for a
    // gated move, and is not used in its place when this fails.
    // Only the gate-comment lines themselves: who wrote the note and when are the tracker's to
    // say of the comment, and nothing in its text is ever taken for either.
    const lines = gates.map((gate) => gateCommentLine({ gate, toStage: stage, comment, partly }));
    try {
      await this.#tracker(deps).addGateNote(key, lines.join('\n'), await this.#credential(deps, user));
      // Read back as the ticket now holds it: only the notes kept for a moment are dropped.
      deps.tracker.forgetNotes?.();
    } catch (error) {
      beside.push(
        commentWritten
          ? `${made} and your comment is on ${key}, but its line in the gate log could not be written with your Jira connection (${whyNot(error)}).`
          : `Its line in the gate log could not be written with your Jira connection either (${whyNot(error)}).`,
      );
    }
    return beside.map((words) => words.slice(0, 600)).slice(0, 10);
  }

  /**
   * A gate comment for an act that is not a move (a step of the flag recorded as on for users),
   * written as the person with their own connection, as a move's is. True when it was written
   * so. False where moves are off, the person has no connection, or the write failed: nothing
   * is refused for it, and the caller keeps the line another way.
   */
  async gateNote(deps: Deps, user: User, key: string, line: string): Promise<boolean> {
    if (!this.enabled || !deps.trackerMoves) return false;
    try {
      await deps.trackerMoves.addGateNote(this.#issueKey(key), line, await this.#credential(deps, user));
      deps.tracker.forgetNotes?.();
      return true;
    } catch (error) {
      // No connection of their own is no failure: the caller keeps the line another way, by the
      // owner's decision. Nothing is logged for it. Anything else is logged as what it is.
      const refusal =
        error instanceof MoveRefusedError
          ? error.code
          : error instanceof MovesRequestError
            ? String(error.body.error)
            : null;
      if (refusal !== 'not_connected' && refusal !== 'reconnect_needed' && refusal !== 'not_found') {
        this.#logError(error);
      }
      return false;
    }
  }

  /**
   * The gate-log line for a spike or enabling work moved into Ready without the ready conditions
   * being asked, written with the person's own connection as every line of a move is. Answers
   * with what there is to say when it could not be written; the move stands either way.
   */
  async #notAsked(
    deps: Deps,
    user: User,
    key: string,
    said: { line: string; about: string },
  ): Promise<string[]> {
    try {
      await this.#tracker(deps).addGateNote(key, said.line, await this.#credential(deps, user));
      deps.tracker.forgetNotes?.();
      return [];
    } catch (error) {
      if (
        !(error instanceof MoveRefusedError) &&
        !(error instanceof MovesRequestError) &&
        !(error instanceof PortUnavailableError)
      ) {
        throw error;
      }
      this.#logError(error);
      return [
        `The move was made. The line in the gate log of ${key} that says ${said.about} were not asked could not be written with your Jira connection.`,
      ];
    }
  }

  /** A move that was made, as the page is told of it: with each ticket, where it was a slice of several. */
  #said(done: MoveDone): MoveSaid {
    const members = (done.members ?? []).slice(0, GROUP_MOVE_CAP).map(memberSaid);
    return { now: done.now, written: done.written, ...(members.length > 0 ? { members } : {}) };
  }

  /**
   * The bound on what this person's moves ask of Jira, for one act to count its requests
   * against. Held in memory, over the last minute, as the bound on moves is.
   */
  #budget(user: User): CallBudget {
    const limit = moveCallsPerMinute({ perMinute: this.#moves?.perMinute ?? 1 });
    return {
      take: (calls: number): boolean => {
        if (!Number.isInteger(calls) || calls < 0) return false;
        const now = this.#now();
        const recent = (this.#calls.get(user.id) ?? []).filter((entry) => now - entry.at < WINDOW_MS);
        const spent = recent.reduce((sum, entry) => sum + entry.calls, 0);
        const allowed = spent + calls <= limit;
        if (allowed && calls > 0) {
          const last = recent[recent.length - 1];
          // One entry for each moment, so that a move of many requests is not a list of many.
          if (last && last.at === now) last.calls += calls;
          else recent.push({ at: now, calls });
        }
        this.#calls.delete(user.id);
        this.#calls.set(user.id, recent);
        if (this.#calls.size > MAX_COUNTED) {
          const oldest = this.#calls.keys().next().value;
          if (oldest !== undefined) this.#calls.delete(oldest);
        }
        return allowed;
      },
      giveBack: (calls: number): void => {
        if (!Number.isInteger(calls) || calls <= 0) return;
        // Taken off the newest counts first: what is given back was counted just now.
        const recent = this.#calls.get(user.id) ?? [];
        let left = calls;
        for (let at = recent.length - 1; at >= 0 && left > 0; at -= 1) {
          const entry = recent[at];
          if (!entry) continue;
          const off = Math.min(entry.calls, left);
          entry.calls -= off;
          left -= off;
        }
      },
    };
  }

  async rank(deps: Deps, user: User, key: string, body: unknown): Promise<MoveSaid> {
    this.#need();
    const own = this.#issueKey(key);
    const sent = RankBodySchema.safeParse(body);
    if (!sent.success) throw badRequest();
    const where =
      'before' in sent.data
        ? { before: this.#issueKey(sent.data.before) }
        : { after: this.#issueKey(sent.data.after) };
    return this.#said(
      await this.#as(deps, user, (tracker, credential) =>
        tracker.rank(own, where, credential, this.#budget(user)),
      ),
    );
  }

  /** A read, but one made as the person and of Jira: bounded and refused exactly as a move is. */
  async priorities(deps: Deps, user: User, key: string): Promise<PrioritiesResponse> {
    this.#need();
    const own = this.#issueKey(key);
    return this.#as(deps, user, (tracker, credential) => tracker.priorities(own, credential), false);
  }

  async setPriority(deps: Deps, user: User, key: string, body: unknown): Promise<MoveSaid> {
    this.#need();
    const own = this.#issueKey(key);
    const sent = PriorityBodySchema.safeParse(body);
    if (!sent.success) throw badRequest();
    return this.#said(
      await this.#as(deps, user, (tracker, credential) =>
        tracker.setPriority(own, sent.data.priority, credential),
      ),
    );
  }

  /** With moves off the routes are simply not there, as they were before there were any. */
  #need(): TrackerMovesConfig {
    const moves = this.#moves;
    if (!moves) throw notFound();
    return moves;
  }

  #tracker(deps: Deps): NonNullable<Deps['trackerMoves']> {
    if (!deps.trackerMoves) throw notFound();
    return deps.trackerMoves;
  }

  #oauth(deps: Deps): NonNullable<NonNullable<Deps['trackerMoves']>['oauth']> {
    const oauth = deps.trackerMoves?.oauth;
    if (!oauth) throw refusedConnection('oauth_not_set_up');
    return oauth;
  }

  /** What a kept connection acts with: the pasted token, or the grant, refreshed when it has run out. */
  async #keptCredential(deps: Deps, user: User, kept: KeptConnection): Promise<PersonCredential> {
    if (kept.v === 1) return this.#tracker(deps).tokenCredential({ email: kept.email, token: kept.token });
    return { authorization: async () => `Bearer ${await this.#accessToken(deps, user)}` };
  }

  /**
   * The person's access token, refreshed first when it has under a minute left. Refresh tokens
   * rotate: each use gives a new one and ends the old, so one refresh at a time for one person, and
   * the new row is written before the new access token is used.
   */
  #accessToken(deps: Deps, user: User): Promise<string> {
    const running = this.#refreshing.get(user.id);
    if (running) return running;
    const work = this.#openAccessToken(deps, user).finally(() => this.#refreshing.delete(user.id));
    this.#refreshing.set(user.id, work);
    return work;
  }

  async #openAccessToken(deps: Deps, user: User): Promise<string> {
    const held = this.#held(user);
    if (held.state !== 'kept' || held.kept.v !== 2 || held.refused)
      throw new MoveRefusedError('reconnect_needed');
    const kept = held.kept;
    if (kept.accessTokenExpiresAt - this.#now() > REFRESH_BEFORE_MS) return kept.accessToken;
    const oauth = deps.trackerMoves?.oauth;
    const store = this.#live.store;
    if (!oauth || !store) throw new MoveRefusedError('reconnect_needed');
    let grant: Awaited<ReturnType<typeof oauth.refresh>>;
    try {
      grant = await oauth.refresh(kept.refreshToken);
    } catch (error) {
      // Atlassian says the grant is over: remembered, so the page says to connect again.
      if (error instanceof OAuthRefusedError) {
        this.#refusedByJira(user);
        throw new MoveRefusedError('reconnect_needed');
      }
      // Anything else (Atlassian is down) is not the grant's fault: nothing is marked or thrown away.
      throw error;
    }
    const next: KeptConnection = {
      ...kept,
      accessToken: grant.accessToken,
      accessTokenExpiresAt: this.#now() + grant.expiresInSeconds * 1000,
      refreshToken: grant.refreshToken,
      renewedAt: this.#now(),
    };
    // Written before the new access token is used: the old refresh token no longer works.
    this.#guarded(() => store.people.set(user.id, PURPOSE, JSON.stringify(next), actor(user)));
    return next.accessToken;
  }

  #store(): Store {
    const store = this.#live.store;
    if (!store) throw refusedConnection('no_store');
    return store;
  }

  #guarded<T>(work: () => T): T {
    try {
      return work();
    } catch (error) {
      if (error instanceof StoreError || error instanceof VaultError) {
        throw refusedConnection('store_unavailable');
      }
      throw error;
    }
  }

  /**
   * The key, when it has the shape of one and is of the tracker's project. Asked before the
   * person's credential is read or anything is sent: a key from anywhere else goes nowhere.
   */
  #issueKey(key: string): string {
    if (typeof key !== 'string' || !ISSUE_KEY.test(key)) throw refusedMove('bad_issue_key');
    const tracker = this.#live.file.tracker;
    if (tracker.kind === 'jira') {
      const project = key.slice(0, key.lastIndexOf('-'));
      if (project.toLowerCase() !== tracker.projectKey.toLowerCase()) throw refusedMove('bad_issue_key');
      return key.toUpperCase();
    }
    return key;
  }

  /** The person's own row, opened. A row that does not open for this person is as good as refused. */
  #held(user: User): Held {
    const store = this.#live.store;
    if (!store?.hasKey) return { state: 'none' };
    try {
      const status = store.people.status(user.id, PURPOSE);
      if (!status) return { state: 'none' };
      const sealed = store.people.reveal(user.id, PURPOSE);
      const kept = sealed === null ? null : KeptConnectionSchema.safeParse(JSON.parse(sealed));
      if (!kept?.success) return { state: 'unreadable' };
      return { state: 'kept', kept: kept.data, refused: status.refused };
    } catch {
      // Not sealed for this person with this key, or not what this file wrote: never used.
      return { state: 'unreadable' };
    }
  }

  /**
   * The credential a move by this person is made with: the token they connected themselves, or,
   * for the one local person of a deployment whose file says so, the configured account. Never
   * anything else, and never anyone else's: the row is found by the id of whoever is asking.
   */
  async #credential(deps: Deps, user: User): Promise<PersonCredential> {
    const held = this.#held(user);
    if (held.state === 'kept') {
      if (held.refused) throw refusedMove('reconnect_needed');
      return this.#keptCredential(deps, user, held.kept);
    }
    if (held.state === 'unreadable') throw refusedMove('reconnect_needed');
    // Set by compose only with local identity: on a shared server it is always null.
    if (deps.configuredAccount && this.#live.file.identity.kind === 'local') return deps.configuredAccount;
    throw refusedMove('not_connected');
  }

  /**
   * One more for this person in the last minute, or a refusal: a stuck client cannot hammer Jira.
   * Moves and checks of a connection share `tracker.moves.perMinute`; reads made as the person
   * are counted apart, against a bound several times as large.
   */
  #count(user: User, kind: 'move' | 'connection' | 'read'): () => void {
    const perMinute = this.#moves?.perMinute ?? 1;
    const limit = kind === 'read' ? perMinute * READS_PER_MOVE : perMinute;
    const counted = kind === 'read' ? this.#read : this.#asked;
    const now = this.#now();
    const recent = (counted.get(user.id) ?? []).filter((at) => now - at < WINDOW_MS);
    if (recent.length >= limit) {
      counted.set(user.id, recent);
      throw kind === 'connection' ? refusedConnection('too_many_requests') : refusedMove('too_many_requests');
    }
    recent.push(now);
    // Re-inserted, so that the map's order is who asked longest ago first.
    counted.delete(user.id);
    counted.set(user.id, recent);
    if (counted.size > MAX_COUNTED) {
      const oldest = counted.keys().next().value;
      if (oldest !== undefined) counted.delete(oldest);
    }
    // For what turned out to be no act at all: this one count is taken back, once.
    let taken = true;
    return () => {
      if (!taken) return;
      taken = false;
      const held = counted.get(user.id);
      const at = held?.lastIndexOf(now) ?? -1;
      if (held && at !== -1) held.splice(at, 1);
    };
  }

  /**
   * Runs one act as the person, and turns whatever went wrong into a word and its fixed phrase.
   *
   * Whenever Jira accepted a write, or may have, what the tracker holds of its own earlier
   * readings is dropped before anything else is said: on success (whether or not the issue could
   * be read back), on a refusal that came after a write, and when Jira did not answer a write at
   * all. Only a refusal made before any write leaves the tracker's readings alone.
   */
  async #as<T>(
    deps: Deps,
    user: User,
    work: (tracker: NonNullable<Deps['trackerMoves']>, credential: PersonCredential) => Promise<T>,
    changes = true,
    /** The gates a held move is to answer: said with whatever the move asks first. */
    gates: readonly BrokenGate[] = [],
  ): Promise<T> {
    const tracker = this.#tracker(deps);
    const credential = await this.#credential(deps, user);
    // Counted here, when the act is about to be attempted, and taken back below for an answer
    // that attempted nothing (a list to confirm, a comment to write): never before a reading.
    const uncount = this.#count(user, changes ? 'move' : 'read');
    try {
      const done = await work(tracker, credential);
      if (changes) deps.tracker.forget?.();
      return done;
    } catch (error) {
      if (error instanceof MoveRefusedError) {
        // Jira not taking the credential is remembered, for whichever ticket it said so on.
        if (
          error.code === 'reconnect_needed' ||
          error.members.some((member) => member.reason === 'reconnect_needed')
        ) {
          this.#refusedByJira(user);
        }
        if (error.wrote) deps.tracker.forget?.();
        // Asking for the list of what a slice of several stories would change, or which way
        // each story should go, changes nothing and could not have: it is not an act against
        // the bound on moves. What it asked of Jira stays counted against the bound on requests.
        if (
          !error.wrote &&
          (error.code === 'confirm_group' ||
            // Held for a comment: nothing was changed, and nothing could have been.
            error.code === 'comment_needed' ||
            (error.code === 'choose_transition' && error.members.length > 0))
        ) {
          uncount();
        }
        throw refusedMove(error.code, {
          url: error.url,
          choices: error.choices,
          cause: error.why,
          labels: error.labels,
          members: error.members.slice(0, GROUP_MOVE_CAP).map(memberSaid),
          plan: error.plan,
          ...(error.taken
            ? {
                taken: error.taken,
                message:
                  error.code === 'not_claimable'
                    ? `${error.taken.team} holds this slice and it has been started, so it cannot be claimed. Nothing was changed.`
                    : `${error.taken.team} has already claimed this slice in Jira, so it was not written over. Nothing was changed. The tracker was not asked who set it or when.`,
              }
            : {}),
          changed: error.wrote,
          ...(gates.length > 0 && !error.wrote && ASKS_WITH_GATES.includes(error.code)
            ? { gates: [...gates] }
            : {}),
          ...(error.code === 'move_partial' && error.members.length > 0
            ? { message: partlySaid(error.members) }
            : {}),
          ...(error.partial
            ? {
                message: `${MOVE_PHRASES.move_partial} ${error.partial.done} ${error.partial.notDone} Make the move again, or finish it in Jira.`,
              }
            : {}),
        });
      }
      if (error instanceof PortUnavailableError) {
        this.#logError(error);
        // Whether anything changed is not known: read afresh either way, and say so to the page.
        if (changes) deps.tracker.forget?.();
        throw refusedMove('jira_unavailable', { cause: causeOf(error), changed: changes });
      }
      throw error;
    }
  }

  /**
   * Runs one authoring act (making, editing or deleting a feature or slice) as the person who
   * asked, with their own credential, and counts it against `tracker.moves.perMinute` like a move.
   * Nothing is shared with authoring but the credential and the bound: what Jira answered is
   * never passed on. An act that may have written drops what the tracker holds of its readings.
   */
  async authoredAs<T>(
    deps: Deps,
    user: User,
    work: (credential: PersonCredential) => Promise<T>,
  ): Promise<T> {
    const credential = await this.#credential(deps, user);
    this.#count(user, 'move');
    try {
      const done = await work(credential);
      deps.tracker.forget?.();
      return done;
    } catch (error) {
      if (error instanceof AuthoringRefusedError) {
        if (error.code === 'reconnect_needed') this.#refusedByJira(user);
        throw error;
      }
      if (error instanceof PortUnavailableError) {
        this.#logError(error);
        deps.tracker.forget?.();
        throw refusedMove('jira_unavailable', { cause: causeOf(error), changed: true });
      }
      throw error;
    }
  }

  /** Jira did not take the person's kept token: remembered, so the page says to connect again. */
  #refusedByJira(user: User): void {
    try {
      this.#live.store?.people.mark(user.id, PURPOSE, true);
    } catch {
      // The store is not answering: the next move will find out again.
    }
  }
}
