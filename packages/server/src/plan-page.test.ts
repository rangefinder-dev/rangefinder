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
  expect(await page(await get())).toEqual({ canWrite: true, plan: null });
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
  expect(kept.plan?.routes.find((r) => r.taskId === 'T1')?.review).toBe('second-reviewer');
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

  const approved = await page(await post(`${BASE}/approve`, { hash }));
  expect(approved.plan?.approval).toEqual({ hash, by: 'Demo User', current: true });
  expect(await tasks()).toHaveLength(before + 2);
  expect((await tasks()).some((t) => t.title === 'Claim status endpoint')).toBe(true);

  await post(`${BASE}/approve`, { hash });
  expect(await tasks()).toHaveLength(before + 2);
});

test('an approval is for one version: replace the plan and it no longer covers it', async () => {
  const { post, page, get } = setup();
  const kept = await page(await post(BASE, { text: JSON.stringify(plan()) }));
  await post(`${BASE}/approve`, { hash: kept.plan?.hash });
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
  const refused = await post(`${BASE}/approve`, { hash: kept.plan?.hash });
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
