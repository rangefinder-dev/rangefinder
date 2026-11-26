import { fileURLToPath } from 'node:url';
import { sampleData } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { PlanPageResponseSchema, PlanSchema, planHash } from '@rangefinder-dev/core';
import { GROUPED_TASKS_REFUSED } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';
import { PLAN_APPROVAL_MARKER, PLAN_MARKER } from './plan-page.js';

/*
 * The plan of a slice shown from several stories: kept, checked and approved on the slice, with no
 * task created. The sample's CLAIM-30 is such a slice, from CLAIM-30, CLAIM-31 and CLAIM-32.
 */

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };
const BASE = '/api/slices/CLAIM-30/plan';
const examples =
  sampleData(undefined, { groupedSlice: true }).slices.find((s) => s.key === 'CLAIM-30')?.examples ?? [];

const plan = (over: Record<string, unknown> = {}) => ({
  version: 1,
  sliceKey: 'CLAIM-30',
  approach: 'One subscription on each platform.',
  examples: examples.map((e) => ({ id: e.id, hash: e.hash })),
  tasks: [
    {
      id: 'T1',
      title: 'Subscribe to status changes',
      repo: 'insurer/ios-app',
      changes: 'Listens for the change.',
      examples: examples.map((e) => e.id),
      mergesDark: true,
      touches: ['ui'],
    },
  ],
  flag: { name: 'claims.live-status', description: 'Hides live status' },
  ...over,
});

function setup() {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, plan: true },
    tracker: { kind: 'memory', groupedSlice: true },
  });
  const deps: Deps = compose(config, {});
  const app = createApp(deps, quiet);
  const post = async (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const page = async (res: Response) => PlanPageResponseSchema.parse(await res.json());
  return { deps, app, post, page };
}

test('a plan is kept and checked for the slice, and read from any of its stories’ keys', async () => {
  const { app, post, page } = setup();
  const kept = await page(await post(BASE, { text: JSON.stringify(plan()) }));
  expect(kept.canWrite).toBe(true);
  expect(kept.plan?.plan.approach).toBe('One subscription on each platform.');
  expect(kept.plan?.findings.some((f) => f.code === 'wrong_slice')).toBe(false);
  const fromAStory = await page(await app.request('/api/slices/CLAIM-31/plan'));
  expect(fromAStory.plan?.hash).toBe(kept.plan?.hash);
});

test('approving records the approval and creates no task, and says why in the fixed phrase', async () => {
  const { deps, post, page } = setup();
  const kept = await page(await post(BASE, { text: JSON.stringify(plan()) }));
  const before = (await deps.tracker.listTasks('CLAIM-30')).tasks.map((task) => task.key);
  const res = await post(`${BASE}/approve`, { hash: kept.plan?.hash });
  expect(res.status).toBe(200);
  const approved = await page(res);
  expect(approved.plan?.approval).toMatchObject({ hash: kept.plan?.hash, by: 'Demo User', current: true });
  expect(approved.notices).toEqual([GROUPED_TASKS_REFUSED]);
  // Not one task more than its stories.
  expect((await deps.tracker.listTasks('CLAIM-30')).tasks.map((task) => task.key)).toEqual(before);
  const note = await deps.tracker.getNote('CLAIM-30', PLAN_APPROVAL_MARKER);
  expect(note?.text).toContain(`Plan ${kept.plan?.hash} approved by Demo User`);
  expect(note?.text).toContain('No task was created');
  expect((await readGateLog(deps, 'CLAIM-30'))[0]?.what).toMatch(/approved: no task created/);
});

test('a plan kept when the slice was shown under another of its stories is still its plan, and the page says so', async () => {
  const { deps, app, page } = setup();
  // As the writer left it on CLAIM-31, when that story led.
  const was = PlanSchema.parse(plan({ sliceKey: 'CLAIM-31' }));
  const inner = deps.tracker.getNote.bind(deps.tracker);
  deps.tracker.getNote = async (key, marker) => {
    if (marker !== PLAN_MARKER) return inner(key, marker);
    return {
      text: JSON.stringify(was),
      by: 'Ana Lima',
      stories: { on: 'CLAIM-31', members: ['CLAIM-30', 'CLAIM-31', 'CLAIM-32'], also: [] },
    };
  };
  const read = await page(await app.request(BASE));
  expect(read.plan?.hash).toBe(planHash(was));
  expect(read.plan?.findings.some((f) => f.code === 'wrong_slice')).toBe(false);
  expect(read.notices).toContain(
    'This slice was CLAIM-31 when this plan was kept. It is shown under CLAIM-30 now; the plan is still its plan.',
  );
});

test('two differing plans on two stories: the newest is shown, the other is said with whose it is, and an approval is never silently superseded', async () => {
  const { deps, app, page } = setup();
  const older = PlanSchema.parse(plan({ approach: 'The older plan.' }));
  const newer = PlanSchema.parse(plan({ approach: 'The newer plan.' }));
  const stories = (on: string, also: string[]) => ({
    on,
    members: ['CLAIM-30', 'CLAIM-31', 'CLAIM-32'],
    also,
  });
  const inner = deps.tracker.getNote.bind(deps.tracker);
  deps.tracker.getNote = async (key, marker) => {
    if (marker === PLAN_MARKER) {
      return {
        text: JSON.stringify(newer),
        by: 'Sam Okoro',
        stories: {
          ...stories('CLAIM-31', ['CLAIM-30']),
          others: [
            { on: 'CLAIM-30', text: JSON.stringify(older), by: 'Ana Lima', at: '2026-11-20T10:00:00.000Z' },
          ],
        },
      };
    }
    if (marker === PLAN_APPROVAL_MARKER) {
      return {
        text: `Plan ${planHash(older)} approved by Ana Lima on 2026-11-20.`,
        by: 'Ana Lima',
        stories: stories('CLAIM-30', []),
      };
    }
    return inner(key, marker);
  };
  const read = await page(await app.request(BASE));
  expect(read.plan?.plan.approach).toBe('The newer plan.');
  // The approval is of the older plan: it is shown as not covering the one on the page.
  expect(read.plan?.approval).toMatchObject({ hash: planHash(older), current: false });
  expect(read.notices).toContain(
    'An approved plan exists on CLAIM-30 (kept by Ana Lima on 2026-11-20); the plan shown is newer and is not approved. Nothing has been dropped: choose on this page which of the two is the slice\u2019s plan, or approve the one shown.',
  );
});
