import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { settingSchemas } from '@rangefinder-dev/compose';
import { newKey, openStore, readKey } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { type Io, run } from './main.js';

function io(env: Record<string, string | undefined>) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = { out: (l) => out.push(l), err: (l) => err.push(l), env };
  return { out, err, value, all: () => [...out, ...err].join('\n') };
}

function setup(withStore = true) {
  const dir = mkdtempSync(join(tmpdir(), 'rf-jobs-cli-'));
  const storePath = join(dir, 'store.db');
  const configPath = join(dir, 'config.json');
  const key = newKey();
  writeFileSync(
    configPath,
    JSON.stringify({
      modules: { plan: true, review: false, boardSummary: false },
      tracker: { kind: 'memory' },
      identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
      ...(withStore ? { store: { path: storePath, keyEnv: 'RF_STORE_KEY' } } : {}),
    }),
  );
  const open = () =>
    openStore({ path: storePath, key: readKey(key, 'RF_STORE_KEY'), schemas: settingSchemas() });
  return { storePath, env: { RANGEFINDER_CONFIG: configPath, RF_STORE_KEY: key }, open };
}

const at = '2026-06-01T00:00:00.000Z';
const ana = { kind: 'plan-model-pass', subject: 'CLAIM-1', who: 'ana', name: 'Ana Lima' };

test('list shows each job, where it stands and who asked, and says how many wait and run', async () => {
  const { env, open } = setup();
  const store = open();
  const waiting = store.jobs.create(ana, 9, at);
  const running = store.jobs.create({ ...ana, kind: 'plan-draft', subject: 'CLAIM-2' }, 9, at);
  store.jobs.create({ kind: 'document-check', subject: 'Upload design', who: null, name: '' }, 9, at);
  store.jobs.start(running?.id ?? '', 'p', at);
  store.close();
  const shell = io(env);
  expect(await run(['jobs', 'list'], shell.value)).toBe(0);
  const text = shell.out.join('\n');
  expect(text).toContain(waiting?.id.slice(0, 8));
  expect(text).toMatch(/queued\s+plan-model-pass\s+CLAIM-1\s+2026-06-01 00:00:00\s+Ana Lima/);
  expect(text).toMatch(/running\s+plan-draft\s+CLAIM-2/);
  expect(text).toMatch(/Upload design\s+2026-06-01 00:00:00\s+the schedule/);
  expect(text).toContain('2 waiting, 1 running.');
});

test('with --json, list prints the jobs without what they found', async () => {
  const { env, open } = setup();
  const store = open();
  const job = store.jobs.create(ana, 9, at);
  store.jobs.start(job?.id ?? '', 'p', at);
  store.jobs.finish(job?.id ?? '', { state: 'done', result: '{"kind":"plan-model-pass"}' }, at);
  store.close();
  const shell = io(env);
  expect(await run(['jobs', 'list', '--json'], shell.value)).toBe(0);
  const parsed = JSON.parse(shell.out.join('\n')) as Array<Record<string, unknown>>;
  expect(parsed).toHaveLength(1);
  expect(parsed[0]).toMatchObject({ state: 'done', subject: 'CLAIM-1' });
  expect(parsed[0]).not.toHaveProperty('result');
});

test('show prints a job by the start of its id, with what it found', async () => {
  const { env, open } = setup();
  const store = open();
  const job = store.jobs.create(ana, 9, at);
  store.jobs.start(job?.id ?? '', 'p', at);
  store.jobs.finish(
    job?.id ?? '',
    {
      state: 'done',
      result: JSON.stringify({
        kind: 'plan-model-pass',
        planHash: 'h',
        rulesFound: 2,
        findings: [{ code: 'not_simplest', message: 'A simpler way exists.', taskId: 'T1' }],
        notices: [],
      }),
    },
    at,
  );
  store.close();
  const shell = io(env);
  expect(await run(['jobs', 'show', (job?.id ?? '').slice(0, 8)], shell.value)).toBe(0);
  const text = shell.out.join('\n');
  expect(text).toContain('plan-model-pass about CLAIM-1');
  expect(text).toContain('asked by Ana Lima');
  expect(text).toContain('[model] not_simplest (T1): A simpler way exists.');
});

test('show of a document check says it is a suggestion and what was and was not posted', async () => {
  const { env, open } = setup();
  const store = open();
  const job = store.jobs.create(
    { kind: 'document-check', subject: 'Upload design', who: null, name: '' },
    9,
    at,
  );
  store.jobs.start(job?.id ?? '', 'p', at);
  store.jobs.finish(
    job?.id ?? '',
    {
      state: 'done',
      result: JSON.stringify({
        kind: 'document-check',
        name: 'Upload design',
        title: 'Upload design',
        status: 'proposals',
        edits: [{ find: 'a', replace: 'b', why: 'See limits.ts' }],
        left: 1,
        diff: '@@ line 2 @@\n- a\n+ b',
        posted: { why: 'Posting is off (agentJobs.documentCheck.postProposals), so it is shown here only.' },
      }),
    },
    at,
  );
  store.close();
  const shell = io(env);
  await run(['jobs', 'show', job?.id ?? ''], shell.value);
  const text = shell.out.join('\n');
  expect(text).toContain('asked by the schedule');
  expect(text).toContain('Nothing was changed');
  expect(text).toContain('1 suggested change could not be held against the document');
  expect(text).toContain('+ b');
  expect(text).toContain('Not posted: Posting is off');
});

test('cancel stops a job that waits at once, and marks one that runs for the server to stop', async () => {
  const { env, open } = setup();
  const store = open();
  const waiting = store.jobs.create(ana, 9, at);
  const running = store.jobs.create({ ...ana, subject: 'CLAIM-2' }, 9, at);
  store.jobs.start(running?.id ?? '', 'p', at);
  store.close();
  const first = io(env);
  expect(await run(['jobs', 'cancel', waiting?.id ?? ''], first.value)).toBe(0);
  expect(first.out.join('\n')).toBe('Cancelled. It had not started.');
  const second = io(env);
  expect(await run(['jobs', 'cancel', running?.id ?? ''], second.value)).toBe(0);
  expect(second.out.join('\n')).toMatch(/A cancel was asked for\. The server that runs the job stops it/);
  const after = open();
  expect(after.jobs.get(waiting?.id ?? '')?.state).toBe('cancelled');
  expect(after.jobs.get(running?.id ?? '')).toMatchObject({ state: 'running', cancelRequested: true });
  after.close();
  // A finished job has nothing to cancel.
  const third = io(env);
  await run(['jobs', 'cancel', waiting?.id ?? ''], third.value);
  expect(third.out.join('\n')).toBe('The job is cancelled already: nothing to cancel.');
});

test('it says plainly when there is no store, no jobs yet, or no such job, and starts nothing', async () => {
  const none = setup(false);
  const a = io(none.env);
  expect(await run(['jobs', 'list'], a.value)).toBe(0);
  expect(a.out.join('\n')).toBe('No store is set up in this config, and jobs are kept in the store.');
  const unmade = setup();
  const b = io(unmade.env);
  expect(await run(['jobs', 'list'], b.value)).toBe(0);
  expect(b.out.join('\n')).toMatch(/has no jobs yet/);
  const made = setup();
  made.open().close();
  const c = io(made.env);
  expect(await run(['jobs', 'list'], c.value)).toBe(0);
  expect(c.out.join('\n')).toBe('No jobs.');
  const d = io(made.env);
  expect(await run(['jobs', 'show', 'nothing-like-it'], d.value)).toBe(5);
  expect(d.err.join('\n')).toMatch(/No job has the id/);
});

test('it takes only list, show and cancel, and a job id where one is needed', async () => {
  const { env } = setup();
  for (const argv of [
    ['jobs'],
    ['jobs', 'start'],
    ['jobs', 'list', 'x'],
    ['jobs', 'show'],
    ['jobs', 'cancel', 'a', 'b'],
  ]) {
    const shell = io(env);
    expect(await run(argv, shell.value), argv.join(' ')).toBe(5);
  }
});

test('show of a solution design prints the draft with what the model was given and says it is kept nowhere else', async () => {
  const { env, open } = setup();
  const store = open();
  const job = store.jobs.create(
    { kind: 'solution-design-draft', subject: 'CLAIM-1', who: 'ana', name: 'Ana Lima' },
    9,
    at,
  );
  store.jobs.start(job?.id ?? '', 'p', at);
  store.jobs.finish(
    job?.id ?? '',
    {
      state: 'done',
      result: JSON.stringify({
        kind: 'solution-design-draft',
        design: '# Design\n\nUse the existing store.',
        basis: ['The slice title and examples.'],
        notices: [],
      }),
    },
    at,
  );
  store.close();
  const shell = io(env);
  expect(await run(['jobs', 'show', job?.id ?? ''], shell.value)).toBe(0);
  const text = shell.out.join('\n');
  expect(text).toContain('not kept anywhere');
  expect(text).toContain('Given: The slice title and examples.');
  expect(text).toContain('# Design');
});
