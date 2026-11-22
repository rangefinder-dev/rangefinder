import { fileURLToPath } from 'node:url';
import type { InMemorySourceControl } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import type { AgentRuntime } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { ReviewPageResponseSchema } from './reviews.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };
const BASE = '/api/reviews/insurer/claims-service/42';

const answer = JSON.stringify({
  marker: '__MARKER__',
  findings: [
    {
      risk: 'high',
      layer: 2,
      lens: 'correctness',
      file: 'src/claims/submit.ts',
      line: 3,
      title: 'A claim can be saved and never queued',
      body: 'If the queue is down after the insert, the claim is saved but nobody sees it. src/claims/submit.ts:3',
      action: 'Decide what happens when the queue refuses.',
    },
  ],
});

function setup(options: { review?: boolean; agent?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const deps: Deps = compose({ ...base, modules: { ...base.modules, review: options.review ?? true } });
  if (options.agent ?? true) {
    const agent: AgentRuntime = {
      run: async ({ prompt }) => ({
        text: answer.split('__MARKER__').join(prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1] ?? 'none'),
      }),
    };
    deps.agent = agent;
  }
  const app = createApp(deps, quiet);
  const sourceControl = deps.sourceControl as InMemorySourceControl;
  const get = async (path = BASE) => app.request(path);
  const post = async (
    path: string,
    body: unknown,
    headers: Record<string, string> = { 'content-type': 'application/json' },
  ) => app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
  const page = async (res: Response) => ReviewPageResponseSchema.parse(await res.json());
  const own = async () =>
    ((await sourceControl.listIssueComments('insurer/claims-service', 42)) ?? []).filter((c) => c.own);
  return { deps, app, sourceControl, get, post, page, own };
}

test('a pull request with no review says so, and what a run would do', async () => {
  const { get, page } = setup();
  const body = await page(await get());
  expect(body.review).toBeNull();
  expect(body.canRunModel).toBe(true);
  expect(body.pullRequest).toMatchObject({ repo: 'insurer/claims-service', number: 42, state: 'open' });
});

test('running the review leaves it on the pull request, and reading it back needs no memory of the run', async () => {
  const { post, page, own, sourceControl } = setup();
  const ran = await page(await post(`${BASE}/run`, { model: true }));
  expect(ran.review?.findings.map((f) => f.title)).toEqual(['A claim can be saved and never queued']);
  expect(ran.review?.upToDate).toBe(true);
  expect(ran.review?.sliceKey).toBe('CLAIM-1');
  expect(await own()).toHaveLength(1);
  expect((await own())[0]?.body).toContain('Demo User');
  expect(sourceControl.publishedReviews().every((r) => r.event === 'COMMENT')).toBe(true);

  // A different server process would see the same thing: everything is on the pull request.
  const again = setup();
  again.deps.sourceControl = sourceControl;
  const read = await page(await createApp(again.deps, quiet).request(BASE));
  expect(read.review?.findings).toEqual(ran.review?.findings);
});

test('a decision is recorded on the pull request, names who made it, and can be taken back', async () => {
  const { get, post, page, own } = setup();
  const ran = await page(await post(`${BASE}/run`, { model: true }));
  const fingerprint = ran.review?.findings[0]?.fingerprint ?? '';

  const decided = await page(
    await post(`${BASE}/decisions`, { fingerprint, decision: 'must-fix', note: '' }),
  );
  expect(decided.review?.findings[0]?.decision).toMatchObject({ decision: 'must-fix', by: 'Demo User' });
  expect((await own())[0]?.body).toMatch(/Must fix before merge/);
  expect(await own()).toHaveLength(1);
  expect((await page(await get())).review?.findings[0]?.decision?.decision).toBe('must-fix');

  const cleared = await page(await post(`${BASE}/decisions`, { fingerprint, decision: null, note: '' }));
  expect(cleared.review?.findings[0]?.decision).toBeNull();
});

test('a finding is never dismissed without a reason, and the reason is kept', async () => {
  const { post, page } = setup();
  const ran = await page(await post(`${BASE}/run`, { model: true }));
  const fingerprint = ran.review?.findings[0]?.fingerprint ?? '';
  const refused = await post(`${BASE}/decisions`, { fingerprint, decision: 'dismissed', note: '  ' });
  expect(refused.status).toBe(400);
  expect(await refused.json()).toEqual({ error: 'reason_needed' });
  const ok = await page(
    await post(`${BASE}/decisions`, { fingerprint, decision: 'dismissed', note: 'The queue retries.' }),
  );
  expect(ok.review?.findings[0]?.decision).toMatchObject({
    decision: 'dismissed',
    note: 'The queue retries.',
  });
});

test('a decision survives a second run when the finding is still there', async () => {
  const { post, page } = setup();
  const ran = await page(await post(`${BASE}/run`, { model: true }));
  const fingerprint = ran.review?.findings[0]?.fingerprint ?? '';
  await post(`${BASE}/decisions`, { fingerprint, decision: 'must-fix', note: '' });
  const rerun = await page(await post(`${BASE}/run`, { model: true }));
  expect(rerun.review?.findings[0]?.decision?.decision).toBe('must-fix');
});

test('what cannot be decided is refused in words: an unknown finding, a bad body, no review yet', async () => {
  const { post } = setup();
  const before = await post(`${BASE}/decisions`, {
    fingerprint: 'a'.repeat(16),
    decision: 'must-fix',
    note: '',
  });
  expect(before.status).toBe(409);
  expect(await before.json()).toEqual({ error: 'no_review' });
  await post(`${BASE}/run`, { model: false });
  const unknown = await post(`${BASE}/decisions`, {
    fingerprint: 'f'.repeat(16),
    decision: 'must-fix',
    note: '',
  });
  expect(unknown.status).toBe(404);
  expect(await unknown.json()).toEqual({ error: 'finding_not_found' });
  for (const bad of [
    {},
    { fingerprint: 'x', decision: 'must-fix' },
    { fingerprint: 'a'.repeat(16), decision: 'approve' },
    { fingerprint: 'a'.repeat(16), decision: 'comment', note: 'n'.repeat(1001) },
  ]) {
    const res = await post(`${BASE}/decisions`, bad);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'bad_request' });
  }
});

test('a write must be JSON sent as JSON: a form posted from another site is refused', async () => {
  const { post, own } = setup();
  const res = await post(`${BASE}/run`, { model: false }, { 'content-type': 'text/plain' });
  expect(res.status).toBe(415);
  expect(await own()).toEqual([]);
});

test('a comment by someone else that copies the record is not believed', async () => {
  const { post, page, get, sourceControl, own } = setup();
  await post(`${BASE}/run`, { model: true });
  const forged = (await own())[0]?.body.replace('never queued', 'forged by a commenter') ?? '';
  sourceControl.addIssueComment('insurer/claims-service', 42, { author: 'mallory', body: forged });
  const body = await page(await get());
  expect(JSON.stringify(body)).not.toContain('forged by a commenter');
});

test('when the pull request moves on, the review says it is about the earlier version', async () => {
  const { post, page, get, sourceControl } = setup();
  await post(`${BASE}/run`, { model: false });
  sourceControl.pushCommit('insurer/claims-service', 42);
  expect((await page(await get())).review?.upToDate).toBe(false);
});

test('with the module off none of it exists; with no agent a run is rules only', async () => {
  const off = setup({ review: false });
  expect((await off.get()).status).toBe(404);
  expect((await off.post(`${BASE}/run`, { model: true })).status).toBe(404);
  const rules = setup({ agent: false });
  const body = await rules.page(await rules.post(`${BASE}/run`, { model: true }));
  expect(body.canRunModel).toBe(false);
  expect(body.review?.modelPass).toBe('skipped');
});

test('a pull request that is not there, or an address that is not one, is a 404', async () => {
  const { get } = setup();
  expect((await get('/api/reviews/insurer/claims-service/999')).status).toBe(404);
  expect((await get('/api/reviews/insurer/claims-service/abc')).status).toBe(404);
  expect((await get('/api/reviews/insurer/nope/1')).status).toBe(404);
});

// --- decisions are never lost to make room ---

const many = JSON.stringify({
  marker: '__MARKER__',
  findings: Array.from({ length: 12 }, (_, i) => ({
    risk: 'medium',
    layer: 2,
    lens: 'correctness',
    file: 'src/claims/submit.ts',
    line: 3,
    title: `Finding number ${i + 1} about the queue`,
    body: 'The claim is saved but nobody sees it. src/claims/submit.ts:3',
    action: 'Decide what happens.',
  })),
});

function setupWith(agentText: string | (() => string)) {
  const s = setup();
  s.deps.agent = {
    run: async ({ prompt }) => ({
      text: (typeof agentText === 'string' ? agentText : agentText())
        .split('__MARKER__')
        .join(prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1] ?? 'none'),
    }),
  };
  return s;
}

test('a decision that would not fit is refused, and every decision already made is still there', async () => {
  const { post, page, get, own } = setupWith(many);
  const ran = await page(await post(`${BASE}/run`, { model: true }));
  const prints = ran.review?.findings.map((f) => f.fingerprint) ?? [];
  expect(prints).toHaveLength(12);
  const note = '<'.repeat(1000);
  let refusedAt = -1;
  for (const [i, fingerprint] of prints.entries()) {
    const res = await post(`${BASE}/decisions`, { fingerprint, decision: 'comment', note });
    if (res.status !== 200) {
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'record_full' });
      refusedAt = i;
      break;
    }
  }
  expect(refusedAt).toBeGreaterThan(0);
  const now = await page(await get());
  expect(now.review?.findings.filter((f) => f.decision !== null)).toHaveLength(refusedAt);
  expect((await own())[0]?.body).toContain('rangefinder:record');
});

test('a run in which the model did not answer keeps the findings and decisions already there', async () => {
  let fail = false;
  const { post, page } = setupWith(() => (fail ? 'I could not do it' : answer));
  const ran = await page(await post(`${BASE}/run`, { model: true }));
  const fingerprint = ran.review?.findings[0]?.fingerprint ?? '';
  await post(`${BASE}/decisions`, { fingerprint, decision: 'must-fix', note: '' });

  fail = true;
  const failed = await page(await post(`${BASE}/run`, { model: true }));
  expect(failed.review?.findings[0]?.decision?.decision).toBe('must-fix');
  expect(failed.notices.join(' ')).toMatch(/model did not answer.*kept/i);
  const rulesOnly = await page(await post(`${BASE}/run`, { model: false }));
  expect(rulesOnly.review?.findings[0]?.decision?.decision).toBe('must-fix');

  fail = false;
  const again = await page(await post(`${BASE}/run`, { model: true }));
  expect(again.review?.findings[0]?.decision?.decision).toBe('must-fix');
  expect(again.review?.modelPass).toBe('ran');
});

test('a person whose name is blank can still decide, and is named as a signed-in person', async () => {
  const { deps, post, page } = setup();
  deps.identity = { identify: async () => ({ id: 'u', name: ' ', email: 'u@example.com' }) };
  const app = createApp(deps, quiet);
  const send = (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  void post;
  const ran = await page(await send(`${BASE}/run`, { model: true }));
  const res = await send(`${BASE}/decisions`, {
    fingerprint: ran.review?.findings[0]?.fingerprint,
    decision: 'must-fix',
    note: '',
  });
  expect(res.status).toBe(200);
  expect((await page(res)).review?.findings[0]?.decision?.by).toBe('a signed-in person');
});

test('a body far larger than any request needs is refused before it is read', async () => {
  const { app, own } = setup();
  const res = await app.request(`${BASE}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: `{"model":false,"pad":"${'x'.repeat(2_000_000)}"}`,
  });
  expect(res.status).toBe(413);
  expect(await own()).toEqual([]);
});
