import { fileURLToPath } from 'node:url';
import type { InMemoryTracker, InMemoryTrackerWriter } from '@rangefinder-dev/adapter-memory';
import { sampleData } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { ErrorResponseSchema, PlanPageResponseSchema } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { GATE_LOG_MARKER, readGateLog } from './gate-log.js';
import { PLAN_APPROVAL_MARKER } from './plan-page.js';

/*
 * Tasks by repo, where it could go wrong: a story that has left the slice with a task of the plan
 * under it, a gate log that cannot be read, a placing that is no longer what the slice gives, an
 * approval made without saying where the tasks go. The sample's CLAIM-30 is shown from CLAIM-30
 * (iOS), CLAIM-31 (Android) and CLAIM-32 (web).
 */

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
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
/** T1 is Android's, T2 is iOS's, T3 is no platform's. */
const plan = (approach = 'One subscription on each platform.') => ({
  version: 1,
  sliceKey: 'CLAIM-30',
  approach,
  examples: examples.map((e) => ({ id: e.id, hash: e.hash })),
  tasks: [
    planTask('T1', 'insurer/android-app'),
    planTask('T2', 'insurer/ios-app'),
    planTask('T3', 'insurer/claims-service'),
  ],
  flag: { name: 'claims.live-status', description: 'Hides live status' },
});

function setup() {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, plan: true },
    tracker: { kind: 'memory', groupedSlice: true },
  });
  const deps: Deps = compose(config, {});
  const app = createApp(deps, { logError: () => undefined });
  const post = async (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const page = async (res: Response) => PlanPageResponseSchema.parse(await res.json());
  const refusal = async (res: Response) => ErrorResponseSchema.parse(await res.json());
  const read = async () => page(await app.request(BASE));
  /** Every ticket of the sample titled as a plan task, wherever it now is: [title, story]. */
  const made = async () =>
    [...(await deps.tracker.listTasks('CLAIM-30')).tasks, ...(await deps.tracker.listTasks('CLAIM-31')).tasks]
      .filter((task) => task.title.startsWith('Task '))
      .map((task) => [task.title, task.under])
      .sort();
  const keep = async (given = plan()) => page(await post(BASE, { text: JSON.stringify(given) }));
  const tracker = deps.tracker as InMemoryTracker;
  const writer = deps.trackerWriter as InMemoryTrackerWriter;
  const log = async () => (await readGateLog(deps, 'CLAIM-30')).map((entry) => entry.what);
  return { deps, app, post, page, refusal, read, made, keep, tracker, writer, log };
}
const ALL = { T1: 'CLAIM-31', T2: 'CLAIM-30', T3: null };
const task = (shown: Awaited<ReturnType<ReturnType<typeof setup>['read']>>, ref: string) =>
  shown.plan?.placement?.tasks.find((one) => one.ref === ref);

test('after a failure part of the way, a task made under a story that then leaves is named on the page, is not created again by default, and a second copy needs the person’s say for that task', async () => {
  const { keep, post, read, refusal, made, tracker, writer, log } = setup();
  const kept = await keep();
  writer.failAfter(1);
  expect((await post(`${BASE}/approve`, { hash: kept.plan?.hash, placing: ALL })).status).toBe(502);
  expect(await made()).toEqual([['Task T1', 'CLAIM-31']]);
  tracker.storyLeaves('CLAIM-31');

  // The plan is not approved, so approval is offered: this is when it matters.
  const shown = await read();
  expect(shown.plan?.approval).toBeNull();
  const t1 = task(shown, 'T1');
  expect(t1?.already).toMatchObject({
    key: expect.stringMatching(/^CLAIM-\d+$/),
    under: 'CLAIM-31',
    gone: true,
  });
  expect(shown.notices.join('\n')).toMatch(
    /A task already created for this plan is no longer in view here: T1 \(CLAIM-\d+\) is under CLAIM-31, which is no longer one of this slice’s stories\. It is still there in the tracker, under that story, and is not created again unless you ask for a second copy\. Rangefinder never moves a task from one story to another\./,
  );

  // A hand-made placing that puts T1 somewhere without saying "a second copy" is refused whole.
  const sneaky = await post(`${BASE}/approve`, {
    hash: kept.plan?.hash,
    placing: { T1: 'CLAIM-32', T2: 'CLAIM-30', T3: null },
    byHand: ['T1'],
  });
  expect(sneaky.status).toBe(409);
  expect((await refusal(sneaky)).error).toBe('placement_changed');
  expect(await made()).toEqual([['Task T1', 'CLAIM-31']]);

  // Left as it is, the rest is created and T1 is not made again.
  const done = await post(`${BASE}/approve`, {
    hash: kept.plan?.hash,
    placing: { T1: null, T2: 'CLAIM-30', T3: null },
  });
  expect(done.status).toBe(200);
  expect(await made()).toEqual([
    ['Task T1', 'CLAIM-31'],
    ['Task T2', 'CLAIM-30'],
  ]);
  expect(
    (await log()).some((line) =>
      /^Not created again: T1 \(already CLAIM-\d+ under CLAIM-31, which is no longer one of the stories\)/.test(
        line,
      ),
    ),
  ).toBe(true);
});

test('a second copy is created only when asked for by name, and the gate log says it is one and who chose it', async () => {
  const { keep, post, made, tracker, writer, log } = setup();
  const kept = await keep();
  writer.failAfter(1);
  await post(`${BASE}/approve`, { hash: kept.plan?.hash, placing: ALL });
  tracker.storyLeaves('CLAIM-31');
  const res = await post(`${BASE}/approve`, {
    hash: kept.plan?.hash,
    placing: { T1: 'CLAIM-32', T2: 'CLAIM-30', T3: null },
    byHand: ['T1'],
    again: ['T1'],
  });
  expect(res.status).toBe(200);
  expect(await made()).toEqual([
    ['Task T1', 'CLAIM-31'],
    ['Task T1', 'CLAIM-32'],
    ['Task T2', 'CLAIM-30'],
  ]);
  expect(
    (await log()).some((line) =>
      /^Second copy, chosen by Demo User: T1 is CLAIM-\d+ under CLAIM-32 \(web\)/.test(line),
    ),
  ).toBe(true);
});

test('a revised plan with the same task ids, after a story left with a task under it: the task is named and not created again by default', async () => {
  const { keep, post, page, read, made, tracker } = setup();
  const kept = await keep();
  expect((await post(`${BASE}/approve`, { hash: kept.plan?.hash, placing: ALL })).status).toBe(200);
  tracker.storyLeaves('CLAIM-31');
  const revised = await page(
    await post(BASE, {
      text: JSON.stringify(plan('A revised approach, the same tasks.')),
      shown: { hash: kept.plan?.hash, story: kept.plan?.on ?? null },
    }),
  );
  expect(revised.plan?.hash).not.toBe(kept.plan?.hash);
  const shown = await read();
  expect(task(shown, 'T1')?.already).toMatchObject({ under: 'CLAIM-31', gone: true });
  // T2 is there under a story that is still the slice's: said, and never a second copy.
  expect(task(shown, 'T2')?.already).toMatchObject({ under: 'CLAIM-30', gone: false });
  expect(shown.notices.join('\n')).toMatch(/no longer in view here: T1 \(CLAIM-\d+\) is under CLAIM-31/);
  const res = await post(`${BASE}/approve`, {
    hash: revised.plan?.hash,
    placing: { T1: null, T2: 'CLAIM-30', T3: null },
  });
  expect(res.status).toBe(200);
  expect(await made()).toEqual([
    ['Task T1', 'CLAIM-31'],
    ['Task T2', 'CLAIM-30'],
  ]);
});

test('when the gate log cannot be read the page says earlier tasks could not be checked, and each task is created only on the person’s say for it', async () => {
  const { deps, keep, post, read, refusal, made } = setup();
  const kept = await keep();
  const inner = deps.tracker.getNote.bind(deps.tracker);
  let down = true;
  deps.tracker.getNote = async (key, marker) => {
    if (down && marker === GATE_LOG_MARKER) throw new PortUnavailableError('tracker');
    return inner(key, marker);
  };
  const shown = await read();
  expect(shown.plan?.placement?.unchecked).toBe(true);
  expect(shown.notices.join('\n')).toMatch(/Earlier tasks could not be checked/);
  const plain = await post(`${BASE}/approve`, { hash: kept.plan?.hash, placing: ALL });
  expect(plain.status).toBe(409);
  expect((await refusal(plain)).reason).toMatch(/earlier tasks could not be checked/i);
  expect(await made()).toEqual([]);
  // Said for T2 only: T2 is created, T1 is not.
  const some = await post(`${BASE}/approve`, {
    hash: kept.plan?.hash,
    placing: { T1: null, T2: 'CLAIM-30', T3: null },
    again: ['T2'],
  });
  expect(some.status).toBe(200);
  expect(await made()).toEqual([['Task T2', 'CLAIM-30']]);
  down = false;
});

test('a story sent for a task the slice now gives no story is refused unless the person picked it by hand, and is then logged as placed by hand; one the slice places is never logged so', async () => {
  const { deps, keep, post, refusal, made, log } = setup();
  const kept = await keep();
  // The page showed T1 under CLAIM-31; by the write a second Android story has appeared.
  const inner = deps.tracker.storyPlatforms?.bind(deps.tracker);
  let second = true;
  deps.tracker.storyPlatforms = async (key, options) => {
    const found = (await inner?.(key, options)) ?? null;
    return found && second
      ? { ...found, stories: [...found.stories, { key: 'CLAIM-39', platform: 'android' }] }
      : found;
  };
  const stale = await post(`${BASE}/approve`, { hash: kept.plan?.hash, placing: ALL });
  expect(stale.status).toBe(409);
  expect((await refusal(stale)).error).toBe('placement_changed');
  expect(await made()).toEqual([]);
  second = false;
  // A task the slice places, sent as picked by hand, is refused too: the page cannot have shown a choice.
  const claimed = await post(`${BASE}/approve`, { hash: kept.plan?.hash, placing: ALL, byHand: ['T1'] });
  expect(claimed.status).toBe(409);
  expect((await post(`${BASE}/approve`, { hash: kept.plan?.hash, placing: ALL })).status).toBe(200);
  expect((await log()).some((line) => line.startsWith('Placed by hand'))).toBe(false);
});

test('a plan approved without saying where its tasks go can have them created afterwards from the page, with the same confirmation and no new approval', async () => {
  const { deps, keep, post, page, read, refusal, made, log } = setup();
  const kept = await keep();
  // As the command line, or an older page, approves: no placing.
  expect((await post(`${BASE}/approve`, { hash: kept.plan?.hash })).status).toBe(200);
  expect(await made()).toEqual([]);
  const shown = await read();
  expect(shown.plan?.approval?.current).toBe(true);
  expect(shown.plan?.placement?.approved).toBe(true);
  expect(shown.plan?.placement?.tasks.map((one) => [one.ref, one.under])).toEqual([
    ['T1', 'CLAIM-31'],
    ['T2', 'CLAIM-30'],
    ['T3', null],
  ]);
  const before = await deps.tracker.getNote('CLAIM-30', PLAN_APPROVAL_MARKER);
  // The same rules: a placing that is not what the slice gives creates nothing.
  const wrong = await post(`${BASE}/tasks`, { hash: kept.plan?.hash, placing: { ...ALL, T1: 'CLAIM-30' } });
  expect(wrong.status).toBe(409);
  expect((await refusal(wrong)).error).toBe('placement_changed');
  const created = await page(await post(`${BASE}/tasks`, { hash: kept.plan?.hash, placing: ALL }));
  expect(await made()).toEqual([
    ['Task T1', 'CLAIM-31'],
    ['Task T2', 'CLAIM-30'],
  ]);
  expect(created.notices[0]).toMatch(/^Created 2 tasks: /);
  // The approval is as it was: nobody approved again.
  expect(await deps.tracker.getNote('CLAIM-30', PLAN_APPROVAL_MARKER)).toEqual(before);
  expect(
    (await log()).some((line) =>
      /^Plan [0-9a-f]{12}, already approved: 2 tasks created, 0 already there, 1 left uncreated/.test(line),
    ),
  ).toBe(true);
  // T3 was left: the page still offers it, and says the others are there.
  const after = await read();
  expect(after.plan?.placement?.approved).toBe(true);
  expect(task(after, 'T1')?.already).toMatchObject({ under: 'CLAIM-31', gone: false });
  expect(task(after, 'T3')?.already ?? null).toBeNull();
  // Picked by hand afterwards, T3 is created; then nothing is left to offer.
  await post(`${BASE}/tasks`, { hash: kept.plan?.hash, placing: { ...ALL, T3: 'CLAIM-32' }, byHand: ['T3'] });
  expect(await made()).toHaveLength(3);
  expect((await read()).plan?.placement).toBeUndefined();
});

test('creating tasks afterwards is refused for a plan that is not approved', async () => {
  const { keep, post, refusal, made } = setup();
  const kept = await keep();
  const res = await post(`${BASE}/tasks`, { hash: kept.plan?.hash, placing: ALL });
  expect(res.status).toBe(409);
  expect((await refusal(res)).error).toBe('plan_not_approved');
  expect(await made()).toEqual([]);
});

test('when the tracker fails part of the way and the gate log cannot be written either, the answer says so', async () => {
  const { deps, keep, post, refusal, writer } = setup();
  const kept = await keep();
  writer.failAfter(1);
  const upsert = writer.upsertNote.bind(writer);
  writer.upsertNote = async (key, input) => {
    if (input.marker === GATE_LOG_MARKER) throw new PortUnavailableError('tracker');
    return upsert(key, input);
  };
  void deps;
  const res = await post(`${BASE}/approve`, { hash: kept.plan?.hash, placing: ALL });
  expect(res.status).toBe(502);
  expect((await refusal(res)).reason).toMatch(
    /Approve again: a task already created is never created twice\. The gate-log line that says this could not be written, so the slice’s page will not know of the task created if its story later leaves the slice\.$/,
  );
});

test('the gate log says each story’s platform as the writer read it at the write', async () => {
  const { keep, post, writer, log } = setup();
  const kept = await keep();
  const inner = writer.createTasksUnder.bind(writer);
  writer.createTasksUnder = async (key, tasks, actor) => {
    const result = await inner(key, tasks, actor);
    return result && { ...result, created: result.created.map((one) => ({ ...one, platform: 'as-read' })) };
  };
  expect((await post(`${BASE}/approve`, { hash: kept.plan?.hash, placing: ALL })).status).toBe(200);
  expect((await log()).some((line) => /T1 is CLAIM-\d+ under CLAIM-31 \(as-read\)/.test(line))).toBe(true);
});
