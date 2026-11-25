import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { makeExample, SliceProofResponseSchema } from '@rangefinder-dev/core';
import { readEvidence } from '@rangefinder-dev/release';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };
const JSON_TYPE = { 'content-type': 'application/json' };

function setup(options: { release?: Record<string, unknown>; writes?: boolean; module?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, ...(options.module === false ? {} : { release: true }) },
    ...(options.module === false ? {} : { release: options.release ?? { flagLevel: 'gradual' } }),
  });
  const deps: Deps = compose(config, {});
  if (options.writes === false) {
    deps.trackerWriter = null;
    deps.flags = compose({ ...config, tracker: { kind: 'none' } }, {}).flags ?? null;
  }
  const app = createApp(deps, quiet);
  const post = (path: string, body: unknown, headers: Record<string, string> = JSON_TYPE) =>
    app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
  const proof = async (key = 'CLAIM-1') =>
    SliceProofResponseSchema.parse(await (await app.request(`/api/slices/${key}/proof`)).json());
  return { deps, app, post, proof };
}

test('with the module off none of it is there, and what the app is told of the modules is as it was', async () => {
  const { app, post } = setup({ module: false });
  for (const path of [
    '/api/slices/CLAIM-1/proof',
    '/api/releases',
    '/api/releases/rel-2026-11',
    '/api/release/marks',
  ]) {
    const res = await app.request(path);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'not_found' });
  }
  for (const path of ['evidence', 'system', 'flag']) {
    expect((await post(`/api/slices/CLAIM-1/proof/${path}`, {})).status).toBe(404);
  }
  expect((await post('/api/releases/rel-2026-11/decision', {})).status).toBe(404);
  const me = (await (await app.request('/api/me')).json()) as { modules: Record<string, unknown> };
  expect(me.modules).toEqual({ plan: false, review: true, boardSummary: true });
});

test('the proof of a slice: examples against environments, the ladder with its history, and what is dark', async () => {
  const { proof } = setup();
  const page = await proof();
  expect(page.canWrite).toBe(true);
  expect(page.environments).toEqual(['test', 'pre-production', 'production']);
  expect(page.proveIn).toBe('production');
  expect(page.grid.map((row) => row.cells.map((cell) => cell.state))).toEqual([
    ['passed', 'passed', 'passed'],
    ['passed', 'passed', 'passed'],
  ]);
  expect(page.grid[0]?.cells[2]?.shown).toMatchObject({ kind: 'person', by: 'Priya Nair' });
  expect(page.proved.state).toBe('proved');
  expect(page.flag).toMatchObject({
    level: 'gradual',
    rungs: ['off', 'testers', 'group', 'everyone'],
    source: 'recorded',
    recordable: true,
    mismatch: null,
  });
  expect(page.flag.steps.map((step) => step.rung)).toEqual(['off', 'testers', 'group']);
  expect(page.dark).toEqual({
    label: 'dark',
    slice: false,
    tasks: ['CLAIM-11', 'CLAIM-12', 'CLAIM-13', 'CLAIM-14'],
    known: true,
  });
  expect(page.lastRun?.tests).toBe(418);
});

test('a slice with nothing recorded says nothing is, and a slice that is not there is not found', async () => {
  const { proof, app } = setup();
  const page = await proof('CLAIM-2');
  expect(page.grid.every((row) => row.cells.every((cell) => cell.state === 'none'))).toBe(true);
  expect(page.proved.state).toBe('not-proved');
  expect(page.flag.steps).toEqual([]);
  expect(page.lastRun).toBeNull();
  const none = await app.request('/api/slices/NOPE-1/proof');
  expect(none.status).toBe(404);
  expect(await none.json()).toMatchObject({ error: 'slice_not_found' });
});

test("a person records their own proof: named from their sign-in, marked as a person's, and logged", async () => {
  const { post, deps, proof } = setup();
  const res = await post('/api/slices/CLAIM-2/proof/evidence', {
    exampleId: 'CLAIM-2-E1',
    environment: 'pre-production',
    result: 'passed',
    flag: 'on',
    note: 'Tried <b>three</b> claims.',
  });
  expect(res.status).toBe(200);
  const page = SliceProofResponseSchema.parse(await res.json());
  const cell = page.grid[0]?.cells.find((one) => one.environment === 'pre-production');
  expect(cell?.state).toBe('passed');
  expect(cell?.shown).toMatchObject({
    kind: 'person',
    by: 'Demo User',
    flag: 'on',
    note: 'Tried <b>three</b> claims.',
  });
  expect(cell?.shown).not.toHaveProperty('commit');
  expect((await proof('CLAIM-2')).grid[0]?.cells[1]?.state).toBe('passed');
  const log = await readGateLog(deps, 'CLAIM-2');
  expect(log[0]).toMatchObject({
    by: 'Demo User',
    what: 'Proof by hand: CLAIM-2-E1 passed in pre-production with the flag on',
  });
});

test("evidence cannot be forged from the browser: not as a run's, and not in another person's name", async () => {
  const { post, deps } = setup();
  const good = { exampleId: 'CLAIM-2-E1', environment: 'test', result: 'passed', flag: 'on', note: '' };
  for (const extra of [
    { kind: 'automated' },
    { by: 'Someone Else' },
    { commit: 'abcdef1' },
    { runUrl: 'https://ci.example/run/1' },
    { at: '2020-01-01T00:00:00.000Z' },
    { exampleHash: '000000000000' },
    { tests: 9 },
  ]) {
    const res = await post('/api/slices/CLAIM-2/proof/evidence', { ...good, ...extra });
    expect(res.status, JSON.stringify(extra)).toBe(400);
  }
  expect(await readEvidence(deps.tracker, 'CLAIM-2')).toBeNull();
  // A person may not say the flag state was unknown, nor that a test was "not run": those are a run's words.
  expect((await post('/api/slices/CLAIM-2/proof/evidence', { ...good, flag: 'n/a' })).status).toBe(400);
  expect((await post('/api/slices/CLAIM-2/proof/evidence', { ...good, result: 'not-run' })).status).toBe(400);
  // And there is no route at all that takes a run's evidence.
  for (const path of ['run', 'report', 'automated']) {
    expect((await post(`/api/slices/CLAIM-2/proof/${path}`, good)).status).toBe(404);
  }
  await post('/api/slices/CLAIM-2/proof/evidence', good);
  const kept = await readEvidence(deps.tracker, 'CLAIM-2');
  expect(kept?.entries).toHaveLength(1);
  expect(kept?.entries[0]).toMatchObject({ kind: 'person', by: 'Demo User' });
});

test('what cannot be recorded is refused with a reason, and nothing is written', async () => {
  const { post, deps } = setup();
  const good = { exampleId: 'CLAIM-2-E1', environment: 'test', result: 'passed', flag: 'on', note: '' };
  const cases: Array<[unknown, number, string, Record<string, string>?]> = [
    [{ ...good, exampleId: 'CLAIM-2-E99' }, 400, 'no_such_example'],
    [{ ...good, environment: 'staging' }, 400, 'no_such_environment'],
    [{ ...good, note: 'x'.repeat(501) }, 400, 'bad_request'],
    [good, 415, 'json_needed', { 'content-type': 'text/plain' }],
  ];
  for (const [body, status, error, headers] of cases) {
    const res = await post('/api/slices/CLAIM-2/proof/evidence', body, headers);
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ error });
  }
  expect((await post('/api/slices/NOPE-1/proof/evidence', good)).status).toBe(404);
  expect(await readEvidence(deps.tracker, 'CLAIM-2')).toBeNull();

  const off = setup({ writes: false });
  const refused = await off.post('/api/slices/CLAIM-2/proof/evidence', good);
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ error: 'writes_off' });
  const page = await off.proof('CLAIM-2');
  expect(page.canWrite).toBe(false);
  expect(page.flag.recordable).toBe(false);
});

test('a changed example voids its evidence: the cell is void and the slice is no longer proved', async () => {
  const { deps, proof } = setup();
  expect((await proof()).proved.state).toBe('proved');
  const getSlice = deps.tracker.getSlice.bind(deps.tracker);
  deps.tracker.getSlice = async (key) => {
    const slice = await getSlice(key);
    const first = slice?.examples[0];
    if (!slice || !first) return slice;
    return {
      ...slice,
      examples: [
        makeExample(first.id, first.given, first.when, 'the claim is recorded and the holder is told'),
        ...slice.examples.slice(1),
      ],
    };
  };
  const page = await proof();
  expect(page.grid[0]?.cells.map((cell) => cell.state)).toEqual(['void', 'void', 'void']);
  expect(page.grid[1]?.cells.map((cell) => cell.state)).toEqual(['passed', 'passed', 'passed']);
  expect(page.proved.state).toBe('not-proved');
  expect(page.proved.reasons.join(' ')).toMatch(/changed after it was proved/);
});

test('all-or-nothing: a person records that the system passed with the flag off, and that completes the proof', async () => {
  const { post, proof } = setup({ release: { flagLevel: 'all-or-nothing' } });
  const before = await proof('CLAIM-2');
  expect(before.proveIn).toBe('pre-production');
  for (const exampleId of before.grid.map((row) => row.exampleId)) {
    await post('/api/slices/CLAIM-2/proof/evidence', {
      exampleId,
      environment: 'pre-production',
      result: 'passed',
      flag: 'on',
      note: '',
    });
  }
  expect((await proof('CLAIM-2')).proved).toMatchObject({ state: 'not-proved', flagOff: 'none' });
  const res = await post('/api/slices/CLAIM-2/proof/system', {
    environment: 'pre-production',
    result: 'passed',
    note: 'Regression pack, flag off.',
  });
  expect(res.status).toBe(200);
  const page = SliceProofResponseSchema.parse(await res.json());
  expect(page.proved).toMatchObject({ state: 'proved', flagOff: 'passed' });
  expect(page.system).toEqual([
    expect.objectContaining({ kind: 'person', by: 'Demo User', flag: 'off', result: 'passed' }),
  ]);
  expect(
    (
      await post('/api/slices/CLAIM-2/proof/system', {
        environment: 'pre-production',
        result: 'passed',
        note: '',
        flag: 'on',
      })
    ).status,
  ).toBe(400);
});

test('a step up the ladder that draws advice is pointed out first, and recorded all the same once the person gives a reason', async () => {
  const { post, deps, proof } = setup();
  const step = {
    rung: 'everyone',
    audience: null,
    note: 'Switching on.',
    rehearsed: false,
    rehearsalNote: '',
    reason: null,
  };
  // CLAIM-2 has no evidence and no rehearsal: both are said, and nothing is recorded yet.
  const first = await post('/api/slices/CLAIM-2/proof/flag', step);
  expect(first.status).toBe(409);
  const said = (await first.json()) as { error: string; advice: string[] };
  expect(said.error).toBe('flag_advice');
  expect(said.advice.join(' ')).toMatch(/skips/);
  expect(said.advice.join(' ')).toMatch(/not been rehearsed/);
  expect(said.advice.join(' ')).toMatch(/not proved in production/);
  expect((await proof('CLAIM-2')).flag.steps).toEqual([]);

  const second = await post('/api/slices/CLAIM-2/proof/flag', {
    ...step,
    reason: 'The regulator set the date.',
  });
  expect(second.status).toBe(200);
  const page = SliceProofResponseSchema.parse(await second.json());
  expect(page.flag.steps).toEqual([
    expect.objectContaining({
      rung: 'everyone',
      by: 'Demo User',
      rehearsed: false,
      reason: 'The regulator set the date.',
      advice: said.advice,
    }),
  ]);
  // Status against flag: on for everyone, and the ticket is not Released. Pointed out; nothing is moved.
  expect(page.flag.mismatch).toMatch(/on for everyone/);
  expect((await deps.tracker.getSlice('CLAIM-2'))?.stage).toBe('ready');
  expect((await readGateLog(deps, 'CLAIM-2'))[0]?.what).toMatch(
    /^Flag recorded as on for everyone, with 3 things pointed out first: The regulator set the date\.$/,
  );
});

test('a step that draws no advice is simply recorded; a step the ladder does not have is refused', async () => {
  const { post, proof } = setup();
  const ok = await post('/api/slices/CLAIM-2/proof/flag', {
    rung: 'testers',
    audience: null,
    note: '',
    rehearsed: null,
    rehearsalNote: '',
    reason: null,
  });
  expect(ok.status).toBe(200);
  expect((await proof('CLAIM-2')).flag.steps[0]).toMatchObject({
    rung: 'testers',
    advice: [],
    reason: null,
    rehearsed: null,
  });
  // A group is named; and whoever records a step customers see says whether turning it off was rehearsed.
  expect(
    (
      await post('/api/slices/CLAIM-2/proof/flag', {
        rung: 'group',
        audience: null,
        note: '',
        rehearsed: true,
        rehearsalNote: '',
        reason: null,
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await post('/api/slices/CLAIM-2/proof/flag', {
        rung: 'everyone',
        audience: null,
        note: '',
        rehearsed: null,
        rehearsalNote: '',
        reason: null,
      })
    ).status,
  ).toBe(400);
  expect(
    (
      await post('/api/slices/CLAIM-2/proof/flag', {
        rung: 'testers',
        audience: null,
        note: '',
        rehearsed: null,
        rehearsalNote: '',
        reason: null,
        by: 'Mallory',
      })
    ).status,
  ).toBe(400);

  const allOrNothing = setup({ release: { flagLevel: 'all-or-nothing' } });
  const refused = await allOrNothing.post('/api/slices/CLAIM-2/proof/flag', {
    rung: 'testers',
    audience: null,
    note: '',
    rehearsed: null,
    rehearsalNote: '',
    reason: null,
  });
  expect(refused.status).toBe(400);
  expect(await refused.json()).toMatchObject({ error: 'no_such_rung' });
});

test('nothing here moves a ticket, creates one, or reaches a model: the code holds no way to', () => {
  for (const file of ['proof.ts', 'release-pack.ts', 'release-routes.ts']) {
    const source = readFileSync(fileURLToPath(new URL(`./${file}`, import.meta.url)), 'utf8');
    expect(source, file).not.toMatch(/trackerMoves|createTasks|\.agent\b|configuredAccount|notifier/);
  }
});
