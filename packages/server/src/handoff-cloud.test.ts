import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { InMemoryAgentDispatch, sampleCloudSummary } from '@rangefinder-dev/adapter-memory';
import {
  compose,
  type Deps,
  loadConfig,
  RangefinderConfigSchema,
  UnconfiguredDispatch,
} from '@rangefinder-dev/compose';
import {
  CAPTURED_BY_RUNNER,
  CAPTURED_BY_RUNNER_LABEL,
  type CloudHandoffView,
  CloudHandoffViewSchema,
  type CloudSummary,
  HandoffViewSchema,
} from '@rangefinder-dev/core';
import { dispatchUnavailable } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';

// Never a real cloud-agents: the dispatch is always the one held in memory, and the token is a made-up string.
const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const TOKEN = 'rf_unit-test-token-0123456789';
const REPO_URL = 'https://github.com/acme/claims-service';

function world(
  over: {
    cloud?: boolean;
    local?: boolean;
    specify?: boolean;
    repos?: Record<string, string>;
    writes?: boolean;
    unconfigured?: boolean;
  } = {},
) {
  const config = RangefinderConfigSchema.parse({
    ...loadConfig(DEMO),
    modules: { ...loadConfig(DEMO).modules, plan: true, specify: over.specify ?? false },
    ...(over.cloud === false && over.local !== true
      ? {}
      : {
          handoff: {
            enabled: over.local === true,
            ...(over.local === true ? { mode: 'paste', repos: ['insurer/claims-service'] } : {}),
            ...(over.cloud === false
              ? {}
              : {
                  cloud: {
                    enabled: true,
                    baseUrl: 'https://cloud-agents.example',
                    tokenEnv: 'CLOUD_AGENTS_TOKEN',
                    repos: over.repos ?? { 'insurer/claims-service': REPO_URL },
                  },
                }),
          },
        }),
    ...(over.local === true ? { plan: { draft: { checkouts: { 'insurer/claims-service': '/tmp' } } } } : {}),
  });
  const deps: Deps = compose(config, over.unconfigured ? {} : { CLOUD_AGENTS_TOKEN: TOKEN });
  const dispatch = new InMemoryAgentDispatch();
  if (over.cloud !== false && !over.unconfigured) deps.cloudDispatch = dispatch;
  if (over.writes === false) deps.trackerWriter = null;
  const app = createApp(deps, { logError: () => undefined });
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const view = async (res: Response): Promise<CloudHandoffView> =>
    CloudHandoffViewSchema.parse(await res.json());
  const noteText = async (key: string) => (await deps.tracker.getNote(key, 'handoff'))?.text ?? null;
  return { deps, app, dispatch, post, view, noteText };
}

const SLICE = '/api/slices/CLAIM-2/cloud-handoff';

/** What cloud-agents says once a run has ended and its push is recorded. */
const pushedSummary = (over: Partial<CloudSummary> = {}): Omit<CloudSummary, 'sessionId'> => ({
  repoUrl: REPO_URL,
  run: { status: 'IDLE', running: false },
  branch: {
    name: 'rf/CLAIM-2-see-the-status-of-a-claim',
    pushed: true,
    commitsAhead: 3,
    sha: 'a'.repeat(40),
  },
  pullRequest: { number: 7, url: `${REPO_URL}/pull/7`, draft: true },
  push: { recorded: true, status: 'draft_opened', code: 'ok', message: '' },
  ledger: { total: 2, done: 2, blocked: 0, needsHuman: 0, pendingReview: 1, blockingCount: 0 },
  capture: { chain: 'verified', eventsChecked: 12, truncated: false },
  ...over,
});

async function started(w: ReturnType<typeof world>): Promise<{ id: string; v: CloudHandoffView }> {
  const res = await w.post(SLICE, {});
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
  const v = await w.view(res);
  const id = w.dispatch.sessionIds.at(-1) ?? '';
  return { id, v };
}

test('start: a session on the ticket’s branch, the pack as the prompt, the ticket says so, and nothing is pushed by us', async () => {
  const w = world();
  const { id, v } = await started(w);
  const session = w.dispatch.sessionOf(id);
  expect(session.request).toEqual({
    repoUrl: REPO_URL,
    branch: 'rf/CLAIM-2-see-the-status-of-a-claim-with-automatic',
  });
  expect(v.lines[0]?.branch).toBe('rf/CLAIM-2-see-the-status-of-a-claim-with-automatic');
  // The pack is the prompt, whole, in the data block, with the rules for a run that cloud-agents pushes for.
  expect(session.messages).toHaveLength(1);
  const pack = session.messages[0] ?? '';
  expect(pack).toContain('<<<DATA hand-off');
  expect(pack).toContain(`Branch: ${'rf/CLAIM-2-see-the-status-of-a-claim-with-automatic'}`);
  expect(pack).toMatch(/do not push, do not open a pull request, and do not merge/i);
  expect(pack).toMatch(/pushes this branch and opens a draft pull request/i);
  expect(pack).not.toMatch(/\bworktree\b/i);
  // Three calls, in that order, and no others: the port has no way to do more.
  expect(w.dispatch.calls.map((c) => c.call)).toEqual(['createSession', 'sendMessage', 'readSummary']);
  expect(v.lines.map((l) => [l.event, l.mode, l.preset, l.session])).toEqual([
    ['started', 'cloud', 'cloud-agents', id],
  ]);
  const note = (await w.noteText('CLAIM-2')) ?? '';
  expect(note).toContain('cloud-agents');
  expect(note).toContain(id);
  expect(note).not.toContain(TOKEN);
  expect(note).not.toContain('Demo User');
  expect(v.run?.state).toBe('in_progress');
});

test('the ticket says a run started before the pack is sent, so a run is never one the ticket does not say', async () => {
  const w = world();
  let seen: string | null = 'not read';
  const send = w.dispatch.sendMessage.bind(w.dispatch);
  w.dispatch.sendMessage = async (id, text, actor) => {
    seen = (await w.deps.tracker.getNote('CLAIM-2', 'handoff'))?.text ?? null;
    return send(id, text, actor);
  };
  await started(w);
  expect(seen).toMatch(/handed to a cloud-agents run/);
});

test('when the note cannot be kept nothing is sent', async () => {
  const w = world({ writes: false });
  const res = await w.post(SLICE, {});
  expect(res.status).toBe(409);
  expect(((await res.json()) as { error: string }).error).toBe('writes_off');
  expect(w.dispatch.calls).toEqual([]);
});

// ── each state, from the summary and nothing else ─────────────────────────────────────────

const STATES: Array<{
  name: string;
  answer: Omit<CloudSummary, 'sessionId'>;
  state: string;
  pushed: boolean;
  pullRequest: boolean;
  recordable: boolean;
}> = [
  {
    name: 'the run is going',
    answer: sampleCloudSummary({ sessionId: 'x' }),
    state: 'in_progress',
    pushed: false,
    pullRequest: false,
    recordable: false,
  },
  {
    name: 'the push is queued (pending) once the run has ended',
    answer: pushedSummary({
      branch: { name: 'rf/CLAIM-2-x', pushed: false, commitsAhead: null, sha: null },
      pullRequest: null,
      push: { recorded: false, state: 'pending', attempts: 1, maxAttempts: 4, lastCode: '' },
    }),
    state: 'in_progress',
    pushed: false,
    pullRequest: false,
    recordable: false,
  },
  {
    name: 'the push is in progress',
    answer: pushedSummary({
      branch: { name: 'rf/CLAIM-2-x', pushed: false, commitsAhead: null, sha: null },
      pullRequest: null,
      push: { recorded: false, state: 'in_progress' },
    }),
    state: 'in_progress',
    pushed: false,
    pullRequest: false,
    recordable: false,
  },
  {
    name: 'the push is not recorded: unknown, never pushed',
    answer: pushedSummary({
      branch: { name: 'rf/CLAIM-2-x', pushed: false, commitsAhead: null, sha: null },
      pullRequest: null,
      push: { recorded: false, state: 'not_recorded' },
    }),
    state: 'unknown',
    pushed: false,
    pullRequest: false,
    recordable: false,
  },
  {
    name: 'the push state is unknown: unknown, never pushed',
    answer: pushedSummary({
      branch: { name: 'rf/CLAIM-2-x', pushed: false, commitsAhead: null, sha: null },
      pullRequest: null,
      push: { recorded: false, state: 'unknown' },
    }),
    state: 'unknown',
    pushed: false,
    pullRequest: false,
    recordable: false,
  },
  {
    name: 'a push state this version has never heard of is unknown too',
    answer: pushedSummary({
      branch: { name: 'rf/CLAIM-2-x', pushed: false, commitsAhead: null, sha: null },
      pullRequest: null,
      push: { recorded: false, state: 'a_state_added_later' },
    }),
    state: 'unknown',
    pushed: false,
    pullRequest: false,
    recordable: false,
  },
  {
    name: 'pushed with a draft pull request',
    answer: pushedSummary(),
    state: 'pushed',
    pushed: true,
    pullRequest: true,
    recordable: true,
  },
  {
    name: 'pushed and the draft already existed',
    answer: pushedSummary({ push: { recorded: true, status: 'draft_exists', code: 'ok' } }),
    state: 'pushed',
    pushed: true,
    pullRequest: true,
    recordable: true,
  },
  {
    name: 'pushed with no pull request',
    answer: pushedSummary({
      pullRequest: null,
      push: { recorded: true, status: 'pushed_no_pr', code: 'pr_failed' },
    }),
    state: 'pushed_no_pr',
    pushed: true,
    pullRequest: false,
    recordable: true,
  },
  {
    name: 'nothing to push',
    answer: pushedSummary({
      branch: { name: 'rf/CLAIM-2-x', pushed: false, commitsAhead: 0, sha: null },
      pullRequest: null,
      push: { recorded: true, status: 'nothing_to_push', code: 'no_commits' },
    }),
    state: 'nothing_to_push',
    pushed: false,
    pullRequest: false,
    recordable: true,
  },
  {
    name: 'the push failed',
    answer: pushedSummary({
      branch: { name: 'rf/CLAIM-2-x', pushed: false, commitsAhead: null, sha: null },
      pullRequest: null,
      push: { recorded: true, status: 'failed', code: 'push_rejected', message: 'remote said no' },
    }),
    state: 'push_failed',
    pushed: false,
    pullRequest: false,
    recordable: true,
  },
  {
    name: 'the push was refused (a freeze, say)',
    answer: pushedSummary({
      branch: { name: 'rf/CLAIM-2-x', pushed: false, commitsAhead: null, sha: null },
      pullRequest: null,
      push: { recorded: true, status: 'refused', code: 'frozen' },
    }),
    state: 'push_failed',
    pushed: false,
    pullRequest: false,
    recordable: true,
  },
  {
    name: 'cloud-agents says pushed in one place and not in the other: not taken for pushed',
    answer: pushedSummary({ branch: { name: 'rf/CLAIM-2-x', pushed: false, commitsAhead: 3, sha: null } }),
    state: 'unknown',
    pushed: false,
    pullRequest: false,
    recordable: false,
  },
];

for (const row of STATES) {
  test(`state: ${row.name}`, async () => {
    const w = world();
    const { id } = await started(w);
    w.dispatch.script(id, row.answer);
    const v = await w.view(await w.app.request(SLICE));
    expect(v.run?.state).toBe(row.state);
    expect(v.run?.pushed).toBe(row.pushed);
    expect(v.run?.pullRequest !== null).toBe(row.pullRequest);
    expect(v.run?.recordable).toBe(row.recordable);
    // A pull request, where there is one, is a draft and an https address.
    if (v.run?.pullRequest) {
      expect(v.run.pullRequest.draft).toBe(true);
      expect(v.run.pullRequest.url.startsWith('https://')).toBe(true);
    }
    // Whatever the state, the proof is captured by the runner: never verified, never counted.
    expect(v.run?.proof).toMatchObject({
      status: CAPTURED_BY_RUNNER,
      label: CAPTURED_BY_RUNNER_LABEL,
      verified: false,
      countsTowardReady: false,
    });
    // Reading changes nothing: no line was added.
    expect(v.lines.map((l) => l.event)).toEqual(['started']);
  });
}

test('"captured by the runner" counts for nothing: the ready conditions and the proof of a slice are as they were', async () => {
  const w = world({ specify: true });
  const before = JSON.stringify(await (await w.app.request('/api/slices/CLAIM-2/specification')).json());
  const first = await w.post(SLICE, { comment: 'Handing it off before it is ready, on purpose.' });
  expect(first.status, JSON.stringify(await first.clone().json())).toBe(200);
  const id = w.dispatch.sessionIds.at(-1) ?? '';
  w.dispatch.script(id, pushedSummary());
  const check = await w.post(`${SLICE}/check`, {});
  expect(check.status).toBe(200);
  const v = await w.view(check);
  expect(v.run?.proof.verified).toBe(false);
  expect(v.run?.proof.countsTowardReady).toBe(false);
  const after = JSON.stringify(await (await w.app.request('/api/slices/CLAIM-2/specification')).json());
  expect(after).toBe(before);
  // Nothing of the run is in what a person's own proof is made of: the tracker holds no proof note for the slice.
  expect(await w.deps.tracker.getNote('CLAIM-2', 'proof')).toBeFalsy();
  // And the page says what it is, in words.
  expect(JSON.stringify(v)).toContain('captured by the runner');
  expect(JSON.stringify(v)).not.toMatch(/"verified":true/);
});

// ── recording the end ─────────────────────────────────────────────────────────────────────

test('check: a pushed run is written on the ticket once, with the commits cloud-agents counted', async () => {
  const w = world();
  const { id } = await started(w);
  w.dispatch.script(id, pushedSummary());
  const first = await w.view(await w.post(`${SLICE}/check`, {}));
  expect(first.lines.map((l) => l.event)).toEqual(['started', 'finished']);
  expect(first.lines[1]).toMatchObject({ mode: 'cloud', session: id, commits: 3 });
  expect(first.run?.recorded).toBe(true);
  const second = await w.view(await w.post(`${SLICE}/check`, {}));
  expect(second.lines.map((l) => l.event)).toEqual(['started', 'finished']);
  const note = (await w.noteText('CLAIM-2')) ?? '';
  expect(note).toContain('3 commits ahead of the default branch');
});

test('check: a run that ended with nothing to push is finished with no commits; a failed push is failed, in our words', async () => {
  const none = world();
  const a = await started(none);
  none.dispatch.script(a.id, STATES.find((s) => s.state === 'nothing_to_push')?.answer ?? pushedSummary());
  expect((await none.view(await none.post(`${SLICE}/check`, {}))).lines.at(-1)).toMatchObject({
    event: 'finished',
    commits: 0,
  });
  const failed = world();
  const b = await started(failed);
  failed.dispatch.script(b.id, STATES.find((s) => s.state === 'push_failed')?.answer ?? pushedSummary());
  const v = await failed.view(await failed.post(`${SLICE}/check`, {}));
  expect(v.lines.at(-1)?.event).toBe('failed');
  expect(v.lines.at(-1)?.reason).toBe(
    'The run ended and cloud-agents did not push the branch (push_rejected).',
  );
  // What cloud-agents wrote in its message is nowhere on the ticket.
  expect(await failed.noteText('CLAIM-2')).not.toContain('remote said no');
});

test('check: a run still going, and a push that is not known, write nothing', async () => {
  for (const row of STATES.filter((s) => !s.recordable)) {
    const w = world();
    const { id } = await started(w);
    w.dispatch.script(id, row.answer);
    const v = await w.view(await w.post(`${SLICE}/check`, {}));
    expect(
      v.lines.map((l) => l.event),
      row.name,
    ).toEqual(['started']);
    expect(v.run?.recorded).toBe(false);
  }
});

test('check: with nothing started there is nothing to check', async () => {
  const w = world();
  const res = await w.post(`${SLICE}/check`, {});
  expect(res.status).toBe(409);
  expect(((await res.json()) as { error: string }).error).toBe('nothing_to_check');
});

// ── what cloud-agents says when it refuses ────────────────────────────────────────────────

const REFUSALS: Array<[string, number, string]> = [
  ['token_invalid', 502, 'did not recognise the token'],
  ['token_expired', 502, 'has expired'],
  ['token_revoked', 502, 'has been revoked'],
  ['minter_inactive', 502, 'no longer an owner or admin'],
  ['route_not_allowed', 502, 'may not call that route'],
  ['frozen', 502, 'kill switch'],
  ['session_cap', 429, 'as many sessions as it may in 24 hours'],
  ['throttled', 429, 'limiting requests'],
];

for (const [code, status, words] of REFUSALS) {
  test(`a refusal at the start (${code}) is said in words, nothing is written on the ticket and nothing is sent`, async () => {
    const w = world();
    w.dispatch.failNext = {
      call: 'createSession',
      error: dispatchUnavailable(code as never, `cloud-agents answered ${status}`, { status }),
    };
    const res = await w.post(SLICE, {});
    expect(res.status).toBe(status);
    const said = (await res.json()) as { error: string; reason: string };
    expect(said.error).toBe(`cloud_${code}`);
    expect(said.reason).toContain(words);
    expect(await w.noteText('CLAIM-2')).toBeNull();
    expect(w.dispatch.calls.map((c) => c.call)).toEqual(['createSession']);
  });
}

test('a refusal when the pack is sent leaves a failed line that says so, and a second start is then allowed without a tick', async () => {
  const w = world();
  w.dispatch.failNext = {
    call: 'sendMessage',
    error: dispatchUnavailable('frozen', 'cloud-agents answered 403'),
  };
  const res = await w.post(SLICE, {});
  expect(res.status).toBe(502);
  expect(((await res.json()) as { error: string }).error).toBe('cloud_frozen');
  const v = await w.view(await w.app.request(SLICE));
  expect(v.lines.map((l) => l.event)).toEqual(['started', 'failed']);
  expect(v.lines[1]?.reason).toMatch(/did not take the pack/);
  expect(v.startAnotherNeeded).toBe(false);
});

test('the retry-after cloud-agents gives is passed on in words', async () => {
  const w = world();
  w.dispatch.failNext = {
    call: 'createSession',
    error: dispatchUnavailable('throttled', 'cloud-agents answered 429', {
      status: 429,
      retryAfterSeconds: 42,
    }),
  };
  const res = await w.post(SLICE, {});
  expect(((await res.json()) as { reason: string }).reason).toContain('Try again in 42 seconds.');
});

test('a summary that cannot be read just now is a state with words, not a failure of the page', async () => {
  const w = world();
  const { id } = await started(w);
  w.dispatch.script(id, dispatchUnavailable('token_expired', 'cloud-agents answered 401'));
  const res = await w.app.request(SLICE);
  expect(res.status).toBe(200);
  const v = await w.view(res);
  expect(v.run).toBeNull();
  expect(v.problem?.code).toBe('token_expired');
  expect(v.problem?.words).toMatch(/expired/);
  // The ticket is as it was: a read that failed says nothing there.
  expect(v.lines.map((l) => l.event)).toEqual(['started']);
});

test('a start that cloud-agents has not confirmed is said, and the run is read, not assumed', async () => {
  const w = world();
  w.dispatch.confirm = false;
  const { v } = await started(w);
  expect(v.notes.join(' ')).toMatch(/not assumed to have started/);
});

// ── switched off, and not set up ──────────────────────────────────────────────────────────

test('where cloud hand-off is not switched on the view says so and a start is refused', async () => {
  const w = world({ cloud: false });
  const v = await w.view(await w.app.request(SLICE));
  expect(v.enabled).toBe(false);
  expect(v.available).toBe(false);
  const res = await w.post(SLICE, {});
  expect(res.status).toBe(409);
  expect(((await res.json()) as { error: string }).error).toBe('cloud_off');
});

test('a token that is not set is said in words naming the variable and never a value', async () => {
  const w = world({ unconfigured: true });
  expect(w.deps.cloudDispatch).toBeInstanceOf(UnconfiguredDispatch);
  const v = await w.view(await w.app.request(SLICE));
  expect(v.available).toBe(false);
  expect(v.reason).toContain('CLOUD_AGENTS_TOKEN');
  const res = await w.post(SLICE, {});
  expect(res.status).toBe(409);
  expect(((await res.json()) as { error: string }).error).toBe('cloud_token_not_set');
});

test('a repo that is not listed is refused naming the setting, and nothing is made', async () => {
  const w = world({ repos: { 'insurer/other-service': 'https://github.com/acme/other' } });
  const v = await w.view(await w.app.request('/api/slices/CLAIM-1/cloud-handoff'));
  expect(v.available).toBe(false);
  expect(v.reason).toMatch(/handoff\.cloud\.repos/);
  const res = await w.post('/api/slices/CLAIM-1/cloud-handoff', {});
  expect(res.status).toBe(409);
  expect(w.dispatch.calls).toEqual([]);
});

test('a pack more than cloud-agents takes is refused before a session is made', async () => {
  const w = world();
  const slice = await w.deps.tracker.getSlice('CLAIM-2');
  if (!slice) throw new Error('sample slice');
  const examples = Array.from({ length: 400 }, (_, i) => ({
    ...(slice.examples[0] ?? { id: 'e', given: 'g', when: 'w', then: 't', hash: 'a'.repeat(12) }),
    id: `e${i}`,
    then: 'x'.repeat(400),
  }));
  const original = w.deps.tracker.getSlice.bind(w.deps.tracker);
  w.deps.tracker.getSlice = async (key) => {
    const found = await original(key);
    return found && key === 'CLAIM-2' ? { ...found, examples } : found;
  };
  const res = await w.post(SLICE, {});
  expect(res.status).toBe(409);
  expect(((await res.json()) as { error: string }).error).toBe('pack_too_large');
  expect(w.dispatch.calls).toEqual([]);
});

// ── a second start, the gate, and the local hand-off left as it was ───────────────────────

test('a second start while the last line says started needs the tick, and is made on its own branch', async () => {
  const w = world();
  await started(w);
  const refused = await w.post(SLICE, {});
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as { error: string }).error).toBe('start_another_needed');
  expect(w.dispatch.sessionIds).toHaveLength(1);
  const first = w.dispatch.sessionOf(w.dispatch.sessionIds[0] ?? '').request.branch;
  const again = await w.view(await w.post(SLICE, { startAnother: true }));
  expect(again.lines.at(-1)).toMatchObject({ event: 'started', another: true });
  expect(w.dispatch.sessionOf(w.dispatch.sessionIds[1] ?? '').request.branch).toBe(`${first}-2`);
});

test('the hand-off gate asks for a comment and never prevents, as for the local hand-off', async () => {
  const w = world({ specify: true });
  const KEY = '/api/slices/CLAIM-20/cloud-handoff';
  const asked = await w.view(await w.app.request(KEY));
  expect(asked.gates.map((g) => g.id)).toEqual(['handoff-unready']);
  const none = await w.post(KEY, {});
  expect(none.status).toBe(409);
  expect(((await none.json()) as { error: string }).error).toBe('comment_needed');
  expect(w.dispatch.calls).toEqual([]);
  const done = await w.post(KEY, { comment: 'We are spiking this on purpose.' });
  expect(done.status).toBe(200);
  const v = await w.view(done);
  expect(v.lines[0]?.gate).toEqual({ id: 'handoff-unready', comment: 'We are spiking this on purpose.' });
  expect(JSON.stringify(await readGateLog(w.deps, 'CLAIM-20'))).toContain('We are spiking this on purpose.');
});

test('a cloud line does not hold back, show or discard the hand-off on this machine', async () => {
  const w = world({ local: true });
  await started(w);
  const local = HandoffViewSchema.parse(await (await w.app.request('/api/slices/CLAIM-2/handoff')).json());
  expect(local.startAnotherNeeded).toBe(false);
  expect(local.result).toBeNull();
  const discard = await w.post('/api/slices/CLAIM-2/handoff/discard', {});
  expect(discard.status).toBe(409);
  expect(((await discard.json()) as { error: string }).error).toBe('nothing_to_discard');
});

test('a cross-site start or check is refused, as for the other hand-off', async () => {
  const w = world();
  const res = await w.app.request(SLICE, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
    body: '{}',
  });
  expect(res.status).toBe(403);
  expect(w.dispatch.calls).toEqual([]);
});

test('/api/me says cloud hand-off is on only where it is', async () => {
  const on = world();
  expect(((await (await on.app.request('/api/me')).json()) as { cloudHandoff?: true }).cloudHandoff).toBe(
    true,
  );
  const off = world({ cloud: false });
  expect(
    ((await (await off.app.request('/api/me')).json()) as { cloudHandoff?: true }).cloudHandoff,
  ).toBeUndefined();
});

// ── what this file cannot do ──────────────────────────────────────────────────────────────

test('the cloud hand-off reaches nothing that makes proof or readiness, and does only what the port allows: a run, and a space with a plan DRAFT, and never an approval', () => {
  const source = readFileSync(fileURLToPath(new URL('./handoff-cloud.ts', import.meta.url)), 'utf8');
  const imports = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1] ?? '');
  for (const forbidden of [
    './proof.js',
    './release',
    '@rangefinder-dev/release',
    '@rangefinder-dev/specify',
    './specify',
  ]) {
    expect(
      imports.filter((one) => one.startsWith(forbidden)),
      forbidden,
    ).toEqual([]);
  }
  const calls = [...source.matchAll(/dispatch\.(\w+)\(/g)].map((m) => m[1]);
  expect(new Set(calls)).toEqual(
    new Set([
      'createSession',
      'sendMessage',
      'readSummary',
      'createSpace',
      'saveSpacePlanDraft',
      'readSpace',
      'spaceUrl',
    ]),
  );
  // No method of source control or of moving a ticket is reached from here.
  expect(source).not.toMatch(
    /trackerMoves|sourceControl|\.merge\(|\.approve\(|openPullRequest|git push|pushBranch/,
  );
});
