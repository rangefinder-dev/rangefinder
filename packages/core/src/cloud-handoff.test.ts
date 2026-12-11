import { expect, test } from 'vitest';
import {
  CAPTURED_BY_RUNNER,
  CAPTURED_PROOF,
  CapturedProofSchema,
  CLOUD_MAX_PROMPT_BYTES,
  type CloudSummary,
  CloudSummarySchema,
  cloudBranchProblem,
  cloudEndOf,
  cloudPackProblem,
  cloudRunState,
  cloudRunView,
  isEvidenceStatus,
  PROOF_STATUS_WORDS,
} from './cloud-handoff.js';
import { handoffLineWords } from './handoff.js';

const summary = (over: Record<string, unknown> = {}): CloudSummary =>
  CloudSummarySchema.parse({
    sessionId: 'sess_1',
    repoUrl: 'https://github.com/acme/web',
    run: { status: 'IDLE', running: false },
    branch: { name: 'rf/CLAIM-2-x', pushed: true, commitsAhead: 2, sha: null },
    pullRequest: { number: 3, url: 'https://github.com/acme/web/pull/3', draft: true },
    push: { recorded: true, status: 'draft_opened', code: 'ok' },
    ledger: { total: '1', done: '1', blocked: '0', needsHuman: '0', pendingReview: '0', blockingCount: '0' },
    capture: { chain: 'verified', eventsChecked: 3, truncated: false },
    ...over,
  });
const unrecorded = (state: string) => ({ push: { recorded: false, state } });

test('the branch rule is cloud-agents’, not Rangefinder’s looser one', () => {
  expect(cloudBranchProblem('rf/CLAIM-2-see-the-status')).toBeNull();
  for (const bad of [
    'rf/CLAIM_2-x',
    'CLAIM-2-x',
    'rf/CLAIM-2',
    'rf/CLAIM-2-Upper',
    'rf/CLAIM-2-a--b',
    'rf/ABCDEFGHIJKLMNOPQ-2-x',
    `rf/A-1-${'a'.repeat(61)}`,
  ]) {
    expect(cloudBranchProblem(bad), bad).not.toBeNull();
  }
});

test('captured by the runner is a status of its own and is not evidence', () => {
  expect(CAPTURED_PROOF.status).toBe(CAPTURED_BY_RUNNER);
  expect(CAPTURED_PROOF.verified).toBe(false);
  expect(CAPTURED_PROOF.countsTowardReady).toBe(false);
  expect(isEvidenceStatus(CAPTURED_BY_RUNNER)).toBe(false);
  expect(isEvidenceStatus('real')).toBe(true);
  expect(PROOF_STATUS_WORDS[CAPTURED_BY_RUNNER]).toMatch(/captured by the runner/i);
  expect(PROOF_STATUS_WORDS[CAPTURED_BY_RUNNER]).not.toMatch(/verified/i);
  // The shape cannot carry a claim that it counts.
  expect(CapturedProofSchema.safeParse({ ...CAPTURED_PROOF, verified: true }).success).toBe(false);
  expect(CapturedProofSchema.safeParse({ ...CAPTURED_PROOF, countsTowardReady: true }).success).toBe(false);
});

test.each([
  [
    'a running run',
    { run: { status: 'RUNNING', running: true }, ...unrecorded('not_recorded') },
    'in_progress',
  ],
  ['push pending', unrecorded('pending'), 'in_progress'],
  ['push in progress', unrecorded('in_progress'), 'in_progress'],
  ['push not recorded', unrecorded('not_recorded'), 'unknown'],
  ['push unknown', unrecorded('unknown'), 'unknown'],
  ['a word never seen', unrecorded('whatever'), 'unknown'],
  ['draft opened', {}, 'pushed'],
  [
    'pushed without a PR',
    { push: { recorded: true, status: 'pushed_no_pr', code: 'ok' }, pullRequest: null },
    'pushed_no_pr',
  ],
  [
    'nothing to push',
    {
      push: { recorded: true, status: 'nothing_to_push', code: 'ok' },
      branch: { name: 'rf/CLAIM-2-x', pushed: false, commitsAhead: 0, sha: null },
    },
    'nothing_to_push',
  ],
  ['failed', { push: { recorded: true, status: 'failed', code: 'auth' } }, 'push_failed'],
  ['refused', { push: { recorded: true, status: 'refused', code: 'x' } }, 'push_failed'],
  [
    'a pushed status with the branch not pushed',
    { branch: { name: 'rf/CLAIM-2-x', pushed: false, commitsAhead: 2, sha: null } },
    'unknown',
  ],
])('%s is %s', (_, over, state) => {
  expect(cloudRunState(summary(over))).toBe(state);
});

test('only a pushed, failed or nothing-to-push end is written on the ticket, and never an unknown', () => {
  expect(cloudEndOf(summary())).toEqual({ event: 'finished', commits: 2 });
  expect(cloudEndOf(summary({ push: { recorded: true, status: 'nothing_to_push', code: 'ok' } }))).toEqual({
    event: 'finished',
    commits: 0,
  });
  expect(cloudEndOf(summary({ push: { recorded: true, status: 'failed', code: 'auth' } }))).toMatchObject({
    event: 'failed',
    reason: expect.stringContaining('auth'),
  });
  for (const state of ['pending', 'in_progress', 'not_recorded', 'unknown']) {
    expect(cloudEndOf(summary(unrecorded(state))), state).toBeNull();
  }
});

test('a pull request is shown only when it is a draft on an https address with no sign-in', () => {
  expect(cloudRunView(summary(), true).pullRequest).toMatchObject({ number: 3 });
  for (const pullRequest of [
    { number: 3, url: 'http://github.com/a/b/pull/3', draft: true },
    { number: 3, url: 'https://u:p@github.com/a/b/pull/3', draft: true },
    { number: 3, url: 'javascript:alert(1)', draft: true },
  ]) {
    expect(cloudRunView(summary({ pullRequest }), true).pullRequest, pullRequest.url).toBeNull();
  }
});

test('the view never says verified, whatever the server said', () => {
  const view = cloudRunView(
    summary({ proof: { status: 'captured_by_runner', verified: true, countsTowardReady: true } }),
    true,
  );
  expect(view.proof).toEqual(CAPTURED_PROOF);
  expect(JSON.stringify(view)).not.toMatch(/"verified":true/);
});

test('a cloud line reads in words that name cloud-agents and the session, not a worktree', () => {
  const words = handoffLineWords({
    at: '2026-01-01T00:00:00.000Z',
    key: 'CLAIM-2',
    event: 'started',
    mode: 'cloud',
    preset: 'cloud-agents',
    branch: 'rf/CLAIM-2-x',
    session: 'sess_1',
  });
  expect(words).toMatch(/cloud-agents/);
  expect(words).not.toMatch(/worktree/i);
});

test('a pack over what cloud-agents takes in one message is refused, counted in bytes', () => {
  expect(cloudPackProblem('x'.repeat(CLOUD_MAX_PROMPT_BYTES))).toBeNull();
  expect(cloudPackProblem('x'.repeat(CLOUD_MAX_PROMPT_BYTES + 1))).toMatch(/at most/);
  expect(cloudPackProblem('é'.repeat(CLOUD_MAX_PROMPT_BYTES / 2 + 1))).not.toBeNull();
});
