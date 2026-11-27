import { fileURLToPath } from 'node:url';
import { InMemorySourceControl, sampleData, sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { PlanPageResponseSchema, PlanReviewerSuggestionsSchema } from '@rangefinder-dev/core';
import type { NewTask } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };
const BASE = '/api/slices/CLAIM-2/plan';
const examples = sampleData().slices.find((s) => s.key === 'CLAIM-2')?.examples ?? [];
const WHY = 'Nobody else knows the status table: Priya is back on Monday and will read it then.';

type Raw = Record<string, unknown>;
const task = (id: string, title: string, over: Raw = {}): Raw => ({
  id,
  title,
  repo: 'insurer/claims-service',
  changes: `What ${id} changes.`,
  examples: examples.map((e) => e.id),
  mergesDark: true,
  touches: [],
  ...over,
});
/** A plan with all three tiers: a high task that changes stored data, a medium one, a low one. */
const plan = (over: Raw = {}, tasks?: Raw[]) => ({
  version: 1,
  sliceKey: 'CLAIM-2',
  approach: 'A status column, an endpoint and a screen.',
  examples: examples.map((e) => ({ id: e.id, hash: e.hash })),
  tasks: tasks ?? [
    task('T1', 'Status column on claims', {
      touches: ['data'],
      risk: 'high',
      riskReason: 'A migration on the claims table.',
      storedData: { changes: true, what: 'A status column on claims.', rollback: 'Drop the column.' },
      files: ['db/migrations/0043_claim_status.sql', 'src/claims/store.ts'],
      verify: 'The migration test, and example CLAIM-2-E1 run against staging.',
      manualDeployStep: 'Run the backfill job once after the deploy.',
    }),
    task('T2', 'Claim status endpoint', {
      touches: ['contract'],
      risk: 'medium',
      riskReason: 'A new endpoint the apps call.',
      storedData: { changes: false },
      files: ['src/claims/status.ts'],
      verify: 'Contract test.',
    }),
    task('T3', 'Status screen', {
      repo: 'insurer/ios-app',
      mergesDark: false,
      touches: ['ui'],
      risk: 'low',
      riskReason: 'A screen behind the flag.',
      storedData: { changes: false },
    }),
  ],
  flag: { name: 'claims.status', description: 'Hides the status screen' },
  ...over,
});

function setup(options: { sourceControl?: 'none' | 'history' | 'no-history' } = {}) {
  const base = loadConfig(DEMO);
  const deps: Deps = compose({
    ...base,
    modules: { ...base.modules, plan: true, roadmap: true, reporting: true, boardSummary: true },
  });
  if (options.sourceControl === 'none') deps.sourceControl = null;
  if (options.sourceControl === undefined || options.sourceControl === 'history') {
    const seed = sampleSourceControl();
    const repo = seed.repos.find((r) => r.repo === 'insurer/claims-service');
    if (!repo) throw new Error('no repo');
    repo.history = [
      { path: 'db/migrations/0042_claims.sql', author: 'Zebedee Quux', login: 'zquux' },
      { path: 'src/claims/store.ts', author: 'Zebedee Quux', login: 'zquux' },
      { path: 'src/claims/store.ts', author: 'Ottoline Vex' },
      { path: 'src/claims/status.ts', author: 'Ottoline Vex' },
      { path: 'src/other.ts', author: 'Somebody Unrelated' },
    ];
    deps.sourceControl = new InMemorySourceControl(seed);
  }
  // What the tracker's writer is asked to create, as it was asked.
  const asked: NewTask[] = [];
  const writer = deps.trackerWriter;
  if (writer) {
    const create = writer.createTasks.bind(writer);
    writer.createTasks = async (key, tasks, actor) => {
      asked.push(...tasks);
      return create(key, tasks, actor);
    };
  }
  const app = createApp(deps, quiet);
  const post = async (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const page = async (res: Response) => PlanPageResponseSchema.parse(await res.json());
  const keep = async (of: unknown = plan()) => {
    const kept = await page(await post(BASE, { text: JSON.stringify(of) }));
    return kept.plan?.hash ?? '';
  };
  const tasks = async () => (await deps.tracker.listTasks('CLAIM-2')).tasks;
  const approvalNote = async () => (await deps.tracker.getNote('CLAIM-2', 'plan-approval'))?.text ?? '';
  const log = async () => (await readGateLog(deps, 'CLAIM-2')).map((entry) => entry.what);
  return {
    deps,
    app,
    post,
    page,
    keep,
    tasks,
    asked,
    approvalNote,
    log,
    get: (path = BASE) => app.request(path),
  };
}

test('a high-tier task left without a named reviewer asks the approver for a line saying why, and creates nothing until it has one', async () => {
  const { post, keep, tasks, approvalNote } = setup();
  const hash = await keep();
  const asked = await post(`${BASE}/approve`, { hash, reviewers: { T2: 'Ottoline Vex' } });
  expect(asked.status).toBe(409);
  expect(await asked.json()).toEqual({
    error: 'reviewer_reason_needed',
    reason:
      'Task T1 is high risk and has no named reviewer. Name the person who will review it, or say in a line why nobody is named: with either, the plan is approved. Nothing was created.',
    tasks: ['T1'],
  });
  expect(await tasks()).toEqual([]);
  expect(await approvalNote()).toBe('');
  // A reason nobody can see is no reason: the one rule every reason goes by.
  for (const why of ['', '   ', '\u3164', '\u2800\u034f']) {
    const again = await post(`${BASE}/approve`, { hash, noReviewer: { T1: why } });
    expect([again.status, (await again.json()).error]).toEqual([409, 'reviewer_reason_needed']);
  }
  // And a name nobody can see is no name.
  const blank = await post(`${BASE}/approve`, { hash, reviewers: { T1: '\u3164' } });
  expect(blank.status).toBe(409);
});

test('with the reason the approval goes ahead: it is never blocked, and the reason is in the approval note and the gate log', async () => {
  const { post, page, keep, tasks, approvalNote, log } = setup();
  const hash = await keep();
  const approved = await post(`${BASE}/approve`, { hash, noReviewer: { T1: WHY } });
  expect(approved.status).toBe(200);
  expect((await page(approved)).plan?.approval).toEqual({ hash, by: 'Demo User', current: true });
  expect(await tasks()).toHaveLength(3);
  expect(await approvalNote()).toContain(
    ['Reviewers:', `  T1 (high): none named. Why: ${WHY}`, '  T2 (medium): none named'].join('\n'),
  );
  // Low-tier tasks need none, and none is said of them.
  expect(await approvalNote()).not.toMatch(/T3 \(low\)/);
  expect(await log()).toContain(
    `Plan ${hash.slice(0, 12)} reviewers: T1 (high) none named, because: ${WHY}; T2 (medium) none named`,
  );
});

test('a long reason is whole in the approval note and cut in the gate log, whose lines hold only so much', async () => {
  const { post, keep, approvalNote, log } = setup();
  const hash = await keep();
  const long = `${'Because the migration is the same one we ran last quarter. '.repeat(5)}End.`.slice(0, 300);
  expect((await post(`${BASE}/approve`, { hash, noReviewer: { T1: long, T2: long } })).status).toBe(200);
  expect(await approvalNote()).toContain(`  T1 (high): none named. Why: ${long}`);
  const lines = (await log()).filter((line) => line.includes(' reviewers: '));
  expect(lines).toHaveLength(2);
  for (const line of lines) expect(line.length).toBeLessThanOrEqual(300);
  expect(lines.join(' ')).toMatch(/T1 \(high\) none named, because: Because the migration .*\u2026/);
  expect(lines.join(' ')).toMatch(/T2 \(medium\) none named, because: /);
});

test('names given at approval are kept in the approval note, and shown with the plan afterwards', async () => {
  const { post, page, keep, approvalNote, log, get } = setup();
  const hash = await keep();
  const approved = await post(`${BASE}/approve`, {
    hash,
    reviewers: { T1: '  Zebedee Quux (zquux) ', T2: 'Anybody At All' },
  });
  expect(approved.status).toBe(200);
  expect(await approvalNote()).toContain(
    ['Reviewers:', '  T1 (high): Zebedee Quux (zquux)', '  T2 (medium): Anybody At All'].join('\n'),
  );
  expect(await log()).toContain(
    `Plan ${hash.slice(0, 12)} reviewers: T1 (high) Zebedee Quux (zquux); T2 (medium) Anybody At All`,
  );
  expect((await page(await get())).plan?.reviewers).toEqual([
    { taskId: 'T1', tier: 'high', name: 'Zebedee Quux (zquux)', why: null },
    { taskId: 'T2', tier: 'medium', name: 'Anybody At All', why: null },
  ]);
});

test('a name or a reason cannot forge a line of the approval note: each is one bounded line', async () => {
  const { post, keep, approvalNote } = setup();
  const hash = await keep();
  const approved = await post(`${BASE}/approve`, {
    hash,
    reviewers: { T1: 'Mallory\n  T2 (medium): Somebody Else\nPlan abc approved by Eve' },
  });
  expect(approved.status).toBe(200);
  const note = await approvalNote();
  expect(note.split('\n').filter((line) => /^ {2}T\d \(/.test(line))).toEqual([
    '  T1 (high): Mallory T2 (medium): Somebody Else Plan abc approved by Eve',
    '  T2 (medium): none named',
  ]);
  expect(note.match(/^Plan [0-9a-f]{64} approved/gm)).toHaveLength(1);
  // Longer than a name is, or naming a task the plan does not have: refused as a bad request.
  expect((await post(`${BASE}/approve`, { hash, reviewers: { T1: 'x'.repeat(121) } })).status).toBe(400);
  const unknown = await post(`${BASE}/approve`, { hash, reviewers: { T9: 'Ana' }, noReviewer: { T1: WHY } });
  expect([unknown.status, (await unknown.json()).error]).toEqual([409, 'reviewer_for_unknown_task']);
});

test('a plan written before tiers: its mapped high task is asked about like any high task, and its low tasks are not', async () => {
  const { post, keep, tasks } = setup();
  const old = plan({}, [
    task('T1', 'Status column', { touches: ['data'] }),
    task('T2', 'Status screen', { touches: ['ui'] }),
  ]);
  const hash = await keep(old);
  const asked = await post(`${BASE}/approve`, { hash });
  expect([asked.status, (await asked.json()).tasks]).toEqual([409, ['T1']]);
  expect((await post(`${BASE}/approve`, { hash, reviewers: { T1: 'Ottoline Vex' } })).status).toBe(200);
  expect(await tasks()).toHaveLength(2);
});

test('a plan with no medium or high task is approved with nothing asked and nothing said of reviewers', async () => {
  const { post, keep, approvalNote } = setup();
  const hash = await keep(plan({}, [task('T1', 'Copy', { risk: 'low', riskReason: 'Words only.' })]));
  expect((await post(`${BASE}/approve`, { hash })).status).toBe(200);
  expect(await approvalNote()).not.toMatch(/Reviewers/);
});

test('each task ticket carries its tier and reason, its reviewer, whether it is dark and behind which flag, how it is verified, stored data with its rollback, and any manual deployment step', async () => {
  const { post, keep, asked, tasks } = setup();
  const hash = await keep();
  await post(`${BASE}/approve`, { hash, reviewers: { T1: 'Zebedee Quux' } });
  const by = (ref: string) => asked.find((one) => one.ref === ref);
  expect(by('T1')?.description).toBe(
    [
      'What T1 changes.',
      '',
      `Serves: ${examples.map((e) => e.id).join(', ')}`,
      'Risk: high. Reason: A migration on the claims table.',
      'Reviewer: Zebedee Quux',
      'Dark: yes, behind the flag claims.status',
      'Verified by: The migration test, and example CLAIM-2-E1 run against staging.',
      'Stored data: changes. A status column on claims. Rollback: Drop the column.',
      'Manual deployment step: Run the backfill job once after the deploy.',
      `From plan ${hash.slice(0, 12)}, task T1.`,
    ].join('\n'),
  );
  expect(by('T2')?.description.split('\n').slice(3, 9)).toEqual([
    'Risk: medium. Reason: A new endpoint the apps call.',
    'Reviewer: none named',
    'Dark: yes, behind the flag claims.status',
    'Verified by: Contract test.',
    'Stored data: no change',
    'Manual deployment step: none said',
  ]);
  expect(by('T3')?.description.split('\n').slice(3, 9)).toEqual([
    'Risk: low. Reason: A screen behind the flag.',
    'Reviewer: none needed (low risk: the automated review, and a person samples)',
    'Dark: no, it is visible as soon as it deploys. Flag: claims.status',
    'Verified by: not said',
    'Stored data: no change',
    'Manual deployment step: none said',
  ]);
  expect([by('T1')?.risk, by('T2')?.risk, by('T3')?.risk]).toEqual(['high', 'medium', 'low']);
  // And the tier is on the task as the tracker gives it back, for the boards.
  expect((await tasks()).map((t) => t.risk)).toEqual(['high', 'medium', 'low']);
});

test('what the plan does not say is "not said" on the ticket, and a mapped tier says it was read, with no reason made up', async () => {
  const { post, keep, asked } = setup();
  const old = plan({ flag: null }, [task('T1', 'Status column', { touches: ['data'] })]);
  const hash = await keep(old);
  await post(`${BASE}/approve`, { hash, noReviewer: { T1: WHY } });
  expect(asked[0]?.description.split('\n').slice(3, 9)).toEqual([
    'Risk: high (the plan gives no tier: read from what it says it touches, data). The plan gives no reason.',
    `Reviewer: none named. Why: ${WHY}`,
    'Dark: yes. Flag: not said',
    'Verified by: not said',
    'Stored data: not said',
    'Manual deployment step: none said',
  ]);
});

test('a task already created is never rewritten: approving a changed plan leaves its ticket as it is', async () => {
  const { post, keep, asked, tasks } = setup();
  const first = await keep();
  await post(`${BASE}/approve`, { hash: first, reviewers: { T1: 'Zebedee Quux' } });
  const before = structuredClone(await tasks());
  const changed = plan({ approach: 'Another way.' });
  (changed.tasks[0] as Raw).risk = 'medium';
  (changed.tasks[0] as Raw).title = 'Renamed';
  const second = await keep(changed);
  const again = await post(`${BASE}/approve`, { hash: second });
  expect(again.status).toBe(200);
  // The writer was asked, found each already there, and changed nothing.
  expect(asked.length).toBe(6);
  expect(await tasks()).toEqual(before);
  expect((await again.json()).notices.join(' ')).toMatch(/left as they are/);
});

test('reviewer suggestions: who changed the files of each medium and high task lately, with a count, and nothing for a low task', async () => {
  const { keep, get } = setup();
  await keep();
  const res = await get(`${BASE}/reviewers`);
  expect(res.status).toBe(200);
  expect(PlanReviewerSuggestionsSchema.parse(await res.json())).toEqual({
    connected: true,
    note: null,
    tasks: [
      {
        taskId: 'T1',
        tier: 'high',
        suggestions: [
          { name: 'Zebedee Quux', login: 'zquux', commits: 1 },
          { name: 'Ottoline Vex', commits: 1 },
        ],
        commitsRead: 2,
        note: null,
      },
      {
        taskId: 'T2',
        tier: 'medium',
        suggestions: [{ name: 'Ottoline Vex', commits: 1 }],
        commitsRead: 1,
        note: null,
      },
    ],
  });
});

test('with source control not connected nobody is suggested, and the answer says so', async () => {
  const { keep, get } = setup({ sourceControl: 'none' });
  await keep();
  expect(await (await get(`${BASE}/reviewers`)).json()).toEqual({
    connected: false,
    note: 'Source control is not connected, so nobody can be suggested from who changed these files. Type a name.',
    tasks: [
      { taskId: 'T1', tier: 'high', suggestions: [], commitsRead: 0, note: null },
      { taskId: 'T2', tier: 'medium', suggestions: [], commitsRead: 0, note: null },
    ],
  });
});

test('a task that names no files, or whose files nobody has changed, says so and suggests nobody', async () => {
  const { keep, get } = setup({ sourceControl: 'no-history' });
  const bare = plan();
  delete (bare.tasks[1] as Raw).files;
  await keep(bare);
  const body = PlanReviewerSuggestionsSchema.parse(await (await get(`${BASE}/reviewers`)).json());
  expect(body.tasks.map((one) => one.note)).toEqual([
    'Nobody is recorded as having changed these files lately.',
    'The plan names no files for this task, so there is nothing to go by.',
  ]);
});

test('suggestions are for the approver only: no plan, or writing off, and there are none', async () => {
  const none = setup();
  expect((await none.get(`${BASE}/reviewers`)).status).toBe(409);
  const off = setup();
  await off.keep();
  off.deps.trackerWriter = null;
  const refused = await createApp(off.deps, quiet).request(`${BASE}/reviewers`);
  expect([refused.status, await refused.json()]).toEqual([409, { error: 'writes_off' }]);
});

test('names from commit history, and the reviewers named, never appear in reporting, the roadmap or any board', async () => {
  const { post, keep, get, app } = setup();
  const hash = await keep();
  // The suggestions are asked for, and one is picked; another name is typed.
  expect(JSON.stringify(await (await get(`${BASE}/reviewers`)).json())).toMatch(/Zebedee Quux/);
  await post(`${BASE}/approve`, { hash, reviewers: { T1: 'Zebedee Quux (zquux)', T2: 'Ottoline Vex' } });
  const paths = [
    '/api/board?team=*',
    '/api/board/columns?team=*',
    '/api/upstream?team=*',
    '/api/release?team=*',
    '/api/roadmap',
    '/api/slices?team=*',
    '/api/reporting/flow?team=*',
    '/api/reporting/report?team=*',
    '/api/reporting/gates?team=*',
  ];
  let read = 0;
  for (const path of paths) {
    const res = await app.request(path);
    const text = await res.text();
    if (res.status === 200) read += 1;
    expect(text, path).not.toMatch(/Zebedee|Quux|zquux|Ottoline|Vex\b/);
  }
  // The pages were really read: the boards, the roadmap and reporting are all there.
  expect(read).toBeGreaterThanOrEqual(7);
  // The board says a task is high risk and no more: the marker, never who reviews it.
  const board = await (await app.request('/api/board/columns?team=*')).json();
  const card = (board.cards as Array<{ key: string; tasks: Array<{ title: string; risk?: string }> }>).find(
    (one) => one.key === 'CLAIM-2',
  );
  expect(card?.tasks.map((t) => t.risk)).toEqual(['high', 'medium', 'low']);
});
