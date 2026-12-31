import { z } from 'zod';
import { CloudSpaceViewSchema } from './cloud-spaces.js';
import {
  CLOUD_SESSION_ID,
  type HandoffLine,
  HandoffLineSchema,
  type HandoffRecord,
  MAX_BRANCH_CHARS,
  MAX_HANDOFF_COMMENT,
  MAX_HANDOFF_REASON,
} from './handoff.js';

/**
 * Handing work to a cloud-agents run (docs/handoff.md, "In the cloud"). Rangefinder builds the
 * pack, asks cloud-agents to start a session on a branch of its own and send the pack, and reads
 * back one summary of what happened. Rangefinder itself never pushes, opens a pull request, moves
 * a ticket or merges: cloud-agents pushes the branch and opens a DRAFT pull request, and a person
 * does everything after that with their own tools.
 *
 * What this file holds is pure: the shape of what cloud-agents answers, the third proof status
 * ("captured by the runner"), and the rules that turn an answer into the words and states a page
 * shows. Nothing here reads a network, a clock or a secret, so a browser can load it.
 */

// ── The third proof status ───────────────────────────────────────────────────────────────

/** What a run's captured material is called. Beside "stand-in" and "real", and never "verified". */
export const CAPTURED_BY_RUNNER = 'captured-by-runner' as const;
export const CAPTURED_BY_RUNNER_LABEL = 'captured by the runner';
export const CAPTURED_BY_RUNNER_NOTE =
  'Captured by the runner: it shows what happened and verifies nothing. It counts for nothing in a ready condition. Only a person’s answers to the tester’s two questions do, and the review of the pull request is still the check.';

export const PROOF_STATUSES = ['stand-in', 'real', CAPTURED_BY_RUNNER] as const;
export const ProofStatusSchema = z.enum(PROOF_STATUSES);
export type ProofStatus = z.infer<typeof ProofStatusSchema>;

/**
 * What a page is told of captured material. `verified` and `countsTowardReady` are the literal
 * `false`: the schema cannot hold anything else, so no code can produce, store or show a captured
 * run as verified or as meeting a ready condition without failing to compile and to parse.
 */
export const CapturedProofSchema = z.strictObject({
  status: z.literal(CAPTURED_BY_RUNNER),
  label: z.literal(CAPTURED_BY_RUNNER_LABEL),
  verified: z.literal(false),
  countsTowardReady: z.literal(false),
  note: z.literal(CAPTURED_BY_RUNNER_NOTE),
});
export type CapturedProof = z.infer<typeof CapturedProofSchema>;

/** Always the same, whatever cloud-agents said: it is a constant of this side, never read from the answer. */
export const CAPTURED_PROOF: CapturedProof = Object.freeze({
  status: CAPTURED_BY_RUNNER,
  label: CAPTURED_BY_RUNNER_LABEL,
  verified: false,
  countsTowardReady: false,
  note: CAPTURED_BY_RUNNER_NOTE,
});

/**
 * Whether a status names evidence that proves something against a system. "Captured by the
 * runner" never does: it is a record of what a run did, and the ready conditions and the evidence
 * of a release take nothing from it.
 */
export function isEvidenceStatus(status: ProofStatus): boolean {
  return status !== CAPTURED_BY_RUNNER;
}

/** How a status is said in a sentence. */
export const PROOF_STATUS_WORDS: Record<ProofStatus, string> = {
  'stand-in': 'against a stand-in',
  real: 'against the real system',
  [CAPTURED_BY_RUNNER]: CAPTURED_BY_RUNNER_LABEL,
};

// ── The branch cloud-agents accepts ──────────────────────────────────────────────────────

/**
 * Why cloud-agents would refuse this branch for a hand-off token, or null when it would not. Its
 * rule (`CloudAgents.Handoff.branchProblem`) is narrower than Rangefinder's own branch shape:
 * `rf/<key>-<number>-<slug>`, the key a letter then letters and digits (at most 16 characters),
 * the number 1 to 9 digits, the slug lower-case words joined by single hyphens, 1 to 60 characters.
 * Checked here so a person is told in words, before anything is sent.
 */
export function cloudBranchProblem(branch: string): string | null {
  const shape =
    'cloud-agents accepts only branches shaped rf/<ticket-key>-<number>-<slug>, with a key of letters and digits (at most 16), a number of at most 9 digits and a lower-case slug';
  const m = /^rf\/([A-Za-z][A-Za-z0-9]{0,15})-(\d{1,9})-([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(branch);
  if (m === null) return `${shape}. This ticket’s branch does not fit.`;
  if ((m[3] ?? '').length > 60) return `${shape}. The slug of this branch is too long.`;
  return null;
}

// ── What cloud-agents answers ────────────────────────────────────────────────────────────

const decimal = z.union([
  z
    .string()
    .regex(/^\d{1,9}$/)
    .transform(Number),
  z.number().int().min(0).max(999_999_999),
]);

const PushRecordedSchema = z.object({
  recorded: z.literal(true),
  status: z.string().max(40),
  code: z.string().max(80),
  message: z.string().max(2000).optional(),
});
const PushNotRecordedSchema = z.object({
  recorded: z.literal(false),
  /** `pending`, `in_progress`, `not_recorded` or `unknown`; any other word is read as unknown. */
  state: z.string().max(40),
  attempts: z.number().int().min(0).max(1000).optional(),
  maxAttempts: z.number().int().min(0).max(1000).optional(),
  lastCode: z.string().max(80).optional(),
});

/**
 * `GET /api/sessions/{id}/handoff-summary`, as far as Rangefinder reads it. Not strict: a field
 * cloud-agents adds later is ignored, and one Rangefinder does not read is never trusted. The
 * `proof` block it sends is not read at all: the proof status here is a constant of this side.
 */
export const CloudSummarySchema = z.object({
  sessionId: z.string().regex(CLOUD_SESSION_ID),
  repoUrl: z.string().max(500).optional(),
  run: z.object({ status: z.string().max(40), running: z.boolean() }),
  branch: z.object({
    name: z.string().max(200),
    pushed: z.boolean(),
    commitsAhead: z.number().int().min(0).max(1_000_000).nullable().optional(),
    sha: z.string().max(64).nullable().optional(),
  }),
  pullRequest: z
    .object({ number: z.number().int().min(1), url: z.string().max(500), draft: z.boolean() })
    .nullable()
    .optional(),
  push: z.discriminatedUnion('recorded', [PushRecordedSchema, PushNotRecordedSchema]),
  ledger: z
    .object({
      total: decimal.optional(),
      inProgress: decimal.optional(),
      done: decimal.optional(),
      blocked: decimal.optional(),
      needsHuman: decimal.optional(),
      pendingReview: decimal.optional(),
      blockingCount: decimal.optional(),
      undeclaredCount: decimal.optional(),
      pendingFeedback: decimal.optional(),
    })
    .optional(),
  capture: z.object({
    chain: z.string().max(20),
    eventsChecked: z.number().int().min(0).max(1_000_000_000),
    truncated: z.boolean().optional(),
  }),
});
export type CloudSummary = z.infer<typeof CloudSummarySchema>;

// ── States ───────────────────────────────────────────────────────────────────────────────

/**
 * Where a cloud run stands, from cloud-agents' own summary and nothing else.
 *
 *  - `in_progress`: the run is going, or its end-of-run push is queued or being made. Not "not pushed".
 *  - `pushed`: the branch reached the remote and cloud-agents opened (or found) a draft pull request.
 *  - `pushed_no_pr`: the branch reached the remote and no pull request was opened or found.
 *  - `nothing_to_push`: the run ended with no commit ahead of the default branch.
 *  - `push_failed`: cloud-agents tried to push, or refused to, and said so.
 *  - `unknown`: nothing says the branch was pushed and nothing says it was not. Never read as pushed.
 */
export const CLOUD_RUN_STATES = [
  'in_progress',
  'pushed',
  'pushed_no_pr',
  'nothing_to_push',
  'push_failed',
  'unknown',
] as const;
export type CloudRunState = (typeof CLOUD_RUN_STATES)[number];

export const CLOUD_RUN_WORDS: Record<CloudRunState, string> = {
  in_progress: 'The run is in progress, or its branch is still being pushed.',
  pushed: 'The run ended and cloud-agents pushed the branch and opened a draft pull request.',
  pushed_no_pr: 'The run ended and cloud-agents pushed the branch. No draft pull request is shown for it.',
  nothing_to_push: 'The run ended with no commit to push.',
  push_failed: 'The run ended and cloud-agents did not push the branch.',
  unknown:
    'It is not known whether the branch was pushed: cloud-agents has recorded no push for this run. It is not shown as pushed.',
};

const PUSHED_STATUSES = new Set(['draft_opened', 'draft_exists', 'pushed_no_pr']);

/** The push words cloud-agents uses when a push step ran and failed or was refused. */
const FAILED_PUSH_STATUSES = new Set(['failed', 'refused']);

/**
 * The state of a run. Only a push cloud-agents recorded, with its own flag that the branch was
 * pushed, is `pushed`: a push that is not recorded (`not_recorded`, `unknown`, or a word this
 * code does not know) is `unknown`, and a push queued or in progress, or a run that is still
 * going, is `in_progress`.
 */
export function cloudRunState(summary: CloudSummary): CloudRunState {
  if (summary.run.running) return 'in_progress';
  const push = summary.push;
  if (!push.recorded)
    return push.state === 'pending' || push.state === 'in_progress' ? 'in_progress' : 'unknown';
  if (PUSHED_STATUSES.has(push.status)) {
    // Both must say so. One that does not agree with the other is not taken for a push.
    if (!summary.branch.pushed) return 'unknown';
    return push.status === 'pushed_no_pr' || !hasPullRequest(summary) ? 'pushed_no_pr' : 'pushed';
  }
  if (push.status === 'nothing_to_push') return 'nothing_to_push';
  if (FAILED_PUSH_STATUSES.has(push.status)) return 'push_failed';
  return 'unknown';
}

const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
const cut = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** A pull request link that is shown: https, one line, no credentials. Anything else is not shown. */
function shownPullRequest(summary: CloudSummary): { number: number; url: string; draft: true } | null {
  const pr = summary.pullRequest;
  if (pr === null || pr === undefined) return null;
  let url: URL;
  try {
    url = new URL(pr.url);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || /[\s\p{Cc}]/u.test(pr.url)) {
    return null;
  }
  // cloud-agents only ever opens a draft: a pull request it did not say was a draft is not shown as ours.
  if (pr.draft !== true) return null;
  return { number: pr.number, url: pr.url, draft: true };
}

const hasPullRequest = (summary: CloudSummary): boolean => shownPullRequest(summary) !== null;

export const CHAIN_STATES = ['none', 'verified', 'broken', 'partial', 'unknown'] as const;
export type ChainState = (typeof CHAIN_STATES)[number];
const chainOf = (word: string): ChainState =>
  (CHAIN_STATES as readonly string[]).includes(word) && word !== 'unknown' ? (word as ChainState) : 'unknown';

export const CHAIN_WORDS: Record<ChainState, string> = {
  none: 'Nothing was captured, so there is no chain to check.',
  verified:
    'The captured chain of events is intact. That says it was not altered after capture, not that the work is right.',
  broken: 'The captured chain of events does not check out: an event was altered, reordered or is missing.',
  partial: 'The first events of the captured chain check out; more were captured than one check reads.',
  unknown: 'cloud-agents gave no chain check Rangefinder can read.',
};

/** The ledger as counts, or null when cloud-agents sent none. */
export const CloudLedgerViewSchema = z.strictObject({
  total: z.number().int().min(0).nullable(),
  inProgress: z.number().int().min(0).nullable(),
  done: z.number().int().min(0).nullable(),
  blocked: z.number().int().min(0).nullable(),
  needsHuman: z.number().int().min(0).nullable(),
  pendingReview: z.number().int().min(0).nullable(),
  blockingCount: z.number().int().min(0).nullable(),
  undeclaredCount: z.number().int().min(0).nullable(),
  pendingFeedback: z.number().int().min(0).nullable(),
});
export type CloudLedgerView = z.infer<typeof CloudLedgerViewSchema>;

export const CloudRunViewSchema = z.strictObject({
  session: z.string().regex(CLOUD_SESSION_ID),
  state: z.enum(CLOUD_RUN_STATES),
  words: z.string().max(400),
  /** The run's own status, as cloud-agents names it (IDLE, RUNNING, WARM). Shown, never decided on. */
  runStatus: z.string().max(40),
  branch: z.string().max(MAX_BRANCH_CHARS),
  /** True only for a recorded push that cloud-agents says reached the remote. */
  pushed: z.boolean(),
  /** Commits ahead of the default branch. Null where cloud-agents could not count them. */
  commitsAhead: z.number().int().min(0).nullable(),
  /** The draft pull request cloud-agents opened. Null when it opened none, or the address was not a safe one to show. */
  pullRequest: z
    .strictObject({ number: z.number().int().min(1), url: z.string().max(500), draft: z.literal(true) })
    .nullable(),
  /** Why a push failed or was refused: cloud-agents' short code, never its free text. */
  pushCode: z.string().max(80).nullable(),
  ledger: CloudLedgerViewSchema.nullable(),
  capture: z.strictObject({
    chain: z.enum(CHAIN_STATES),
    words: z.string().max(300),
    eventsChecked: z.number().int().min(0),
    truncated: z.boolean(),
  }),
  proof: CapturedProofSchema,
  /** A line saying how this session ended is already on the ticket. */
  recorded: z.boolean(),
  /** The run has ended in a state that can be written on the ticket now. */
  recordable: z.boolean(),
});
export type CloudRunView = z.infer<typeof CloudRunViewSchema>;

const CODE = /^[a-z0-9_]{1,80}$/;

/** What a page shows of cloud-agents' summary. Every word here is fixed on this side or a count or a short code. */
export function cloudRunView(summary: CloudSummary, recorded: boolean): CloudRunView {
  const state = cloudRunState(summary);
  const push = summary.push;
  const l = summary.ledger;
  const pushed = state === 'pushed' || state === 'pushed_no_pr';
  const ahead = summary.branch.commitsAhead;
  return {
    session: summary.sessionId,
    state,
    words: CLOUD_RUN_WORDS[state],
    runStatus: cut(oneLine(summary.run.status), 40),
    branch: cut(oneLine(summary.branch.name), MAX_BRANCH_CHARS),
    pushed,
    commitsAhead: pushed || state === 'nothing_to_push' ? (ahead ?? null) : null,
    pullRequest: pushed ? shownPullRequest(summary) : null,
    pushCode: push.recorded && CODE.test(push.code) && push.code !== 'ok' ? push.code : null,
    ledger:
      l === undefined
        ? null
        : {
            total: l.total ?? null,
            inProgress: l.inProgress ?? null,
            done: l.done ?? null,
            blocked: l.blocked ?? null,
            needsHuman: l.needsHuman ?? null,
            pendingReview: l.pendingReview ?? null,
            blockingCount: l.blockingCount ?? null,
            undeclaredCount: l.undeclaredCount ?? null,
            pendingFeedback: l.pendingFeedback ?? null,
          },
    capture: {
      chain: chainOf(summary.capture.chain),
      words: CHAIN_WORDS[chainOf(summary.capture.chain)],
      eventsChecked: summary.capture.eventsChecked,
      truncated: summary.capture.truncated === true,
    },
    // A constant of this side, whatever the answer said.
    proof: CAPTURED_PROOF,
    recorded,
    recordable: !recorded && cloudEndOf(summary) !== null,
  };
}

// ── What is written on the ticket when a run ends ────────────────────────────────────────

/**
 * The line that says how a run ended, or null when it has not ended in a way worth writing. Only
 * a push cloud-agents recorded is written (`finished`, with the commits it counted, or `failed`
 * with a reason in Rangefinder's own words). A run that is going, and a run whose push is not
 * known, write nothing: a ticket never says an unknown was a success or a failure.
 */
export function cloudEndOf(
  summary: CloudSummary,
): { event: 'finished'; commits?: number } | { event: 'failed'; reason: string } | null {
  const state = cloudRunState(summary);
  const ahead = summary.branch.commitsAhead;
  if (state === 'pushed' || state === 'pushed_no_pr') {
    return typeof ahead === 'number' ? { event: 'finished', commits: ahead } : { event: 'finished' };
  }
  if (state === 'nothing_to_push') return { event: 'finished', commits: 0 };
  if (state === 'push_failed') {
    const code = summary.push.recorded && CODE.test(summary.push.code) ? summary.push.code : 'no_code';
    return {
      event: 'failed',
      reason: cut(`The run ended and cloud-agents did not push the branch (${code}).`, MAX_HANDOFF_REASON),
    };
  }
  return null;
}

/** The preset a line carries when it is a plan DRAFT asked of a read-only planner session (docs/design/cloud-spaces.md). */
export const CLOUD_PLANNER_PRESET = 'cloud-agents-planner';

/** The cloud lines of a record that are work handed off, in the order they were made. A planner session's lines are not these. */
export function cloudLines(record: HandoffRecord | null): HandoffLine[] {
  return (record?.lines ?? []).filter((one) => one.mode === 'cloud' && one.preset !== CLOUD_PLANNER_PRESET);
}

/** The lines of plan drafts asked of a planner session in the cloud, in the order they were made. */
export function plannerLines(record: HandoffRecord | null): HandoffLine[] {
  return (record?.lines ?? []).filter((one) => one.mode === 'cloud' && one.preset === CLOUD_PLANNER_PRESET);
}

/** The record with its cloud lines taken out: what the local hand-off, which knows nothing of them, reads. */
export function withoutCloudLines(record: HandoffRecord | null): HandoffRecord | null {
  if (record === null) return null;
  return { ...record, lines: record.lines.filter((one) => one.mode !== 'cloud') };
}

/** The record with only its cloud lines: what the cloud hand-off reads. */
export function onlyCloudLines(record: HandoffRecord | null): HandoffRecord | null {
  if (record === null) return null;
  return { ...record, lines: cloudLines(record) };
}

/** The last cloud `started` line for a ticket, or null. */
export function lastCloudStart(record: HandoffRecord | null, key: string): HandoffLine | null {
  return cloudLines(record).findLast((one) => one.key === key && one.event === 'started') ?? null;
}

/** Whether a line saying how the session ended is already on the ticket. */
export function cloudEndRecorded(record: HandoffRecord | null, key: string, session: string): boolean {
  return cloudLines(record).some(
    (one) =>
      one.key === key && one.session === session && (one.event === 'finished' || one.event === 'failed'),
  );
}

// ── What a person sends and what a page is shown ─────────────────────────────────────────

/** What a person sends to start a hand-off in the cloud. */
export const CloudHandoffStartSchema = z.strictObject({
  /** A task of the slice. Left out, the slice itself is handed off. */
  task: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_]{0,49}-\d{1,12}$/)
    .optional(),
  /** The person's words, when the hand-off gate asks. */
  comment: z.string().max(MAX_HANDOFF_COMMENT).optional(),
  /** "Start another anyway": the person ticked it. */
  startAnother: z.boolean().optional(),
});
export type CloudHandoffStart = z.infer<typeof CloudHandoffStartSchema>;

/** What a person sends to ask how a run is going and have its ending written on the ticket. */
export const CloudHandoffCheckSchema = z.strictObject({
  task: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_]{0,49}-\d{1,12}$/)
    .optional(),
});
export type CloudHandoffCheck = z.infer<typeof CloudHandoffCheckSchema>;

export const CLOUD_PROBLEM_CODES = [
  'token_not_set',
  'token_invalid',
  'token_expired',
  'token_revoked',
  'minter_inactive',
  'token_rejected',
  'route_not_allowed',
  'frozen',
  'forbidden',
  'session_cap',
  'throttled',
  'busy',
  'refused',
  'not_found',
  'unavailable',
  'unreachable',
  'timeout',
  'bad_answer',
  'plan_not_approved',
  'space_closed',
  'space_not_found',
  'spaces_unavailable',
] as const;
export type CloudProblemCode = (typeof CLOUD_PROBLEM_CODES)[number];

export const CloudHandoffViewSchema = z.strictObject({
  /** The ticket asked about: a slice's key, or a task's. */
  key: z.string().min(1).max(100),
  kind: z.enum(['slice', 'task']),
  /** Whether cloud hand-off is switched on here at all. When it is not, nothing else here means anything. */
  enabled: z.boolean(),
  available: z.boolean(),
  /** In plain words, why not. */
  reason: z.string().max(600).nullable(),
  repo: z.string().max(200).nullable(),
  /** The branch the next cloud hand-off would be made on. */
  branch: z.string().max(MAX_BRANCH_CHARS).nullable(),
  gates: z
    .array(z.strictObject({ id: z.string().max(40), name: z.string().max(100), reason: z.string().max(300) }))
    .max(2),
  startAnotherNeeded: z.boolean(),
  /** This ticket's cloud lines, oldest first, at most the last ten. */
  lines: z.array(HandoffLineSchema).max(10),
  olderLines: z.number().int().min(0),
  unreadable: z.string().max(600).nullable(),
  /** The latest cloud run of this ticket, as cloud-agents last said. Null before one is started or when it could not be read. */
  run: CloudRunViewSchema.nullable(),
  /** Why the run could not be read just now, as a state a person can act on. Null when it was read. */
  problem: z.strictObject({ code: z.enum(CLOUD_PROBLEM_CODES), words: z.string().max(600) }).nullable(),
  notes: z.array(z.string().max(600)).max(10),
  /** The slice's space in cloud-agents, where `handoff.cloud.spaces.enabled` is on. Left out otherwise. */
  space: CloudSpaceViewSchema.nullable().optional(),
});
export type CloudHandoffView = z.infer<typeof CloudHandoffViewSchema>;

/**
 * The most bytes cloud-agents takes in one message (`maxPromptLen` in its sessions handler). A pack
 * over it is refused here, in words, before a session is made: cloud-agents would answer 400 once the
 * session existed, and leave an empty one behind.
 */
export const CLOUD_MAX_PROMPT_BYTES = 131_072;

/** Why a pack cannot be sent as one message, or null when it can. */
export function cloudPackProblem(pack: string): string | null {
  const bytes = new TextEncoder().encode(pack).byteLength;
  return bytes > CLOUD_MAX_PROMPT_BYTES
    ? `The pack is ${bytes} bytes, and cloud-agents takes at most ${CLOUD_MAX_PROMPT_BYTES} in one message. Hand off one task of the slice instead of the whole slice, or shorten the slice’s intent.`
    : null;
}

/** A start of a cloud hand-off whose ending was not written is taken to have ended without a word after this long. */
export const CLOUD_FRESH_MS = 2 * 60 * 60_000;
