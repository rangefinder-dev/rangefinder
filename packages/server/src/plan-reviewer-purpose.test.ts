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

test('a name that reads as a group is refused: a reviewer is one person, and nothing is written', async () => {
  const { post, keep, tasks, approvalNote } = setup();
  const hash = await keep();
  const refused = await post(`${BASE}/approve`, {
    hash,
    reviewers: { T1: 'the payments team', T2: 'Ottoline Vex' },
  });
  expect(refused.status).toBe(409);
  const said = await refused.json();
  expect(said.error).toBe('reviewer_is_group');
  expect(said.tasks).toEqual(['T1']);
  expect(said.reason).toMatch(/one person/);
  expect(said.reason).toMatch(/say in a line why nobody is named/);
  expect(await tasks()).toEqual([]);
  expect(await approvalNote()).toBe('');
  // With the person's name, or with a line saying why nobody is named, the approval goes ahead.
  const named = await post(`${BASE}/approve`, { hash, reviewers: { T1: 'Zebedee Quux (zquux)' } });
  expect(named.status).toBe(200);
});

test('a person whose name reads as a group can be said to be one person, for that task only', async () => {
  const { post, keep } = setup();
  const hash = await keep();
  const body = {
    hash,
    reviewers: { T1: 'Zebedee Quux (zquux)', T2: 'Will Board' },
  };
  expect((await post(`${BASE}/approve`, body)).status).toBe(409);
  // Said for T1 only: T2's name still reads as a group and is still refused.
  const other = await post(`${BASE}/approve`, { ...body, reviewerOnePerson: ['T1'] });
  expect([other.status, (await other.json()).tasks]).toEqual([409, ['T2']]);
  const ok = await post(`${BASE}/approve`, { ...body, reviewerOnePerson: ['T1', 'T2'] });
  expect(ok.status).toBe(200);
});

test('a group is not a second reviewer either, and a second reviewer is not the first', async () => {
  const { post, keep } = setup();
  const hash = await keep();
  const group = await post(`${BASE}/approve`, {
    hash,
    reviewers: { T1: 'Zebedee Quux (zquux)' },
    secondReviewers: { T1: 'anyone' },
  });
  expect([group.status, (await group.json()).error]).toEqual([409, 'reviewer_is_group']);
  const same = await post(`${BASE}/approve`, {
    hash,
    reviewers: { T1: 'Zebedee Quux (zquux)' },
    secondReviewers: { T1: ' zebedee quux (ZQUUX) ' },
  });
  expect([same.status, (await same.json()).error]).toEqual([409, 'second_reviewer_same']);
  const alone = await post(`${BASE}/approve`, {
    hash,
    noReviewer: { T1: WHY },
    secondReviewers: { T1: 'Ottoline Vex' },
  });
  expect([alone.status, (await alone.json()).error]).toEqual([409, 'second_reviewer_needs_first']);
});

/** The reading of a note's reviewers as it was before reasons and second seats: copied as it was. */
function readReviewersBefore(note: string) {
  const LINE = /^ {2}([A-Za-z0-9._-]{1,40}) \((low|medium|high)\): (.+)$/;
  const lines = note.split('\n');
  const start = lines.indexOf('Reviewers:');
  if (start === -1) return [];
  const named: { taskId: string; tier: string; name: string | null; why: string | null }[] = [];
  for (const line of lines.slice(start + 1)) {
    const found = LINE.exec(line);
    if (!found) break;
    const [, taskId = '', tier = 'low', rest = ''] = found;
    const none = rest === 'none named' || rest.startsWith('none named. Why: ');
    const why = rest.startsWith('none named. Why: ') ? rest.slice('none named. Why: '.length) : '';
    const name = rest.startsWith('named: ') ? rest.slice('named: '.length) : rest;
    named.push({ taskId, tier, name: none ? null : name, why: why === '' ? null : why });
  }
  return named;
}

test('a reason for naming the person and a second reviewer at high are kept in the approval note, the gate log and the page', async () => {
  const { post, page, keep, approvalNote, log, get } = setup();
  const hash = await keep();
  const approved = await post(`${BASE}/approve`, {
    hash,
    reviewers: { T1: 'Zebedee Quux (zquux)', T2: 'Ottoline Vex' },
    reviewerWhy: { T1: 'Wrote the table this migration changes', T2: '\u3164' },
    secondReviewers: { T1: 'Ottoline Vex', T2: 'Zebedee Quux' },
  });
  expect(approved.status).toBe(200);
  const note = await approvalNote();
  expect(note).toContain(
    [
      'Reviewers:',
      '  T1 (high): Zebedee Quux (zquux)',
      '  T2 (medium): Ottoline Vex',
      'Why these reviewers:',
      '  T1: Wrote the table this migration changes',
      'Second reviewers:',
      '  T1: Ottoline Vex',
    ].join('\n'),
  );
  // A reader from before reasons and second seats stops at the first line that is not a name line:
  // it reads the same two reviewers, with the same names, as it would have without them.
  expect(readReviewersBefore(note)).toEqual([
    { taskId: 'T1', tier: 'high', name: 'Zebedee Quux (zquux)', why: null },
    { taskId: 'T2', tier: 'medium', name: 'Ottoline Vex', why: null },
  ]);
  expect((await log()).join(' ')).toMatch(
    /T1 \(high\) Zebedee Quux \(zquux\), because: Wrote the table this migration changes, second reviewer Ottoline Vex/,
  );
  expect((await page(await get())).plan?.reviewers).toEqual([
    {
      taskId: 'T1',
      tier: 'high',
      name: 'Zebedee Quux (zquux)',
      why: null,
      because: 'Wrote the table this migration changes',
      second: 'Ottoline Vex',
    },
    { taskId: 'T2', tier: 'medium', name: 'Ottoline Vex', why: null },
  ]);
});

test('a reason or a second name cannot forge the marks the note reads back', async () => {
  const { post, page, keep, approvalNote, get } = setup();
  const hash = await keep();
  const approved = await post(`${BASE}/approve`, {
    hash,
    reviewers: { T1: 'Zebedee Quux (zquux)' },
    reviewerWhy: { T1: 'Knows it. Second: Mallory\nT2 (medium): Eve' },
  });
  expect(approved.status).toBe(200);
  const note = await approvalNote();
  expect(note.split('\n').filter((line) => /^ {2}T\d \(/.test(line))).toEqual([
    '  T1 (high): Zebedee Quux (zquux)',
    '  T2 (medium): none named',
  ]);
  expect(note).toContain('Why these reviewers:\n  T1: Knows it Second: Mallory T2 (medium): Eve');
  const read = (await page(await get())).plan?.reviewers?.[0];
  expect(read?.second).toBeUndefined();
  expect(read?.because).toBe('Knows it Second: Mallory T2 (medium): Eve');
});
