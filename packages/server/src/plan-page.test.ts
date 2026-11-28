import { fileURLToPath } from 'node:url';
import { sampleData } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { PlanPageResponseSchema, planHash } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };
const BASE = '/api/slices/CLAIM-2/plan';
const examples = sampleData().slices.find((s) => s.key === 'CLAIM-2')?.examples ?? [];

const plan = (over: Record<string, unknown> = {}) => ({
  version: 1,
  sliceKey: 'CLAIM-2',
  approach: 'One endpoint and one screen.',
  examples: examples.map((e) => ({ id: e.id, hash: e.hash })),
  tasks: [
    {
      id: 'T1',
      title: 'Claim status endpoint',
      repo: 'insurer/claims-service',
      changes: 'Adds GET /claims/:id/status.',
      examples: examples.map((e) => e.id),
      mergesDark: true,
      touches: ['contract'],
    },
    {
      id: 'T2',
      title: 'Status screen',
      repo: 'insurer/ios-app',
      changes: 'Shows the status.',
      examples: examples.map((e) => e.id),
      mergesDark: true,
      touches: ['ui'],
    },
  ],
  flag: { name: 'claims.status', description: 'Hides the status screen' },
  ...over,
});

/**
 * The plan here is one written before tiers, and its T1 touches a contract: it reads as high
 * risk, so an approval names its reviewer (see plan-risk.test.ts for what happens without).
 */
const REVIEWED = { reviewers: { T1: 'Ana Lima' } };

function setup(options: { plan?: boolean; writes?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const deps: Deps = compose({ ...base, modules: { ...base.modules, plan: options.plan ?? true } });
  if (options.writes === false) deps.trackerWriter = null;
  const app = createApp(deps, quiet);
  const post = async (
    path: string,
    body: unknown,
    headers: Record<string, string> = { 'content-type': 'application/json' },
  ) => app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
  const page = async (res: Response) => PlanPageResponseSchema.parse(await res.json());
  const tasks = async () => (await deps.tracker.listTasks('CLAIM-2')).tasks;
  return { deps, app, post, page, tasks, get: (path = BASE) => app.request(path) };
}

test('a slice with no plan says so, and whether one can be kept here', async () => {
  const { get, page } = setup();
  expect(await page(await get())).toEqual({
    canWrite: true,
    notices: [],
    plan: null,
    // The demo has no plan.draft: the page is told drafting is off, and why, in a sentence.
    draft: {
      available: false,
      agent: null,
      repos: [],
      allCheckouts: false,
      reason: expect.stringContaining('plan.draft'),
      readOnlyBy: null,
      server: null,
    },
  });
  const off = setup({ writes: false });
  expect((await off.page(await off.get())).canWrite).toBe(false);
});

test('a submitted plan is kept on the slice and read back with its check, by anyone, later', async () => {
  const { post, page, deps } = setup();
  const text = `Here is the plan:\n\`\`\`json\n${JSON.stringify(plan())}\n\`\`\``;
  const kept = await page(await post(BASE, { text }));
  expect(kept.plan?.plan.approach).toBe('One endpoint and one screen.');
  expect(kept.plan?.submittedBy).toBe('Demo User');
  expect(kept.plan?.hash).toMatch(/^[0-9a-f]{64}$/);
  // The plan here is one written before tiers: its tier is read from what it touches, and says so.
  expect(kept.plan?.routes.find((r) => r.taskId === 'T1')).toMatchObject({
    risk: 'high',
    review: 'named-reviewer',
    mapped: true,
    reason: null,
  });
  expect(kept.plan?.approval).toBeNull();
  // Read back through a fresh app over the same tracker: nothing was held in memory.
  const again = await page(await createApp(deps, quiet).request(BASE));
  expect(again).toEqual(kept);
});

test('the check is worked out against the slice as it is now, not as it was when the plan was written', async () => {
  const { post, page } = setup();
  const stale = plan({ examples: examples.map((e) => ({ id: e.id, hash: 'f'.repeat(12) })) });
  const kept = await page(await post(BASE, { text: JSON.stringify(stale) }));
  expect(kept.plan?.findings.some((f) => f.code === 'stale_plan')).toBe(true);
});

test('what is not a plan, or is a plan for another slice, is refused with the reason', async () => {
  const { post, get, page } = setup();
  const none = await post(BASE, { text: 'no plan here' });
  expect(none.status).toBe(400);
  expect(await none.json()).toEqual({
    error: 'bad_plan',
    reason: 'no JSON object with "sliceKey" and "tasks" was found',
  });
  const other = await post(BASE, { text: JSON.stringify(plan({ sliceKey: 'CLAIM-1' })) });
  expect(other.status).toBe(400);
  expect((await other.json()).reason).toMatch(/CLAIM-1/);
  expect((await page(await get())).plan).toBeNull();
});

test('approving creates the tasks, records who approved which version, and is safe to repeat', async () => {
  const { post, page, tasks } = setup();
  const before = (await tasks()).length;
  const kept = await page(await post(BASE, { text: JSON.stringify(plan()) }));
  const hash = kept.plan?.hash ?? '';
  expect(hash).toBe(planHash(kept.plan?.plan as never));

  const approved = await page(await post(`${BASE}/approve`, { hash, ...REVIEWED }));
  expect(approved.plan?.approval).toEqual({ hash, by: 'Demo User', current: true });
  expect(await tasks()).toHaveLength(before + 2);
  expect((await tasks()).some((t) => t.title === 'Claim status endpoint')).toBe(true);

  await post(`${BASE}/approve`, { hash, ...REVIEWED });
  expect(await tasks()).toHaveLength(before + 2);
});

test('an approval is for one version: replace the plan and it no longer covers it', async () => {
  const { post, page, get } = setup();
  const kept = await page(await post(BASE, { text: JSON.stringify(plan()) }));
  await post(`${BASE}/approve`, { hash: kept.plan?.hash, ...REVIEWED });
  await post(BASE, { text: JSON.stringify(plan({ approach: 'A different approach.' })) });
  const now = await page(await get());
  expect(now.plan?.approval?.current).toBe(false);
  expect(now.plan?.approval?.by).toBe('Demo User');
});

test('approval is refused for a version other than the one kept, and for a plan against reworded examples', async () => {
  const { post, page, tasks } = setup();
  const before = (await tasks()).length;
  await post(BASE, { text: JSON.stringify(plan()) });
  const wrong = await post(`${BASE}/approve`, { hash: 'b'.repeat(64) });
  expect(wrong.status).toBe(409);
  expect(await wrong.json()).toEqual({ error: 'plan_changed' });

  const stale = plan({ examples: examples.map((e) => ({ id: e.id, hash: 'f'.repeat(12) })) });
  const kept = await page(await post(BASE, { text: JSON.stringify(stale) }));
  const refused = await post(`${BASE}/approve`, { hash: kept.plan?.hash, ...REVIEWED });
  expect(refused.status).toBe(409);
  expect((await refused.json()).error).toBe('plan_not_for_slice');
  expect(await tasks()).toHaveLength(before);
});

test('nothing can be written where writing is off, the module is off, or the request is not JSON', async () => {
  const off = setup({ writes: false });
  const refused = await off.post(BASE, { text: JSON.stringify(plan()) });
  expect(refused.status).toBe(409);
  expect(await refused.json()).toEqual({ error: 'writes_off' });

  const noModule = setup({ plan: false });
  expect((await noModule.get()).status).toBe(404);
  expect((await noModule.post(BASE, { text: 'x' })).status).toBe(404);

  const { post, get, page } = setup();
  expect((await post(BASE, { text: JSON.stringify(plan()) }, { 'content-type': 'text/plain' })).status).toBe(
    415,
  );
  expect((await post(BASE, { nope: 1 })).status).toBe(400);
  expect((await post(BASE, { text: 'x'.repeat(200_001) })).status).toBe(400);
  expect((await page(await get())).plan).toBeNull();
});

test('an unknown slice is a 404, and a note someone has damaged reads as no plan, not as a failure', async () => {
  const { get, deps, page } = setup();
  expect((await get('/api/slices/NOPE-1/plan')).status).toBe(404);
  await deps.trackerWriter?.upsertNote('CLAIM-2', {
    marker: 'plan',
    text: 'this is not json',
    actor: { id: 'u', name: 'Someone', email: 's@example.com' },
  });
  expect((await page(await get())).plan).toBeNull();
});

test('a plan with characters the tracker would tidy away is kept whole, and its approval is current', async () => {
  const { post, page } = setup();
  const approach = 'One endpoint. Then one screen\u0085 and\u007f a flag. Done.';
  const kept = await page(await post(BASE, { text: JSON.stringify(plan({ approach })) }));
  expect(kept.plan?.plan.approach).toBe(approach);
  const approved = await page(await post(`${BASE}/approve`, { hash: kept.plan?.hash, ...REVIEWED }));
  expect(approved.plan?.approval?.current).toBe(true);
});

test('a plan whose tasks could never be created is refused when submitted, and nothing is kept', async () => {
  const { post, get, page } = setup();
  const spaced = plan();
  (spaced.tasks[0] as { repo: string }).repo = 'insurer/claims service';
  const first = await post(BASE, { text: JSON.stringify(spaced) });
  expect(first.status).toBe(400);
  expect((await first.json()).reason).toMatch(/T1.*repository name with no spaces/);

  const many = plan({
    tasks: Array.from({ length: 51 }, (_, i) => ({ ...plan().tasks[0], id: `T${i + 1}` })),
  });
  const second = await post(BASE, { text: JSON.stringify(many) });
  expect(second.status).toBe(400);
  expect((await second.json()).reason).toMatch(/51 tasks.*50/);
  expect((await page(await get())).plan).toBeNull();
});

test('a plan too long to keep on the ticket is refused as such; one near the limit is kept', async () => {
  const { post, page } = setup();
  const near = await post(BASE, { text: JSON.stringify(plan({ approach: 'a'.repeat(19_000) })) });
  expect((await page(near)).plan).not.toBeNull();
  const big = plan({ approach: 'a'.repeat(19_000) });
  (big.tasks[0] as { changes: string }).changes = 'b'.repeat(12_000);
  const over = await post(BASE, { text: JSON.stringify(big) });
  expect(over.status).toBe(400);
  expect((await over.json()).error).toBe('plan_too_long');
});

test('tasks created but the approval not recorded is said, not passed over', async () => {
  const { deps, post, page, tasks } = setup();
  const kept = await page(await post(BASE, { text: JSON.stringify(plan()) }));
  const before = (await tasks()).length;
  const real = deps.trackerWriter;
  if (!real) throw new Error('the demo has a writer');
  deps.trackerWriter = new Proxy(real, {
    get(target, property) {
      if (property === 'upsertNote') {
        return async (key: string, input: { marker: string }) =>
          input.marker === 'plan-approval' ? null : target.upsertNote(key, input as never);
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const res = await post(`${BASE}/approve`, { hash: kept.plan?.hash, ...REVIEWED });
  expect(res.status).toBe(502);
  expect(await res.json()).toMatchObject({ error: 'approval_not_recorded' });
  expect((await tasks()).length).toBe(before + 2);
});

test('approving a replaced plan whose task ids repeat says that nothing new was created', async () => {
  const { post, page, tasks } = setup();
  const first = await page(await post(BASE, { text: JSON.stringify(plan()) }));
  const done = await page(await post(`${BASE}/approve`, { hash: first.plan?.hash, ...REVIEWED }));
  expect(done.notices.join(' ')).toMatch(/Created 2 tasks/);
  const count = (await tasks()).length;

  const second = await page(await post(BASE, { text: JSON.stringify(plan({ approach: 'Another way.' })) }));
  const again = await page(await post(`${BASE}/approve`, { hash: second.plan?.hash, ...REVIEWED }));
  expect(again.plan?.approval?.current).toBe(true);
  expect(again.notices.join(' ')).toMatch(/No task was created.*Already there.*left as they are/);
  expect((await tasks()).length).toBe(count);
});

test('fields the plan format does not have are named when a plan is submitted', async () => {
  const { post, page } = setup();
  const kept = await page(await post(BASE, { text: JSON.stringify(plan({ estimate: '3 days' })) }));
  expect(kept.notices.join(' ')).toMatch(/estimate/);
});
