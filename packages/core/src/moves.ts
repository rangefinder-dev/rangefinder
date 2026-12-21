import { z } from 'zod';
import { MAX_PRIORITY_NAME } from './defect.js';
import { BrokenGateSchema, MAX_BROKEN_GATES } from './gates.js';
import { RankSchema } from './rank.js';
import { LinkUrlSchema, MAX_GROUPED_FROM } from './slice.js';
import { STAGES, type Stage, StageSchema, sliceStage, stageIndex } from './stage.js';

/**
 * Moving work from the boards. A move is one person's own act, made with their own account in the
 * tracker; Rangefinder holds no stage, rank or priority of its own, so everything here is about
 * what may be asked for and what is said back, never about where work "is".
 */

/** The boards a card can be moved on. */
export const MOVE_BOARDS = ['team', 'upstream', 'release'] as const;
export type MoveBoard = (typeof MOVE_BOARDS)[number];

/** What kind of issue a card stands for. What may be moved where depends on it. */
export const MOVE_KINDS = ['slice', 'task', 'defect', 'incident', 'feature'] as const;
export type MoveKind = (typeof MOVE_KINDS)[number];

interface Lane {
  /** The kinds of issue this lane is for. */
  kinds: readonly MoveKind[];
  /** The stages a card may be at to be moved here. */
  from: readonly Stage[];
  /** The stages a column of this board stands for, left to right: where a card may be moved to. */
  to: readonly Stage[];
}

/**
 * Which moves each board has columns for. A move is only ever between two columns of one board:
 *
 * - the Team board: its Backlog column (every stage before specifying is shown there) and its own columns;
 * - the Upstream board: the stages before delivery, among themselves, and released with closed.
 *   It has one column for all of delivery, which names no stage to move to, so it offers no way
 *   into delivery or out of it: starting work is the team's act, on the Team board;
 * - the Release board: proved, deployed and released.
 *
 * And a move is tied to the kind of issue, by what each board draws: a task is a card on the Team
 * board only; a defect is on the Team board and in the Release board's two columns before
 * Released (there is no Released column for defects); only a slice is on the Upstream board.
 */
const LANES: Record<MoveBoard, readonly Lane[]> = {
  team: [
    // A slice's stages are the book's: Ready, In review and Handover are a task's and a defect's.
    {
      kinds: ['slice'],
      from: [
        'backlog',
        'proposed',
        'being-sliced',
        'sliced',
        'committed',
        'shaping',
        'specifying',
        'planning',
        // Not a slice's stages, but one a tracker still puts a slice at is not left with no move.
        'ready',
        'in-build',
        'in-review',
        'handover',
        'in-testing',
        'proved',
      ],
      to: ['backlog', 'shaping', 'specifying', 'planning', 'in-build', 'in-testing', 'proved'],
    },
    {
      kinds: ['task', 'defect'],
      from: [
        'backlog',
        'proposed',
        'being-sliced',
        'sliced',
        'committed',
        'shaping',
        'specifying',
        'planning',
        'ready',
        'in-build',
        'in-review',
        'handover',
        'in-testing',
        'proved',
      ],
      to: ['backlog', 'ready', 'in-build', 'in-review', 'handover', 'in-testing', 'proved'],
    },
  ],
  upstream: [
    {
      kinds: ['slice'],
      from: [
        'backlog',
        'proposed',
        'being-sliced',
        'sliced',
        'committed',
        'shaping',
        'specifying',
        'planning',
        'ready',
      ],
      to: ['proposed', 'being-sliced', 'sliced', 'committed'],
    },
    { kinds: ['slice'], from: ['released', 'closed'], to: ['released', 'closed'] },
    // A feature (an epic) not yet sliced is moved between Proposed and Selected, either way. Once
    // it is sliced its card is gone: its slices are what the board shows and moves.
    { kinds: ['feature'], from: ['backlog', 'proposed', 'being-sliced'], to: ['proposed', 'being-sliced'] },
  ],
  release: [
    {
      kinds: ['slice'],
      from: ['proved', 'deployed', 'released'],
      to: ['proved', 'deployed', 'released'],
    },
    {
      kinds: ['defect'],
      from: ['proved', 'deployed'],
      to: ['proved', 'deployed'],
    },
  ],
};

const isStage = (value: unknown): value is Stage =>
  typeof value === 'string' && (STAGES as readonly string[]).includes(value);

const isKind = (value: unknown): value is MoveKind =>
  typeof value === 'string' && (MOVE_KINDS as readonly string[]).includes(value);

/** The stages a card of that kind at `from` can be moved to on one board, left to right. Never its own. */
export function moveTargets(board: MoveBoard, from: Stage, kind: MoveKind = 'slice'): Stage[] {
  if (!isStage(from) || !isKind(kind) || !Object.hasOwn(LANES, board)) return [];
  const targets = new Set<Stage>();
  for (const lane of LANES[board]) {
    if (!lane.kinds.includes(kind) || !lane.from.includes(from)) continue;
    for (const stage of lane.to) if (stage !== from) targets.add(stage);
  }
  return STAGES.filter((stage) => targets.has(stage));
}

/** Whether some one board has a column for both, for an issue of that kind: the only moves there are. */
export function moveAllowed(from: Stage, to: Stage, kind: MoveKind = 'slice'): boolean {
  if (!isStage(from) || !isStage(to)) return false;
  // A slice's stages are the book's: a client that says Ready, In review or Handover for a slice
  // means planning, in build or in testing, as the trackers' adapters read it.
  const target = kind === 'slice' ? sliceStage(to) : to;
  if (from === target || (kind === 'slice' && sliceStage(from) === target)) return false;
  // An incident is on no board's columns: it is moved from its own page, to any stage its
  // workflow has. Whether the tracker lets it go there is the tracker's to say.
  if (kind === 'incident') return true;
  return MOVE_BOARDS.some((board) => moveTargets(board, from, kind).includes(target));
}

/**
 * What a move would take a limited column to, when that is past its limit: "This takes In build to
 * 4 of 3." Null under the limit and where there is none. It is advice: the person may still go ahead.
 */
export function limitAdvice(
  column: { name: string; count: number; limit: number | null },
  /** How many of what the limit counts the move brings: one, but for a slice whose stories are counted as tasks. */
  adding = 1,
  /** Not everything the move brings could be counted: what is said is then the least it could be. */
  atLeast = false,
): string | null {
  if (adding < 1 || column.limit === null || column.count + adding <= column.limit) return null;
  return `This takes ${column.name} to ${atLeast ? 'at least ' : ''}${column.count + adding} of ${column.limit}.`;
}

/**
 * The most stories of one slice a single request moves or reorders: the most a slice is shown
 * from, or twelve, whichever is smaller. A slice shown from more is changed in the tracker itself.
 */
export const GROUP_MOVE_CAP = Math.min(MAX_GROUPED_FROM, 12);

/** Why a move was not made, as a word. Each has one fixed phrase: Jira's own words never reach a page. */
export const MOVE_REFUSALS = [
  'not_connected',
  'reconnect_needed',
  'bad_issue_key',
  'not_movable',
  'unmapped_stage',
  'stage_not_on_board',
  'no_such_move',
  'move_in_jira',
  'workflow_refused',
  'choose_transition',
  'confirm_labels',
  'move_partial',
  'rank_unavailable',
  'not_a_defect',
  'priority_not_allowed',
  'not_allowed_by_jira',
  'issue_not_found',
  'jira_conflict',
  'jira_unavailable',
  'too_many_requests',
  'move_the_slice',
  'confirm_group',
  'group_refused',
  'group_too_large',
  'grouping_unavailable',
  'nothing_to_move',
  'slice_busy',
  'grouping_busy',
  'jira_busy',
  'changed_meanwhile',
  'owning_team_taken',
  'not_claimable',
  'comment_needed',
] as const;
export type MoveRefusal = (typeof MOVE_REFUSALS)[number];

export const MOVE_PHRASES: Record<MoveRefusal, string> = {
  not_connected: 'Connect your Jira account first, on the Settings page.',
  reconnect_needed:
    'Jira no longer accepts your connection. Connect your Jira account again on the Settings page.',
  bad_issue_key: "That is not an issue of this tracker's project.",
  not_movable: 'Rangefinder does not move this kind of issue: make the change in Jira.',
  unmapped_stage: 'The issue is in a status Rangefinder has no stage for, so it cannot be moved from here.',
  stage_not_on_board: 'That is not a move between two columns of a board.',
  no_such_move: "Jira's workflow offers no such move for you from here.",
  move_in_jira: 'This move needs fields or a screen that only Jira shows: make it in Jira.',
  workflow_refused:
    "Jira's workflow refused this move (a condition or a validator of the transition): make it in Jira.",
  choose_transition: 'Jira offers more than one way to make this move: choose one.',
  confirm_labels: 'This move changes labels on the issue in Jira: confirm it.',
  move_partial: 'Only part of the move was made.',
  rank_unavailable: 'Rank is not available just now, so nothing was reordered.',
  not_a_defect: 'A priority can be set here for defects only.',
  priority_not_allowed: 'That is not a priority Jira allows for this issue.',
  not_allowed_by_jira: 'Jira did not allow it: your account does not have the permission there.',
  issue_not_found: 'Jira has no such issue, or your account cannot see it.',
  jira_conflict: 'Jira refused the change as the issue now stands. Reload and try again.',
  jira_unavailable: 'Jira could not be reached or did not answer. Reload to see what Jira now says.',
  too_many_requests: 'Too many changes in a short time: wait a minute and try again.',
  move_the_slice:
    'This story is one of the stories shown together as a slice: move the slice, and its stories move with it.',
  confirm_group: 'This slice is several tickets in Jira, and they move together: confirm what will change.',
  group_refused: 'Not every ticket of this slice can make this move, so none was changed.',
  group_too_large:
    'This slice is shown from more stories than Rangefinder changes in one go: make the change in Jira.',
  grouping_unavailable:
    'Which stories make up this slice could not be read from Jira just now, so nothing was changed.',
  nothing_to_move: 'Every ticket of this slice is already there or is left as it is: nothing was changed.',
  slice_busy:
    'This slice is being moved by another request just now: wait for it to finish, then look again.',
  grouping_busy:
    'The stories have been read afresh from Jira too often in the last minute: nothing was changed, try again shortly.',
  jira_busy: 'Jira is taking too many requests just now and did not make this change: try again shortly.',
  changed_meanwhile:
    'This ticket was changed in Jira while the move was being made, so it was left as it now is.',
  owning_team_taken:
    'Another team has already claimed this slice in Jira, and what it set is not written over. Nothing was changed. The tracker was not asked who set it or when.',
  not_claimable:
    'This slice has already been claimed or started, so it is not claimed again. Nothing was changed.',
  comment_needed: 'This move breaks a gate. Say why in a comment, and the move goes ahead.',
};

/** A status or transition name as Jira gave it: untrusted, one bounded line, only ever shown as text. */
export const MAX_MOVE_NAME = 100;
const JiraNameSchema = z.string().max(MAX_MOVE_NAME);

/** One issue as the tracker says it stands, read again after a move. */
export const IssueNowSchema = z.object({
  key: z.string().min(1).max(100),
  /** Null when its status maps to no stage. */
  stage: StageSchema.nullable(),
  /** The tracker's own name for the status. */
  status: JiraNameSchema.nullable(),
  priority: z.string().min(1).max(MAX_PRIORITY_NAME).nullable(),
  rank: RankSchema.nullable(),
});
export type IssueNow = z.infer<typeof IssueNowSchema>;

/** One way the workflow offers to make a move, for a person to choose between. */
export const MoveChoiceSchema = z.object({
  /** The transition's id: what is sent back when it is chosen. */
  id: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
  name: JiraNameSchema,
  /** The status it leads to. */
  toStatus: JiraNameSchema,
});
export type MoveChoice = z.infer<typeof MoveChoiceSchema>;
export const MAX_MOVE_CHOICES = 20;

/**
 * What became, or would become, of one ticket of a slice shown from several stories:
 * - before anything is written: `will_move`, `already` (at the stage, left alone), `left` (at or
 *   beyond the stage in the direction of the move, so not moved against it), `skipped` (where no
 *   board moves a slice from to there) and `refused`;
 * - after: `moved`, `partial` (its status changed and its label did not), `failed` (Jira refused
 *   the write, so it is unchanged), `unknown` (Jira did not answer the write) and `not_attempted`.
 */
export const GROUP_MEMBER_OUTCOMES = [
  'will_move',
  'already',
  'left',
  'skipped',
  'refused',
  'moved',
  'partial',
  'failed',
  'unknown',
  'not_attempted',
] as const;
export type GroupMemberOutcome = (typeof GROUP_MEMBER_OUTCOMES)[number];

/**
 * What a move of a slice shown from several stories means for one of them. A story is never
 * moved against the direction of the person's act, and the direction is the slice's own: where
 * it is shown (where the least advanced of its stories stands) against where it is moved to.
 *
 * - Forward: only a story behind the stage moves. One at it is `already` there; one beyond it
 *   is `left` as it is.
 * - Backward: only a story ahead of the stage moves; one at or behind it is left.
 * - A story that would move, but stands where no board moves a slice from to that stage (one
 *   already released, say), is `skipped`: it does not stop the others.
 */
export function groupMemberPart(
  slice: Stage,
  member: Stage,
  target: Stage,
): 'will_move' | 'already' | 'left' | 'skipped' {
  if (member === target) return 'already';
  const forward = stageIndex(target) >= stageIndex(slice);
  const behind = stageIndex(member) < stageIndex(target);
  if (forward ? !behind : behind) return 'left';
  return moveAllowed(member, target, 'slice') ? 'will_move' : 'skipped';
}

const LabelChangesSchema = z.object({
  add: z.array(z.string().max(255)).max(10),
  remove: z.array(z.string().max(255)).max(10),
});

export const MAX_MEMBER_TITLE = 300;

/** One ticket of a grouped slice, in a confirmation, a refusal or an outcome. */
export const GroupMemberSchema = z.object({
  key: z.string().min(1).max(100),
  /** The platform its title names, as the config calls it. Null when that is not known. */
  platform: z.string().max(30).nullable(),
  /** The ticket's own title, as the tracker gave it: untrusted, one bounded line, only ever shown as text. */
  title: z.string().max(MAX_MEMBER_TITLE).nullable().default(null),
  /** The tracker's own name for the status it was in when read. */
  status: z.string().max(MAX_MOVE_NAME).nullable().default(null),
  /** Where it stood when it was read. Null when it could not be read, or has no stage. */
  from: StageSchema.nullable(),
  to: StageSchema,
  outcome: z.enum(GROUP_MEMBER_OUTCOMES),
  /** Why not, as one of the fixed words, where there is a why. */
  reason: z.enum(MOVE_REFUSALS).nullable().default(null),
  /** The fixed phrase for the reason, or what was written, in Rangefinder's own words. */
  said: z.string().max(600).nullable().default(null),
  url: LinkUrlSchema.nullable().default(null),
  /** For a ticket whose workflow offers several ways: the ways. */
  choices: z.array(MoveChoiceSchema).max(MAX_MOVE_CHOICES).default([]),
  /** Exactly the labels the move adds to and takes off this ticket. */
  labels: LabelChangesSchema.nullable().default(null),
});
export type GroupMember = z.infer<typeof GroupMemberSchema>;

/** What stands for exactly one list of changes a person was shown: sent back to say "these, and no others". */
export const GroupPlanSchema = z.string().regex(/^[a-f0-9]{64}$/);

/**
 * A move that Jira accepted. `now` is the issue read again; null when the change was made and the
 * issue could not then be read back, which is never a refusal: `written` says what was written.
 */
export const MoveResponseSchema = z.object({
  now: IssueNowSchema.nullable(),
  /** What was written in Jira, in a sentence of Rangefinder's own. */
  written: z.string().max(400).default(''),
  /** For a slice shown from several stories: every ticket, and what became of it. */
  members: z.array(GroupMemberSchema).max(GROUP_MOVE_CAP).default([]),
  /**
   * What there is to say beside a move that was made, in plain sentences: a gate comment that
   * could not be written on the ticket, a gate-log line that was not written. Empty when nothing.
   */
  beside: z.array(z.string().max(600)).max(10).default([]),
});
export type MoveResponse = z.infer<typeof MoveResponseSchema>;

/** A move that was not made, or not wholly. `message` is one of the fixed phrases, with fixed additions. */
export const MoveRefusedResponseSchema = z.object({
  error: z.enum(MOVE_REFUSALS),
  message: z.string().min(1).max(600),
  /** The issue in the tracker, where the phrase sends the person there. */
  url: LinkUrlSchema.nullable().default(null),
  /** For `choose_transition`. */
  choices: z.array(MoveChoiceSchema).max(MAX_MOVE_CHOICES).default([]),
  /** A few safe words on why, such as "Jira answered 403": never Jira's own text. */
  cause: z.string().max(200).nullable().default(null),
  /** For `confirm_labels`: exactly the labels the move would add and take off. */
  labels: LabelChangesSchema.nullable().default(null),
  /**
   * For a slice shown from several stories: every ticket with what would become, or became, of
   * it. With `confirm_group` it is the list to confirm; with `group_refused`, why nothing was
   * changed; with `move_partial`, which were moved, which was not and which were not attempted.
   */
  members: z.array(GroupMemberSchema).max(GROUP_MOVE_CAP).default([]),
  /** For `confirm_group`: what to send back with the member keys to say that this list was confirmed. */
  plan: GroupPlanSchema.nullable().default(null),
  /** For `owning_team_taken`: the team that already has the slice, shown first. Never written over. */
  taken: z
    .object({
      team: z.string().max(200),
      by: z.string().max(200).nullable(),
      at: z.string().max(40).nullable(),
    })
    .nullable()
    .default(null),
  /**
   * True when something was, or may have been, written in Jira before this was said: the page
   * then reads the board again. False for a refusal made before any write.
   */
  changed: z.boolean().default(false),
  /**
   * The gates the move breaks, each with its reason, where a comment is needed before it is made:
   * with `comment_needed`, and with `confirm_group` and `confirm_labels` so that one confirmation
   * answers both. Nothing was moved. Sent back as `gates` (the ids) with `comment`.
   */
  gates: z.array(BrokenGateSchema).max(MAX_BROKEN_GATES).default([]),
  /**
   * Right-sizing at the pull: the one question asked when a slice is moved into In build, where
   * it has not been answered yet. With `comment_needed` and whatever else one confirmation
   * answers. Sent back as `rightSize` (yes, no or not-sure). Nothing was moved.
   */
  rightSize: z.object({ question: z.string().min(1).max(200), offer: z.string().min(1).max(300) }).optional(),
});
export type MoveRefusedResponse = z.infer<typeof MoveRefusedResponseSchema>;

/** The priorities the tracker allows for one defect, for the person asking. */
export const PrioritiesResponseSchema = z.object({
  current: z.string().min(1).max(MAX_PRIORITY_NAME).nullable(),
  allowed: z.array(z.string().min(1).max(MAX_PRIORITY_NAME)).max(50),
});
export type PrioritiesResponse = z.infer<typeof PrioritiesResponseSchema>;

/**
 * A person's own connection to the tracker, as that person may see it. Never a token, and never
 * anybody else's.
 */
export const ConnectionResponseSchema = z.object({
  /** False when the config file does not switch moves on: nothing else here then means anything. */
  enabled: z.boolean(),
  /** Whether this person can move work now. */
  connected: z.boolean(),
  /** How: Atlassian's own sign-in, their own token, or (one person's own machine) the account the config names. */
  via: z.enum(['token', 'oauth', 'configured-account', 'sample-data']).nullable().default(null),
  /** The tracker's name for the account connected. */
  displayName: z.string().max(200).nullable().default(null),
  /** True when the tracker has since refused the credential: it must be connected again. */
  needsReconnect: z.boolean().default(false),
  /**
   * When an Atlassian sign-in lapses if it is not used again (an ISO time), or null: a pasted
   * token's end is not something Jira lets us see. Using the connection renews it.
   */
  lapsesAt: z.string().max(40).nullable().default(null),
  /** True when it lapses within two weeks: the page, and the boards, then say so. */
  lapsesSoon: z.boolean().default(false),
  /** Why nobody can connect here, when moves are on and that is so: no store, say. */
  unavailable: z.string().max(300).nullable().default(null),
  /** Whether an account with another email than the person's may be connected. */
  otherEmailAllowed: z.boolean().default(false),
  /** Whether "Connect with Atlassian" is offered: the config file has an OAuth app for it. */
  oauthAvailable: z.boolean().default(false),
  /** For admins only: how many people are connected. Null for anyone else. */
  connectedPeople: z.number().int().min(0).nullable().default(null),
});
export type ConnectionResponse = z.infer<typeof ConnectionResponseSchema>;

export const CONNECTION_REFUSALS = {
  moves_off: 'Moving work from the boards is not switched on here.',
  no_store: 'Nobody can connect here yet: the deployment has no store to keep a connection in.',
  store_unavailable: 'The store could not be used just now. Try again.',
  bad_token: 'That does not look like an API token.',
  token_refused: 'Jira did not accept that token for that account.',
  email_mismatch:
    'That token belongs to a Jira account with another email address than the one you signed in with.',
  email_unknown:
    'Jira did not say which email address that account has, so it cannot be matched with the one you signed in with.',
  jira_unavailable: 'Jira could not be reached to check the token. Nothing was saved.',
  oauth_not_set_up: 'Connecting with Atlassian is not set up here.',
  oauth_state: 'That sign-in did not start from here, was already used, or took too long. Start it again.',
  oauth_refused: 'Atlassian did not complete the sign-in. Nothing was saved.',
  oauth_wrong_site: 'That grant is not for the Jira site this deployment uses. Nothing was saved.',
  not_connected: 'You have no connection to remove.',
  connection_unreadable: 'Your connection could not be read. Connect again.',
  too_many_requests: 'Too many attempts in a short time: wait a minute and try again.',
} as const;
export type ConnectionRefusal = keyof typeof CONNECTION_REFUSALS;

/** Right-sizing at the pull: the question, the answers, and the words that go with them. */
export const RIGHT_SIZE_QUESTION = 'Can this get from planning to proved in a week or two?';
export const RightSizeAnswerSchema = z.enum(['yes', 'no', 'not-sure']);
export type RightSizeAnswer = z.infer<typeof RightSizeAnswerSchema>;
export const RIGHT_SIZE_WORDS: Record<RightSizeAnswer, string> = {
  yes: 'yes',
  no: 'no',
  'not-sure': 'not sure',
};
export const RIGHT_SIZE_OFFER =
  'If it is not, mark the slice card too big on the slice’s page, so that it is sliced again before it is started.';
export const RIGHT_SIZE_AFTER =
  'If it is too big, mark the slice card too big on the slice’s page, so that it is sliced again.';
/** The one line of the slice's gate log that keeps the answer. No number, and nothing estimated. */
export const rightSizeLine = (answer: RightSizeAnswer): string =>
  `Right size at the pull: "${RIGHT_SIZE_QUESTION}" answered ${RIGHT_SIZE_WORDS[answer]}.`;
/** Why "no" or "not sure" asks for a comment, as the too-big gate does. */
export const rightSizeReason = (answer: RightSizeAnswer): string =>
  `You answered "${RIGHT_SIZE_WORDS[answer]}" to "${RIGHT_SIZE_QUESTION}" A slice that is too big is sliced again before it is started.`;
