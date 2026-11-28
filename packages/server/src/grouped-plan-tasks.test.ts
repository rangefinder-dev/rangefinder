import { fileURLToPath } from 'node:url';
import { type InMemoryTrackerWriter, sampleData } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { ErrorResponseSchema, PlanPageResponseSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';
import { PLAN_APPROVAL_MARKER } from './plan-page.js';

/*
 * The tasks of a slice shown from several stories are owned by repo. The sample's CLAIM-30 is
 * shown from CLAIM-30 (iOS), CLAIM-31 (Android) and CLAIM-32 (web); each platform has one repo,
 * and the claims service is no platform's.
 */

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };
const BASE = '/api/slices/CLAIM-30/plan';
const examples =
  sampleData(undefined, { groupedSlice: true }).slices.find((s) => s.key === 'CLAIM-30')?.examples ?? [];

const planTask = (id: string, repo: string) => ({
  id,
  title: `Task ${id}`,
  repo,
  changes: 'Listens for the change.',
  examples: examples.map((e) => e.id),
  mergesDark: true,
  touches: ['ui'],
});
const plan = (
  tasks = [
    planTask('T1', 'insurer/ios-app'),
    planTask('T2', 'insurer/android-app'),
    planTask('T3', 'insurer/claims-service'),
  ],
) => ({
  version: 1,
  sliceKey: 'CLAIM-30',
  approach: 'One subscription on each platform.',
  examples: examples.map((e) => ({ id: e.id, hash: e.hash })),
  tasks,
  flag: { name: 'claims.live-status', description: 'Hides live status' },
});

function setup(tracker: Record<string, unknown> = { kind: 'memory', groupedSlice: true }) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, plan: true },
    tracker,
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
  const refusal = async (res: Response) => ErrorResponseSchema.parse(await res.json());
  /** The slice's tasks that are not its stories, as [title, story]. */
  const subtasks = async () =>
    (await deps.tracker.listTasks('CLAIM-30')).tasks
      .filter((task) => task.under !== undefined && task.title.startsWith('Task '))
      .map((task) => [task.title, task.under, task.platform]);
  const keep = async (given = plan()) => page(await post(BASE, { text: JSON.stringify(given) }));
  return { deps, app, post, page, refusal, subtasks, keep };
}

const AUTO = { T1: 'CLAIM-30', T2: 'CLAIM-31' };

test('before anything is created, the page says where each task would go, and which have no story and why', async () => {
  const { keep, subtasks } = setup();
  const kept = await keep();
  expect(kept.plan?.placement?.stories).toEqual([
    { key: 'CLAIM-30', platform: 'ios' },
    { key: 'CLAIM-31', platform: 'android' },
    { key: 'CLAIM-32', platform: 'web' },
  ]);
  expect(kept.plan?.placement?.tasks).toEqual([
    { ref: 'T1', under: 'CLAIM-30', platform: 'ios', why: null },
    { ref: 'T2', under: 'CLAIM-31', platform: 'android', why: null },
    { ref: 'T3', under: null, platform: null, why: 'no platform has the repo insurer/claims-service' },
  ]);
  expect(await subtasks()).toEqual([]);
});

test('approving with the placing shown creates each task under the story of its platform, leaves the unplaced one, and still approves', async () => {
  const { deps, keep, post, page, subtasks } = setup();
  const kept = await keep();
  const res = await post(`${BASE}/approve`, { hash: kept.plan?.hash, placing: { ...AUTO, T3: null } });
  expect(res.status).toBe(200);
  const approved = await page(res);
  expect(approved.plan?.approval).toMatchObject({ by: 'Demo User', current: true });
  expect(await subtasks()).toEqual([
    ['Task T1', 'CLAIM-30', 'ios'],
    ['Task T2', 'CLAIM-31', 'android'],
  ]);
  expect(approved.notices[0]).toMatch(
    /^Created 2 tasks: CLAIM-\d+ \(T1\) under CLAIM-30, CLAIM-\d+ \(T2\) under CLAIM-31\.$/,
  );
  expect(approved.notices[1]).toBe(
    'Not created, as you chose: T3 (no platform has the repo insurer/claims-service). Create it in the tracker if it is wanted.',
  );
  const note = await deps.tracker.getNote('CLAIM-30', PLAN_APPROVAL_MARKER);
  expect(note?.text).toMatch(/^ {2}CLAIM-\d+ \(T1\) under CLAIM-30$/m);
  expect(note?.text).toMatch(/^Left uncreated: T3 \(no platform has the repo insurer\/claims-service\)\.$/m);
  const log = (await readGateLog(deps, 'CLAIM-30')).map((entry) => `${entry.by}: ${entry.what}`);
  expect(
    log.some((line) =>
      /^Demo User: Plan [0-9a-f]{12} approved: 2 tasks created, 0 already there, 1 left uncreated/.test(line),
    ),
  ).toBe(true);
  expect(
    log.some((line) =>
      /T1 is CLAIM-\d+ under CLAIM-30 \(ios\); T2 is CLAIM-\d+ under CLAIM-31 \(android\)/.test(line),
    ),
  ).toBe(true);
  expect(
    log.some((line) => /Left uncreated: T3 \(no platform has the repo insurer\/claims-service\)/.test(line)),
  ).toBe(true);
});

test('a task placed by hand goes under the story the person picked, and the gate log says who placed it', async () => {
  const { deps, keep, post, subtasks } = setup();
  const kept = await keep();
  const res = await post(`${BASE}/approve`, {
    hash: kept.plan?.hash,
    placing: { ...AUTO, T3: 'CLAIM-32' },
    byHand: ['T3'],
  });
  expect(res.status).toBe(200);
  expect(await subtasks()).toEqual([
    ['Task T1', 'CLAIM-30', 'ios'],
    ['Task T2', 'CLAIM-31', 'android'],
    ['Task T3', 'CLAIM-32', 'web'],
  ]);
  const log = (await readGateLog(deps, 'CLAIM-30')).map((entry) => entry.what);
  expect(
    log.some((line) => /^Placed by hand by Demo User: T3 is CLAIM-\d+ under CLAIM-32 \(web\)/.test(line)),
  ).toBe(true);
  const note = await deps.tracker.getNote('CLAIM-30', PLAN_APPROVAL_MARKER);
  expect(note?.text).toMatch(/^ {2}CLAIM-\d+ \(T3\) under CLAIM-32, placed by hand$/m);
});

test.each([
  ['names another story for a task that has one', { T1: 'CLAIM-31', T2: 'CLAIM-31', T3: null }],
  ['leaves a task out', { T1: 'CLAIM-30', T2: 'CLAIM-31' }],
  ['leaves uncreated a task that has a story', { T1: null, T2: 'CLAIM-31', T3: null }],
  ['picks a story that is not the slice’s', { ...AUTO, T3: 'CLAIM-1' }],
  ['names a task the plan does not have', { ...AUTO, T3: null, T9: null }],
])('a placing that %s is refused: nothing is created and nothing approved', async (_what, placing) => {
  const { keep, post, page, app, refusal, subtasks } = setup();
  const kept = await keep();
  const res = await post(`${BASE}/approve`, { hash: kept.plan?.hash, placing });
  expect(res.status).toBe(409);
  const said = await refusal(res);
  expect(said.error).toBe('placement_changed');
  expect(said.reason).toMatch(/Nothing was created/);
  expect(await subtasks()).toEqual([]);
  expect((await page(await app.request(BASE))).plan?.approval).toBeNull();
});

test('approving twice, and approving again with another story picked, never creates a task twice', async () => {
  const { keep, post, page, subtasks } = setup();
  const kept = await keep();
  await post(`${BASE}/approve`, {
    hash: kept.plan?.hash,
    placing: { ...AUTO, T3: 'CLAIM-32' },
    byHand: ['T3'],
  });
  const again = await page(
    await post(`${BASE}/approve`, {
      hash: kept.plan?.hash,
      placing: { ...AUTO, T3: 'CLAIM-30' },
      byHand: ['T3'],
    }),
  );
  expect(await subtasks()).toHaveLength(3);
  expect(again.notices[0]).toMatch(
    /^No task was created\. Already there for the same task ids, and left as they are: CLAIM-\d+ \(T1\) under CLAIM-30, CLAIM-\d+ \(T2\) under CLAIM-31, CLAIM-\d+ \(T3\) under CLAIM-32\./,
  );
});

test('when the tracker fails part of the way it says which tasks were created and which were not, records no approval, and the next approval makes the rest once', async () => {
  const { deps, keep, post, page, app, refusal, subtasks } = setup();
  const kept = await keep();
  (deps.trackerWriter as InMemoryTrackerWriter).failAfter(1);
  const placing = { ...AUTO, T3: 'CLAIM-32' };
  const res = await post(`${BASE}/approve`, { hash: kept.plan?.hash, placing, byHand: ['T3'] });
  expect(res.status).toBe(502);
  const said = await refusal(res);
  expect(said.error).toBe('tasks_not_all_created');
  expect(said.reason).toMatch(
    /^Created: CLAIM-\d+ \(T1\) under CLAIM-30\. Not created, because the tracker failed part of the way: T2, T3\. The approval was not recorded\. Approve again: a task already created is never created twice\.$/,
  );
  expect(await subtasks()).toEqual([['Task T1', 'CLAIM-30', 'ios']]);
  expect((await page(await app.request(BASE))).plan?.approval).toBeNull();
  const log = (await readGateLog(deps, 'CLAIM-30')).map((entry) => entry.what);
  expect(
    log.some((line) =>
      /approval not finished: .*T1 is CLAIM-\d+ under CLAIM-30.*not created: T2, T3/.test(line),
    ),
  ).toBe(true);

  const retried = await page(
    await post(`${BASE}/approve`, { hash: kept.plan?.hash, placing, byHand: ['T3'] }),
  );
  expect(retried.plan?.approval?.current).toBe(true);
  expect(await subtasks()).toEqual([
    ['Task T1', 'CLAIM-30', 'ios'],
    ['Task T2', 'CLAIM-31', 'android'],
    ['Task T3', 'CLAIM-32', 'web'],
  ]);
});

test('approval is not blocked when every task is unplaced and left: the plan is approved and no task is created', async () => {
  const { keep, post, page, subtasks } = setup();
  const kept = await keep(plan([planTask('T1', 'insurer/claims-service'), planTask('T2', 'manual')]));
  expect(kept.plan?.placement?.tasks.map((one) => one.under)).toEqual([null, null]);
  const approved = await page(
    await post(`${BASE}/approve`, { hash: kept.plan?.hash, placing: { T1: null, T2: null } }),
  );
  expect(approved.plan?.approval?.current).toBe(true);
  expect(await subtasks()).toEqual([]);
});

test('a plain story is approved exactly as before: no placing on its page, its tasks under the story, the same words', async () => {
  // CLAIM-2, a plain story with no plan yet: the sample's CLAIM-1 comes with one, kept and approved.
  const { deps, post, page } = setup();
  const slice = sampleData(undefined, { groupedSlice: true }).slices.find((s) => s.key === 'CLAIM-2');
  const own = {
    ...plan([planTask('T1', 'insurer/ios-app')]),
    sliceKey: 'CLAIM-2',
    examples: (slice?.examples ?? []).map((e) => ({ id: e.id, hash: e.hash })),
    tasks: [{ ...planTask('T1', 'insurer/ios-app'), examples: (slice?.examples ?? []).map((e) => e.id) }],
  };
  const kept = await page(await post('/api/slices/CLAIM-2/plan', { text: JSON.stringify(own) }));
  expect(kept.plan && 'placement' in kept.plan).toBe(false);
  const before = (await deps.tracker.listTasks('CLAIM-2')).tasks.length;
  const approved = await page(await post('/api/slices/CLAIM-2/plan/approve', { hash: kept.plan?.hash }));
  expect(approved.notices[0]).toMatch(/^Created 1 task: CLAIM-\d+ \(T1\)\.$/);
  const after = (await deps.tracker.listTasks('CLAIM-2')).tasks;
  expect(after).toHaveLength(before + 1);
  expect(after.at(-1)).not.toHaveProperty('under');
  expect(after.at(-1)).not.toHaveProperty('platform');
  const note = await deps.tracker.getNote('CLAIM-2', PLAN_APPROVAL_MARKER);
  expect(note?.text).toMatch(/^Tasks:\n {2}CLAIM-\d+ \(T1\)$/m);
  expect((await readGateLog(deps, 'CLAIM-2'))[0]?.what).toMatch(/approved: 1 task created, 0 already there$/);
});

test('when a story leaves the slice its tasks go with it: the page names the plan’s tasks no longer in view and where they are, and moves nothing', async () => {
  const { deps, app, keep, post, page } = setup();
  const kept = await keep();
  await post(`${BASE}/approve`, { hash: kept.plan?.hash, placing: { ...AUTO, T3: null } });
  const under31 = (await deps.tracker.listTasks('CLAIM-30')).tasks.find(
    (task) => task.under === 'CLAIM-31' && task.title === 'Task T2',
  );
  // CLAIM-31 is retitled, or goes out of scope: the slice is shown from the other two.
  const inner = deps.tracker.getSlice.bind(deps.tracker);
  deps.tracker.getSlice = async (key) => {
    const slice = await inner(key);
    return slice?.grouped ? { ...slice, grouped: { from: ['CLAIM-30', 'CLAIM-32'] } } : slice;
  };
  const read = await page(await app.request(BASE));
  expect(read.notices).toContain(
    `A task already created for this plan is no longer in view here: T2 (${under31?.key}) is under CLAIM-31, which is no longer one of this slice\u2019s stories. It is still there in the tracker, under that story, and is not created again unless you ask for a second copy. Rangefinder never moves a task from one story to another.`,
  );
  // Nothing was moved: the task is where it was made.
  expect(
    (await deps.tracker.listTasks('CLAIM-30')).tasks.find((task) => task.key === under31?.key)?.under,
  ).toBe('CLAIM-31');
});

test('tasks by repo carry the same lines on their tickets: tier and reason, reviewer, dark and flag, verification, stored data, deployment step', async () => {
  const { deps, keep, post, subtasks } = setup();
  const asked: Array<{ ref: string; description: string; risk?: string; under: string }> = [];
  const writer = deps.trackerWriter;
  if (!writer?.createTasksUnder) throw new Error('the sample tracker places tasks under stories');
  const create = writer.createTasksUnder.bind(writer);
  writer.createTasksUnder = async (key, tasks, actor) => {
    asked.push(...tasks);
    return create(key, tasks, actor);
  };
  const tiered = plan([
    {
      ...planTask('T1', 'insurer/ios-app'),
      risk: 'high',
      riskReason: 'The app stores the status on the device.',
      storedData: { changes: true, what: 'A status table on the device.', rollback: 'Drop the table.' },
      verify: 'The store test.',
    } as ReturnType<typeof planTask>,
    { ...planTask('T2', 'insurer/android-app'), risk: 'low', riskReason: 'A label.' } as ReturnType<
      typeof planTask
    >,
  ]);
  const kept = await keep(tiered);
  // A high-tier task with nobody named asks for the line here too, and nothing is created.
  const held = await post(`${BASE}/approve`, { hash: kept.plan?.hash, placing: AUTO });
  expect([held.status, (await held.json()).error]).toEqual([409, 'reviewer_reason_needed']);
  expect(await subtasks()).toEqual([]);
  const done = await post(`${BASE}/approve`, {
    hash: kept.plan?.hash,
    placing: AUTO,
    reviewers: { T1: 'Sam Okoro' },
  });
  expect(done.status).toBe(200);
  expect(asked.map((one) => [one.ref, one.under, one.risk])).toEqual([
    ['T1', 'CLAIM-30', 'high'],
    ['T2', 'CLAIM-31', 'low'],
  ]);
  expect(asked[0]?.description.split('\n').slice(3, 9)).toEqual([
    'Risk: high. Reason: The app stores the status on the device.',
    'Reviewer: Sam Okoro',
    'Dark: yes, behind the flag claims.live-status',
    'Verified by: The store test.',
    'Stored data: changes. A status table on the device. Rollback: Drop the table.',
    'Manual deployment step: none said',
  ]);
  expect(asked[1]?.description).toContain('Reviewer: none needed (low risk');
});

test('tasks created afterwards for an approved plan carry the reviewer the approval named, and nobody is asked again', async () => {
  const { deps, keep, post } = setup();
  const asked: Array<{ ref: string; description: string }> = [];
  const writer = deps.trackerWriter;
  if (!writer?.createTasksUnder) throw new Error('the sample tracker places tasks under stories');
  const create = writer.createTasksUnder.bind(writer);
  writer.createTasksUnder = async (key, tasks, actor) => {
    asked.push(...tasks);
    return create(key, tasks, actor);
  };
  const tiered = plan([
    { ...planTask('T1', 'insurer/ios-app'), risk: 'high', riskReason: 'r' } as ReturnType<typeof planTask>,
  ]);
  const kept = await keep(tiered);
  // Approved with no placing said: the approval is recorded, with its reviewer, and no task is created.
  const approved = await post(`${BASE}/approve`, { hash: kept.plan?.hash, reviewers: { T1: 'Sam Okoro' } });
  expect(approved.status).toBe(200);
  expect(asked).toEqual([]);
  const made = await post(`${BASE}/tasks`, { hash: kept.plan?.hash, placing: { T1: 'CLAIM-30' } });
  expect(made.status).toBe(200);
  expect(asked[0]?.description).toContain('Reviewer: Sam Okoro');
});
