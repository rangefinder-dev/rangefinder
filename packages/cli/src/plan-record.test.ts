import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type InMemoryTrackerWriter, sampleData } from '@rangefinder-dev/adapter-memory';
import { ConfigError, compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { readPlanPage } from '@rangefinder-dev/server';
import { expect, test } from 'vitest';
import { InputError, planCheckCommand, planTasksCommand } from './plan-commands.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const claim = sampleData().slices.find((s) => s.key === 'CLAIM-2');
const examples = claim?.examples ?? [];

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
function file(content: unknown): string {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-record-')), 'plan.json');
  writeFileSync(path, JSON.stringify(content));
  return path;
}
function demo() {
  const deps: Deps = compose(loadConfig(DEMO));
  return { deps, writer: deps.trackerWriter as InMemoryTrackerWriter };
}
const check = { guidanceDirs: [], useModel: false, json: false };
const taskCount = async (deps: Deps) => (await deps.tracker.listTasks('CLAIM-2')).tasks.length;

test('the sample slice has examples to plan against', () => {
  expect(examples.length).toBeGreaterThan(0);
});

test('plan check writes nothing unless asked', async () => {
  const { deps, writer } = demo();
  await planCheckCommand(deps, 'CLAIM-2', { ...check, file: file(plan()) });
  expect(writer.notes('CLAIM-2')).toEqual([]);
});

test('plan check --record leaves the report on the slice, once, naming who recorded it', async () => {
  const { deps, writer } = demo();
  const first = await planCheckCommand(deps, 'CLAIM-2', { ...check, file: file(plan()), record: true });
  expect(first.err.join('\n')).toContain('Recorded');
  await planCheckCommand(deps, 'CLAIM-2', { ...check, file: file(plan()), record: true });
  const notes = writer.notes('CLAIM-2');
  expect(notes).toHaveLength(1);
  expect(notes[0]?.text).toContain('Plan check for CLAIM-2');
  expect(notes[0]?.attribution).toContain('on behalf of Demo User');
  expect(notes[0]?.text).toContain('This check advises');
});

test('plan tasks shows what would be created and creates nothing', async () => {
  const { deps } = demo();
  const before = await taskCount(deps);
  const lines = await planTasksCommand(deps, 'CLAIM-2', { file: file(plan()), apply: false });
  expect(lines.out.join('\n')).toMatch(/T1.*Claim status endpoint/);
  expect(lines.out.join('\n')).toContain('--apply');
  expect(await taskCount(deps)).toBe(before);
});

test('plan tasks --apply creates the tasks, records who approved which plan, and is safe to run twice', async () => {
  const { deps, writer } = demo();
  const before = await taskCount(deps);
  const first = await planTasksCommand(deps, 'CLAIM-2', {
    file: file(plan()),
    apply: true,
    reviewers: ['T1=Ana Lima'],
  });
  expect(first.out.join('\n')).toMatch(/Created 2 tasks/);
  const tasks = (await deps.tracker.listTasks('CLAIM-2')).tasks;
  expect(tasks).toHaveLength(before + 2);
  expect(tasks.some((t) => t.title === 'Claim status endpoint' && t.repo === 'insurer/claims-service')).toBe(
    true,
  );
  const approval = writer.notes('CLAIM-2').find((n) => n.marker === 'plan-approval');
  expect(approval?.text).toMatch(/approved by Demo User/);
  expect(approval?.text).toMatch(/[0-9a-f]{12}/);

  // The same approval the slice's page gives: the page shows this plan, and that it is approved.
  const page = await readPlanPage(deps, 'CLAIM-2');
  expect(page.plan?.plan.tasks.map((t) => t.id)).toEqual(['T1', 'T2']);
  expect(page.plan?.approval).toMatchObject({ current: true, by: 'Demo User' });

  const second = await planTasksCommand(deps, 'CLAIM-2', {
    file: file(plan()),
    apply: true,
    reviewers: ['T1=Ana Lima'],
  });
  expect(second.out.join('\n')).toMatch(/Created 0 tasks/);
  expect(await taskCount(deps)).toBe(before + 2);
});

test('plan tasks --apply asks for a reviewer of a high-tier task, or a line saying why none is named, and creates nothing until it has one', async () => {
  const { deps, writer } = demo();
  const before = await taskCount(deps);
  await expect(
    planTasksCommand(deps, 'CLAIM-2', { file: file(plan()), apply: true, reviewers: [] }),
  ).rejects.toThrow(
    'No tasks were created: Task T1 is high risk and has no named reviewer. Name the person who will review it, or say in a line why nobody is named: with either, the plan is approved. Nothing was created. Use --reviewer T1="A name", or --no-reviewer T1="why nobody is named".',
  );
  expect(await taskCount(deps)).toBe(before);
  expect(writer.notes('CLAIM-2').find((n) => n.marker === 'plan-approval')).toBeUndefined();
  // With a name, or with the reason, it goes ahead: approval is never blocked.
  const named = await planTasksCommand(deps, 'CLAIM-2', {
    file: file(plan()),
    apply: true,
    reviewers: ['T1=Ana Lima'],
  });
  expect(named.out.join('\n')).toMatch(/Created 2 tasks/);
  expect(writer.notes('CLAIM-2').find((n) => n.marker === 'plan-approval')?.text).toContain(
    'Reviewers:\n  T1 (high): Ana Lima',
  );
  const other = demo();
  await planTasksCommand(other.deps, 'CLAIM-2', {
    file: file(plan()),
    apply: true,
    noReviewers: ['T1=The only person who knows it is away = back Monday.'],
  });
  expect(other.writer.notes('CLAIM-2').find((n) => n.marker === 'plan-approval')?.text).toContain(
    '  T1 (high): none named. Why: The only person who knows it is away = back Monday.',
  );
});

test('plan tasks --apply keeps a reason for the named person and a second reviewer for a high task, and refuses a group as a name', async () => {
  const { deps, writer } = demo();
  await expect(
    planTasksCommand(deps, 'CLAIM-2', {
      file: file(plan()),
      apply: true,
      reviewers: ['T1=the payments team'],
    }),
  ).rejects.toThrow(/No tasks were created: The reviewer named for task T1 reads as a team or a group/);
  expect(writer.notes('CLAIM-2').find((n) => n.marker === 'plan-approval')).toBeUndefined();
  await planTasksCommand(deps, 'CLAIM-2', {
    file: file(plan()),
    apply: true,
    reviewers: ['T1=Ana Lima'],
    reviewerWhys: ['T1=Wrote the table'],
    secondReviewers: ['T1=Bo Chen'],
  });
  expect(writer.notes('CLAIM-2').find((n) => n.marker === 'plan-approval')?.text).toContain(
    '  T1 (high): Ana Lima\n',
  );
  expect(writer.notes('CLAIM-2').find((n) => n.marker === 'plan-approval')?.text).toContain(
    'Why these reviewers:\n  T1: Wrote the table\nSecond reviewers:\n  T1: Bo Chen',
  );
});

test('plan tasks --apply with --one-person keeps a name that reads as a group, for that task', async () => {
  const { deps, writer } = demo();
  await planTasksCommand(deps, 'CLAIM-2', {
    file: file(plan()),
    apply: true,
    reviewers: ['T1=Will Board'],
    onePerson: ['T1'],
  });
  expect(writer.notes('CLAIM-2').find((n) => n.marker === 'plan-approval')?.text).toContain(
    '  T1 (high): Will Board',
  );
});

test('--reviewer and --no-reviewer must name a task and say something: anything else is refused before anything is written', async () => {
  const { deps } = demo();
  for (const bad of ['Ana Lima', '=Ana', 'T1=', 'T 1=Ana']) {
    await expect(
      planTasksCommand(deps, 'CLAIM-2', { file: file(plan()), apply: true, reviewers: [bad] }),
    ).rejects.toThrow('--reviewer and --no-reviewer are written as TASK=words, for example T1="Ana Lima".');
  }
  expect((await deps.tracker.listTasks('CLAIM-2')).tasks).toEqual([]);
});

test('a plan for another slice, or written against old examples, creates nothing', async () => {
  const { deps } = demo();
  const before = await taskCount(deps);
  await expect(
    planTasksCommand(deps, 'CLAIM-2', {
      file: file(plan({ sliceKey: 'CLAIM-1' })),
      apply: true,
      reviewers: ['T1=Ana Lima'],
    }),
  ).rejects.toThrow(InputError);
  const stale = plan({ examples: examples.map((e) => ({ id: e.id, hash: 'f'.repeat(64) })) });
  await expect(
    planTasksCommand(deps, 'CLAIM-2', { file: file(stale), apply: true, reviewers: ['T1=Ana Lima'] }),
  ).rejects.toThrow(/reworded|stale|examples/i);
  expect(await taskCount(deps)).toBe(before);
});

test('with writing switched off, the commands say which setting turns it on', async () => {
  const { deps } = demo();
  deps.trackerWriter = null;
  await expect(
    planCheckCommand(deps, 'CLAIM-2', { ...check, file: file(plan()), record: true }),
  ).rejects.toThrow(ConfigError);
  await expect(
    planTasksCommand(deps, 'CLAIM-2', { file: file(plan()), apply: true, reviewers: ['T1=Ana Lima'] }),
  ).rejects.toThrow(/writes/);
});

test("approval is a person's act: without a person signed in at the keyboard nothing is created", async () => {
  const { deps } = demo();
  deps.config = { ...deps.config, identity: { ...deps.config.identity, kind: 'trusted-proxy' } as never };
  await expect(
    planTasksCommand(deps, 'CLAIM-2', { file: file(plan()), apply: true, reviewers: ['T1=Ana Lima'] }),
  ).rejects.toThrow(ConfigError);
});

test('a plan too long to keep on the ticket still has its tasks created, and the command says the page will not show it', async () => {
  const { deps } = demo();
  const before = await taskCount(deps);
  const big = plan({ approach: 'a'.repeat(19_000) });
  (big.tasks[0] as { changes: string }).changes = 'b'.repeat(12_000);
  const lines = await planTasksCommand(deps, 'CLAIM-2', {
    file: file(big),
    apply: true,
    reviewers: ['T1=Ana Lima'],
  });
  expect(await taskCount(deps)).toBe(before + 2);
  expect(lines.err.join('\n')).toMatch(/too long to keep.*page will not show/);
});

test('a plan whose tasks cannot be created leaves the plan already on the ticket alone', async () => {
  const { deps } = demo();
  await planTasksCommand(deps, 'CLAIM-2', { file: file(plan()), apply: true, reviewers: ['T1=Ana Lima'] });
  const spaced = plan({ approach: 'Another way.' });
  (spaced.tasks[0] as { repo: string }).repo = 'insurer/claims service';
  await expect(
    planTasksCommand(deps, 'CLAIM-2', { file: file(spaced), apply: true, reviewers: ['T1=Ana Lima'] }),
  ).rejects.toThrow(/No tasks were created/);
  expect((await readPlanPage(deps, 'CLAIM-2')).plan?.plan.approach).toBe('One endpoint and one screen.');
});
