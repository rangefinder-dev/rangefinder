import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { makeExample, SliceProofResponseSchema } from '@rangefinder-dev/core';
import { addEvidence, proofMarker, readEvidence } from '@rangefinder-dev/release';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };
/** The day the sample is dated from and the app reads on: a fixed Monday, never the real clock. */
const FIXED_NOW = Date.parse('2026-11-23T09:00:00.000Z');
const fixedClock = { now: () => new Date(FIXED_NOW) };
const JSON_TYPE = { 'content-type': 'application/json' };

function setup(options: { release?: Record<string, unknown>; writes?: boolean; module?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, ...(options.module === false ? {} : { release: true }) },
    ...(options.module === false ? {} : { release: options.release ?? { flagLevel: 'gradual' } }),
  });
  const deps: Deps = compose(config, {}, { clock: fixedClock });
  if (options.writes === false) {
    deps.trackerWriter = null;
    deps.flags = compose({ ...config, tracker: { kind: 'none' } }, {}).flags ?? null;
  }
  const app = createApp(deps, { ...quiet, releasePack: { keptMs: 0 } });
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
  for (const path of ['evidence', 'system', 'flag', 'confirm']) {
    expect((await post(`/api/slices/CLAIM-1/proof/${path}`, {})).status).toBe(404);
  }
  expect((await post('/api/releases/rel-2026-11/decision', {})).status).toBe(404);
  const me = (await (await app.request('/api/me')).json()) as { modules: Record<string, unknown> };
  expect(me.modules).toEqual({ plan: false, review: true, boardSummary: true });
});

const ENVS = ['test', 'pre-production', 'production'];
const NOW = () => new Date(FIXED_NOW);
const kept = async (deps: Deps, key: string) => (await readEvidence(deps.tracker, key, ENVS, NOW())).evidence;
const states = (page: Awaited<ReturnType<ReturnType<typeof setup>['proof']>>) =>
  page.grid.map((row) => row.cells.map((cell) => cell.state));
const good = { exampleId: 'CLAIM-2-E1', environment: 'test', result: 'passed', flag: 'on', note: '' };
const autoRun = (deps: Deps, key: string, over: Record<string, unknown>) => {
  const writer = deps.trackerWriter;
  if (!writer) throw new Error('no writer');
  return deps.tracker.getSlice(key).then((slice) =>
    addEvidence(
      { tracker: deps.tracker, writer },
      key,
      String(over.environment ?? 'production'),
      {
        entries: [
          {
            exampleId: slice?.examples[0]?.id ?? '',
            exampleHash: slice?.examples[0]?.hash ?? '',
            result: 'passed',
            kind: 'automated',
            environment: 'production',
            flag: 'on',
            // A minute before the app's clock: a person's answer is later than the run it answers.
            at: new Date(FIXED_NOW - 60_000).toISOString(),
            commit: 'abcdef1',
            ...over,
          } as never,
        ],
      },
      { id: 'ci', name: 'an automated run', email: 'ci@localhost.invalid' },
    ),
  );
};

test('the proof of a slice: examples against environments, the ladder with its history, and what is dark', async () => {
  const { proof } = setup();
  const page = await proof();
  expect(page.canWrite).toBe(true);
  expect(page.environments).toEqual(ENVS);
  expect(page.proveIn).toBe('production');
  expect(states(page)).toEqual([
    ['passed', 'passed', 'passed'],
    ['passed', 'passed', 'passed'],
  ]);
  expect(page.grid[0]?.cells[2]?.results[0]).toMatchObject({ kind: 'person', by: 'Priya Nair' });
  // Each row carries the wording's hash, for a test's tag to carry.
  expect(page.grid[0]?.hash).toMatch(/^[0-9a-f]{12}$/);
  expect(page.proved.state).toBe('proved');
  expect(page.flag).toMatchObject({
    level: 'gradual',
    rungs: ['off', 'testers', 'group', 'everyone'],
    source: 'recorded',
    recordable: true,
    mismatch: null,
    dropped: 0,
  });
  expect(page.flag.steps.map((step) => step.rung)).toEqual(['off', 'testers', 'group']);
  expect(page.dark).toEqual({
    label: 'dark',
    slice: false,
    tasks: ['CLAIM-11', 'CLAIM-12', 'CLAIM-13', 'CLAIM-14'],
    known: true,
  });
  expect(page.runs[0]?.tests).toBe(418);
  expect(page.system[0]).toMatchObject({ flag: 'off', result: 'passed', tests: 416, skipped: 3 });
  expect(page.grouped).toBe(false);
});

test('a failure that followed a pass, and a run and a person who disagree, are shown as that and prove nothing', async () => {
  const { proof } = setup();
  const page = await proof('QUOTE-5');
  expect(states(page)).toEqual([['passed', 'failed-since-passed', 'disagree']]);
  // Every result the cell holds is there to be drawn: neither hides the other.
  expect(page.grid[0]?.cells[2]?.results.map((r) => [r.kind, r.result])).toEqual([
    ['person', 'passed'],
    ['automated', 'failed'],
  ]);
  expect(page.proved.state).toBe('not-proved');
  expect(page.proved.reasons.join(' ')).toMatch(/disagree/);
});

test('a slice with nothing recorded says nothing is, and a slice that is not there is not found', async () => {
  const { proof, app } = setup();
  const page = await proof('CLAIM-2');
  expect(
    page.grid.every((row) => row.cells.every((cell) => cell.state === 'none' && cell.results.length === 0)),
  ).toBe(true);
  expect(page.proved.state).toBe('not-proved');
  expect(page.flag.steps).toEqual([]);
  expect(page.runs).toEqual([]);
  const none = await app.request('/api/slices/NOPE-1/proof');
  expect(none.status).toBe(404);
  expect(await none.json()).toMatchObject({ error: 'slice_not_found' });
});

test("a person records their own proof: named from their sign-in, marked as a person's, and logged", async () => {
  const { post, deps, proof } = setup();
  const res = await post('/api/slices/CLAIM-2/proof/evidence', {
    ...good,
    environment: 'pre-production',
    note: 'Tried <b>three</b> claims.',
  });
  expect(res.status).toBe(200);
  const page = SliceProofResponseSchema.parse(await res.json());
  const cell = page.grid[0]?.cells.find((one) => one.environment === 'pre-production');
  expect(cell?.state).toBe('passed');
  expect(cell?.results[0]).toMatchObject({
    kind: 'person',
    by: 'Demo User',
    flag: 'on',
    note: 'Tried <b>three</b> claims.',
  });
  expect(cell?.results[0]).not.toHaveProperty('commit');
  expect((await proof('CLAIM-2')).grid[0]?.cells[1]?.state).toBe('passed');
  expect((await readGateLog(deps, 'CLAIM-2'))[0]).toMatchObject({
    by: 'Demo User',
    what: 'Proof by hand: CLAIM-2-E1 passed in pre-production with the flag on',
  });
});

test("a person's note is kept as text, with the marks that turn text round taken out", async () => {
  const { post, deps } = setup();
  const res = await post('/api/slices/CLAIM-2/proof/evidence', {
    ...good,
    note: 'Passed \u202egnissim\u202c for\u200b real \u2066x\u2069',
  });
  expect(res.status).toBe(200);
  expect((await kept(deps, 'CLAIM-2'))?.entries[0]?.note).toBe('Passed gnissim for real x');
  expect((await post('/api/slices/CLAIM-2/proof/evidence', { ...good, note: 'n'.repeat(301) })).status).toBe(
    400,
  );
});

test("evidence cannot be forged from the browser: not as a run's, and not in another person's name", async () => {
  const { post, deps } = setup();
  for (const extra of [
    { kind: 'automated' },
    { by: 'Someone Else' },
    { commit: 'abcdef1' },
    { runUrl: 'https://ci.example/run/1' },
    { at: '2020-01-01T00:00:00.000Z' },
    { exampleHash: '000000000000' },
    { tests: 9 },
    { tagged: true },
    { confirmedBy: 'Someone' },
    { passedAt: '2020-01-01T00:00:00.000Z' },
  ]) {
    const res = await post('/api/slices/CLAIM-2/proof/evidence', { ...good, ...extra });
    expect(res.status, JSON.stringify(extra)).toBe(400);
  }
  expect(await kept(deps, 'CLAIM-2')).toBeNull();
  expect((await post('/api/slices/CLAIM-2/proof/evidence', { ...good, flag: 'n/a' })).status).toBe(400);
  expect((await post('/api/slices/CLAIM-2/proof/evidence', { ...good, result: 'not-run' })).status).toBe(400);
  for (const path of ['run', 'report', 'automated']) {
    expect((await post(`/api/slices/CLAIM-2/proof/${path}`, good)).status).toBe(404);
  }
  await post('/api/slices/CLAIM-2/proof/evidence', good);
  const held = await kept(deps, 'CLAIM-2');
  expect(held?.entries).toHaveLength(1);
  expect(held?.entries[0]).toMatchObject({ kind: 'person', by: 'Demo User' });
});

test("a person's result never takes the place of a run's: both are kept, and when they disagree it is not proved", async () => {
  const { post, deps, proof } = setup();
  await autoRun(deps, 'CLAIM-2', { result: 'failed' });
  const res = await post('/api/slices/CLAIM-2/proof/evidence', { ...good, environment: 'production' });
  const page = SliceProofResponseSchema.parse(await res.json());
  const cell = page.grid[0]?.cells[2];
  expect(cell?.state).toBe('disagree');
  expect(cell?.results.map((r) => r.kind).sort()).toEqual(['automated', 'person']);
  expect((await readGateLog(deps, 'CLAIM-2'))[0]?.what).toMatch(/a run and a person now disagree/);
  // The run passes again, by itself: proved.
  await autoRun(deps, 'CLAIM-2', { at: new Date(FIXED_NOW + 1000).toISOString() });
  expect((await proof('CLAIM-2')).grid[0]?.cells[2]?.state).toBe('passed');
});

test('an override is a person saying so, with a reason, of a run that is failing; and it is shown as one', async () => {
  const { post, deps } = setup();
  const override = {
    ...good,
    environment: 'production',
    override: true,
    note: 'The fixture is stale; checked on a real phone.',
  };
  // Nothing is failing: there is nothing to override.
  const none = await post('/api/slices/CLAIM-2/proof/evidence', override);
  expect(none.status).toBe(409);
  expect(await none.json()).toMatchObject({ error: 'nothing_to_override' });
  await autoRun(deps, 'CLAIM-2', { result: 'failed' });
  // An override gives its reason, and is of a pass.
  expect((await post('/api/slices/CLAIM-2/proof/evidence', { ...override, note: ' ' })).status).toBe(400);
  expect((await post('/api/slices/CLAIM-2/proof/evidence', { ...override, result: 'failed' })).status).toBe(
    400,
  );
  const res = await post('/api/slices/CLAIM-2/proof/evidence', override);
  expect(res.status).toBe(200);
  const page = SliceProofResponseSchema.parse(await res.json());
  expect(page.grid[0]?.cells[2]?.state).toBe('overridden');
  expect(page.grid[0]?.cells[2]?.results.find((r) => r.kind === 'person')).toMatchObject({
    override: true,
    note: override.note,
  });
  expect(page.proved.counts.overridden).toBe(1);
  expect((await readGateLog(deps, 'CLAIM-2'))[0]?.what).toMatch(
    /^Override by hand: CLAIM-2-E1 passed in production .* although the run is failing, because: The fixture is stale/,
  );
  // The run fails again after the override: the override no longer stands.
  await autoRun(deps, 'CLAIM-2', { result: 'failed', at: new Date(FIXED_NOW + 1000).toISOString() });
  expect((await kept(deps, 'CLAIM-2'))?.entries).toHaveLength(2);
  const again = SliceProofResponseSchema.parse(
    await (
      await post('/api/slices/CLAIM-2/proof/system', { environment: 'test', result: 'passed', note: '' })
    ).json(),
  );
  expect(again.grid[0]?.cells[2]?.state).toBe('disagree');
});

test('a run made after the example was reworded proves nothing until a person confirms its test, by name', async () => {
  const { post, deps, proof } = setup();
  await autoRun(deps, 'CLAIM-2', { unconfirmed: true });
  const before = await proof('CLAIM-2');
  expect(before.grid[0]?.cells[2]?.state).toBe('unconfirmed');
  expect(before.proved.state).toBe('not-proved');
  const res = await post('/api/slices/CLAIM-2/proof/confirm', {
    exampleId: 'CLAIM-2-E1',
    environment: 'production',
  });
  expect(res.status).toBe(200);
  const page = SliceProofResponseSchema.parse(await res.json());
  expect(page.grid[0]?.cells[2]?.state).toBe('passed');
  expect(page.grid[0]?.cells[2]?.results[0]).toMatchObject({ confirmedBy: 'Demo User' });
  expect((await readGateLog(deps, 'CLAIM-2'))[0]?.what).toMatch(
    /^Confirmed that the test for CLAIM-2-E1 still fits its wording \([0-9a-f]{6}\), in production$/,
  );
  // Nothing waiting: nothing to confirm; and who confirmed is never the request's to say.
  const none = await post('/api/slices/CLAIM-2/proof/confirm', {
    exampleId: 'CLAIM-2-E1',
    environment: 'production',
  });
  expect(none.status).toBe(409);
  expect(await none.json()).toMatchObject({ error: 'nothing_to_confirm' });
  expect(
    (
      await post('/api/slices/CLAIM-2/proof/confirm', {
        exampleId: 'CLAIM-2-E1',
        environment: 'production',
        by: 'Mallory',
      })
    ).status,
  ).toBe(400);
});

test('what cannot be recorded is refused with a reason, and nothing is written', async () => {
  const { post, deps } = setup();
  const cases: Array<[unknown, number, string, Record<string, string>?]> = [
    [{ ...good, exampleId: 'CLAIM-2-E99' }, 400, 'no_such_example'],
    [{ ...good, environment: 'staging' }, 400, 'no_such_environment'],
    [good, 415, 'json_needed', { 'content-type': 'text/plain' }],
  ];
  for (const [body, status, error, headers] of cases) {
    const res = await post('/api/slices/CLAIM-2/proof/evidence', body, headers);
    expect(res.status).toBe(status);
    expect(await res.json()).toMatchObject({ error });
  }
  expect((await post('/api/slices/NOPE-1/proof/evidence', good)).status).toBe(404);
  expect(await kept(deps, 'CLAIM-2')).toBeNull();

  const off = setup({ writes: false });
  const refused = await off.post('/api/slices/CLAIM-2/proof/evidence', good);
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ error: 'writes_off' });
  const page = await off.proof('CLAIM-2');
  expect(page.canWrite).toBe(false);
  expect(page.flag.recordable).toBe(false);
});

test('a write made by a page of another site is refused, on every route that records', async () => {
  const { post, deps } = setup();
  const cross = { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' };
  const elsewhere = { 'content-type': 'application/json', origin: 'https://evil.example' };
  for (const headers of [cross, elsewhere]) {
    for (const [path, body] of [
      ['/api/slices/CLAIM-2/proof/evidence', good],
      ['/api/slices/CLAIM-2/proof/system', { environment: 'test', result: 'passed', note: '' }],
      ['/api/slices/CLAIM-2/proof/confirm', { exampleId: 'CLAIM-2-E1', environment: 'test' }],
      [
        '/api/slices/CLAIM-2/proof/flag',
        { rung: 'off', audience: null, note: '', rehearsed: null, rehearsalNote: '', reason: null },
      ],
      [
        '/api/releases/rel-2026-11/decision',
        { decision: 'release', reason: 'Go.', packHash: 'a'.repeat(64) },
      ],
    ] as const) {
      const res = await post(path, body, headers);
      expect(res.status, path).toBe(403);
      expect(await res.json()).toEqual({ error: 'cross_site' });
    }
  }
  expect(await kept(deps, 'CLAIM-2')).toBeNull();
  // The page's own requests say they are from the same site, and go through.
  expect(
    (
      await post('/api/slices/CLAIM-2/proof/evidence', good, {
        'content-type': 'application/json',
        'sec-fetch-site': 'same-origin',
      })
    ).status,
  ).toBe(200);
});

test('a note that cannot be read is said to be there, is never taken for empty, and is never written over', async () => {
  const { post, deps, proof } = setup();
  const writer = deps.trackerWriter;
  if (!writer) throw new Error('no writer');
  const actor = { id: 'x', name: 'X', email: 'x@example.test' };
  const newer =
    'Proof.\nKept by Rangefinder.\n{"version":3,"sliceKey":"CLAIM-2","shape":"of a later version"}';
  await writer.upsertNote('CLAIM-2', { marker: proofMarker('production'), text: newer, actor });
  await writer.upsertNote('CLAIM-2', { marker: 'flag', text: 'typed over', actor });
  const page = await proof('CLAIM-2');
  expect(page.notes.join(' ')).toMatch(
    /proof note for production on the ticket that Rangefinder could not read/,
  );
  expect(page.notes.join(' ')).toMatch(/record of the flag on the ticket that Rangefinder could not read/);
  expect(page.flag.recordable).toBe(false);
  const refused = await post('/api/slices/CLAIM-2/proof/evidence', { ...good, environment: 'production' });
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({
    error: 'note_unreadable',
    reason: expect.stringMatching(/could not read.*Nothing was written/),
  });
  const step = await post('/api/slices/CLAIM-2/proof/flag', {
    rung: 'off',
    audience: null,
    note: '',
    rehearsed: null,
    rehearsalNote: '',
    reason: null,
  });
  expect(step.status).toBe(409);
  expect(await step.json()).toMatchObject({ error: 'note_unreadable' });
  expect((await deps.tracker.getNote('CLAIM-2', proofMarker('production')))?.text).toBe(newer);
  expect((await deps.tracker.getNote('CLAIM-2', 'flag'))?.text).toBe('typed over');
  // Another environment's note is its own, and still takes evidence.
  expect((await post('/api/slices/CLAIM-2/proof/evidence', good)).status).toBe(200);
});

test('a result dated in the future is left out, and the page says so', async () => {
  const { deps, proof } = setup();
  await autoRun(deps, 'CLAIM-2', { at: '2099-01-01T00:00:00.000Z' });
  const page = await proof('CLAIM-2');
  expect(page.grid[0]?.cells[2]?.state).toBe('none');
  expect(page.notes.join(' ')).toMatch(/1 result is dated in the future and was left out/);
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
  expect(states(page)).toEqual([
    ['void', 'void', 'void'],
    ['passed', 'passed', 'passed'],
  ]);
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
  // An override of the flag-off run needs a failing run to be of.
  const none = await post('/api/slices/CLAIM-2/proof/system', {
    environment: 'pre-production',
    result: 'passed',
    note: 'Known flake.',
    override: true,
  });
  expect(none.status).toBe(409);
  expect(await none.json()).toMatchObject({ error: 'nothing_to_override' });
});

test('with no flag at all there is no ladder, and a step is refused', async () => {
  const { post, proof } = setup({ release: { flagLevel: 'none' } });
  const page = await proof('CLAIM-2');
  expect(page.flag).toMatchObject({ level: 'none', rungs: [], recordable: false });
  const refused = await post('/api/slices/CLAIM-2/proof/flag', {
    rung: 'everyone',
    audience: null,
    note: '',
    rehearsed: true,
    rehearsalNote: '',
    reason: null,
  });
  expect(refused.status).toBe(400);
  expect(await refused.json()).toMatchObject({ error: 'no_such_rung' });
});

test('a step up the ladder that draws advice is pointed out first, and recorded all the same once the person gives a reason', async () => {
  // Held against the slice's own flag, as it always was where a fix version still means a release.
  const { post, deps, proof } = setup({ release: { flagLevel: 'gradual', deploymentMeaning: 'release' } });
  const step = {
    rung: 'everyone',
    audience: null,
    note: 'Switching on.',
    rehearsed: false,
    rehearsalNote: '',
    reason: null,
  };
  // An expectation is written down, so the gate "on for users without an expectation" asks
  // nothing here: what is left is the ladder's own advice, asked as it always was.
  expect(
    (
      await post('/api/slices/CLAIM-2/learn/expectation', {
        lines: [{ expect: 'Claims are sent from the new form.' }],
        reviewOn: '2030-01-10',
      })
    ).status,
  ).toBe(200);
  const first = await post('/api/slices/CLAIM-2/proof/flag', step);
  expect(first.status).toBe(409);
  const said = (await first.json()) as { error: string; advice: string[] };
  expect(said.error).toBe('flag_advice');
  // Nothing is recorded for this flag: the advice says so, and does not call it off.
  expect(said.advice.join(' ')).toMatch(/skips.*no flag step is recorded/);
  expect(said.advice.join(' ')).toMatch(/not been rehearsed/);
  expect(said.advice.join(' ')).toMatch(/evidence for the slice is not complete in production/);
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
  expect(page.flag.mismatch).toMatch(/on for everyone/);
  expect((await deps.tracker.getSlice('CLAIM-2'))?.stage).toBe('planning');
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

test('a ticket is read once for every note the section needs', async () => {
  const { deps, proof } = setup();
  let single = 0;
  let batches = 0;
  const getNote = deps.tracker.getNote.bind(deps.tracker);
  const getNotes = deps.tracker.getNotes?.bind(deps.tracker);
  deps.tracker.getNote = async (key, marker) => {
    single += 1;
    return getNote(key, marker);
  };
  deps.tracker.getNotes = async (key, markers) => {
    batches += 1;
    // What the batch itself asks the memory tracker for is not a second reading of a ticket.
    const before = single;
    const found = await (getNotes as NonNullable<typeof getNotes>)(key, markers);
    single = before;
    return found;
  };
  await proof('CLAIM-1');
  expect(batches).toBe(1);
  expect(single).toBe(0);
});

test('nothing here moves a ticket, creates one, or reaches a model: the code holds no way to', () => {
  for (const file of ['proof.ts', 'release-pack.ts', 'release-routes.ts']) {
    const source = readFileSync(fileURLToPath(new URL(`./${file}`, import.meta.url)), 'utf8');
    expect(source, file).not.toMatch(/trackerMoves|createTasks|\.agent\b|configuredAccount|notifier/);
  }
});

// A2: stand-in or real, by the environment map.
const mapOf = (...talksTo: Array<[string, 'stand-in' | 'real']>) => ({
  environmentMap: {
    owner: 'The technical lead',
    environments: talksTo.map(([name, to]) => ({ name, talksTo: to })),
  },
});
function setupWithMap(systems: unknown) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true },
    release: { flagLevel: 'gradual' },
    ...(systems ? { systems } : {}),
  });
  const app = createApp(compose(config, {}, { clock: fixedClock }), { ...quiet, releasePack: { keptMs: 0 } });
  const proof = async (key = 'CLAIM-1') =>
    SliceProofResponseSchema.parse(await (await app.request(`/api/slices/${key}/proof`)).json());
  const release = async () =>
    (await (await app.request('/api/releases/rel-2026-11')).json()) as {
      hash: string;
      items: Array<Record<string, unknown>>;
    };
  return { proof, release };
}

test('with an environment map, the proof says for each environment whether it is a stand-in, the real system or not known, and which examples are proved only against a stand-in', async () => {
  const some = await setupWithMap(mapOf(['test', 'stand-in'], ['pre-production', 'real'])).proof();
  expect(some.stoodAgainst).toEqual({ test: 'stand-in', 'pre-production': 'real', production: 'not-known' });
  // Every example of CLAIM-1 has a pass where the real system is: none is stand-in only.
  expect(some.standInOnly).toEqual([]);
  const all = await setupWithMap(
    mapOf(['test', 'stand-in'], ['pre-production', 'stand-in'], ['production', 'stand-in']),
  ).proof();
  expect(all.standInOnly).toEqual(all.grid.map((row) => row.exampleId));
  // With no map nothing is said of it, and the answer is what it was.
  const none = await setupWithMap(null).proof();
  expect('stoodAgainst' in none).toBe(false);
  expect('standInOnly' in none).toBe(false);
});

test('a release’s page says the same of each slice, as advice: the pack, its hash and where each slice is placed are what they were', async () => {
  const plain = await setupWithMap(null).release();
  const mapped = await setupWithMap(
    mapOf(['test', 'stand-in'], ['pre-production', 'stand-in'], ['production', 'stand-in']),
  ).release();
  expect(mapped.hash).toBe(plain.hash);
  const claim = mapped.items.find((item) => item.key === 'CLAIM-1');
  expect(claim?.provedAgainst).toBe('stand-in');
  expect(claim?.standInOnly).toEqual(['CLAIM-1-E1', 'CLAIM-1-E2']);
  expect(claim?.group).toBe(plain.items.find((item) => item.key === 'CLAIM-1')?.group);
  expect(plain.items.every((item) => !('provedAgainst' in item) && !('standInOnly' in item))).toBe(true);
  // A task proves nothing of its own: nothing is said of it.
  const real = await setupWithMap(mapOf(['production', 'real'])).release();
  expect(real.items.find((item) => item.key === 'CLAIM-1')).toMatchObject({
    provedAgainst: 'real',
    standInOnly: [],
  });
  expect(real.items.filter((item) => item.kind === 'task').every((item) => !('provedAgainst' in item))).toBe(
    true,
  );
});

// B2: the release documents say when they were drawn and what from, beside them and outside the hash.
test('a release’s pack says when its documents were drawn and what from; that is no part of the documents or the hash, so a decision still stands on the same pack a moment later', async () => {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true },
    release: { flagLevel: 'gradual' },
  });
  let now = Date.parse('2026-11-23T09:00:00.000Z');
  const deps = compose(config, {}, { clock: fixedClock });
  deps.clock = { now: () => new Date(now) };
  const app = createApp(deps, { ...quiet, releasePack: { keptMs: 0 } });
  const read = async () =>
    (await (await app.request('/api/releases/rel-2026-11')).json()) as {
      hash: string;
      drawn: { at: string; from: string; heldSeconds: number };
      documents: Record<string, string>;
    };
  const first = await read();
  expect(first.drawn).toEqual({
    at: '2026-11-23T09:00:00.000Z',
    from: 'the tickets that carry the release in the tracker, the evidence, flag and decision notes on its slices, and the merges source control shows',
    heldSeconds: 0,
  });
  now += 60_000;
  const second = await read();
  expect(second.drawn.at).toBe('2026-11-23T09:01:00.000Z');
  expect(second.hash).toBe(first.hash);
  expect(second.documents).toEqual(first.documents);
  expect(JSON.stringify(first.documents)).not.toContain('2026-11-23T09:00');
});
