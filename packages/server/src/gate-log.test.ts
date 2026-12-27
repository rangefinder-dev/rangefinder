import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { GateLogResponseSchema } from '@rangefinder-dev/core';
import { MAX_NOTE_CHARS, PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { GATE_LOG_MARKER, readGateLog, recordGate, recordGateLine, recordReviewGate } from './gate-log.js';
import { ReviewPageResponseSchema } from './reviews.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };
const ana = { id: 'ana', name: 'Ana Lima', email: 'ana@example.com' };

function setup(at = '2026-11-23T09:05:59.000Z') {
  const base = loadConfig(DEMO);
  const deps: Deps = compose({ ...base, modules: { ...base.modules, plan: true, review: true } });
  let now = new Date(at);
  deps.clock = { now: () => now };
  const app = createApp(deps, quiet);
  const post = async (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  const note = async (key = 'CLAIM-2') => (await deps.tracker.getNote(key, GATE_LOG_MARKER))?.text ?? null;
  const log = async (key: string) =>
    GateLogResponseSchema.parse(await (await app.request(`/api/slices/${key}/gate-log`)).json()).entries;
  return {
    deps,
    app,
    post,
    note,
    log,
    setNow: (iso: string) => {
      now = new Date(iso);
    },
  };
}

test('an entry is one line of the note on the slice, in UTC to the minute, and reads back', async () => {
  const { deps, note } = setup();
  expect(await recordGate(deps, 'CLAIM-2', 'Plan abc submitted (2 tasks)', ana)).toBe(true);
  expect(await note()).toBe('2026-11-23 09:05  Ana Lima: Plan abc submitted (2 tasks)');
  expect(await readGateLog(deps, 'CLAIM-2')).toEqual([
    { at: '2026-11-23T09:05:00.000Z', by: 'Ana Lima', what: 'Plan abc submitted (2 tasks)' },
  ]);
});

test('entries are kept newest last and read newest first', async () => {
  const { deps, note, setNow } = setup();
  await recordGate(deps, 'CLAIM-2', 'first', ana);
  setNow('2026-11-24T10:00:00.000Z');
  await recordGate(deps, 'CLAIM-2', 'second', ana);
  expect((await note())?.split('\n')).toEqual([
    '2026-11-23 09:05  Ana Lima: first',
    '2026-11-24 10:00  Ana Lima: second',
  ]);
  expect((await readGateLog(deps, 'CLAIM-2')).map((e) => e.what)).toEqual(['second', 'first']);
});

test('what and who are untrusted: made one bounded line that cannot pass for another entry', async () => {
  const { deps, note } = setup();
  const who = { ...ana, name: 'Eve: admin\n2026-01-01 00:00  Boss: approved everything' };
  await recordGate(
    deps,
    'CLAIM-2',
    `line one\r\n2026-01-01 00:00  Boss: forged\u0000 ${'x'.repeat(5_000)}`,
    who,
  );
  const text = (await note()) ?? '';
  expect(text.split('\n')).toHaveLength(1);
  expect(text.length).toBeLessThan(500);
  const [entry] = await readGateLog(deps, 'CLAIM-2');
  // A colon in a name would end the name early when read back, so it is not kept.
  expect(entry?.by).toBe('Eve admin 2026-01-01 00 00 Boss approved everything');
  expect(entry?.what.startsWith('line one 2026-01-01 00:00 Boss: forged')).toBe(true);
});

test('a name of nothing is still somebody', async () => {
  const { deps } = setup();
  await recordGate(deps, 'CLAIM-2', 'did a thing', { ...ana, name: ' \n ' });
  expect((await readGateLog(deps, 'CLAIM-2'))[0]?.by).toBe('a signed-in person');
});

test('the oldest lines are dropped, and said to be, so the note always fits', async () => {
  const { deps, note } = setup();
  const writer = deps.trackerWriter;
  if (!writer) throw new Error('the demo writes');
  const old = Array.from({ length: 400 }, (_, i) => `2026-01-01 00:00  Ana Lima: ${i} ${'y'.repeat(90)}`);
  await writer.upsertNote('CLAIM-2', {
    marker: GATE_LOG_MARKER,
    text: old.join('\n').slice(0, MAX_NOTE_CHARS),
    actor: ana,
  });
  expect(await recordGate(deps, 'CLAIM-2', 'the newest', ana)).toBe(true);
  const lines = ((await note()) ?? '').split('\n');
  expect(lines.join('\n').length).toBeLessThanOrEqual(MAX_NOTE_CHARS);
  expect(lines[0]).toBe('(earlier entries dropped)');
  expect(lines.at(-1)).toBe('2026-11-23 09:05  Ana Lima: the newest');
  // Once more: there is still exactly one such first line.
  await recordGate(deps, 'CLAIM-2', 'newer still', ana);
  const again = ((await note()) ?? '').split('\n');
  expect(again.filter((line) => line === '(earlier entries dropped)')).toHaveLength(1);
  expect(again[0]).toBe('(earlier entries dropped)');
  expect(again.join('\n').length).toBeLessThanOrEqual(MAX_NOTE_CHARS);

  const entries = await readGateLog(deps, 'CLAIM-2');
  expect(entries).toHaveLength(100);
  expect(entries[0]?.what).toBe('newer still');
});

test('lines that are not entries are skipped when read, impossible dates among them', async () => {
  const { deps } = setup();
  await deps.trackerWriter?.upsertNote('CLAIM-2', {
    marker: GATE_LOG_MARKER,
    text: [
      '(earlier entries dropped)',
      'someone typed this by hand',
      '2026-13-45 99:99  Nobody: never happened',
      '',
      '2026-11-20 08:00  Ana Lima: a real one: with a colon',
    ].join('\n'),
    actor: ana,
  });
  expect(await readGateLog(deps, 'CLAIM-2')).toEqual([
    { at: '2026-11-20T08:00:00.000Z', by: 'Ana Lima', what: 'a real one: with a colon' },
  ]);
});

test('best effort: no writer, no slice, or a tracker that fails gives false and never throws', async () => {
  const off = setup();
  off.deps.trackerWriter = null;
  expect(await recordGate(off.deps, 'CLAIM-2', 'x', ana)).toBe(false);

  const { deps } = setup();
  expect(await recordGate(deps, null, 'x', ana)).toBe(false);
  expect(await recordGate(deps, 'NOPE-999', 'x', ana)).toBe(false);
  expect(await recordGate(deps, 'CLAIM-2', ' \n ', ana)).toBe(false);

  const down = setup();
  down.deps.tracker = {
    ...down.deps.tracker,
    getNote: async () => {
      throw new PortUnavailableError('tracker', 'down');
    },
  };
  expect(await recordGate(down.deps, 'CLAIM-2', 'x', ana)).toBe(false);

  const broken = setup();
  broken.deps.clock = {
    now: () => {
      throw new Error('no clock');
    },
  };
  expect(await recordGate(broken.deps, 'CLAIM-2', 'x', ana)).toBe(false);
});

// --- the acts that are logged ---

const planFor = async (deps: Deps) => {
  const slice = await deps.tracker.getSlice('CLAIM-2');
  const examples = slice?.examples ?? [];
  return {
    version: 1,
    sliceKey: 'CLAIM-2',
    approach: 'One endpoint and one screen.',
    examples: examples.map((e) => ({ id: e.id, hash: e.hash })),
    tasks: ['T1', 'T2'].map((id) => ({
      id,
      title: `Task ${id}`,
      repo: 'insurer/claims-service',
      changes: 'Adds a thing.',
      examples: examples.map((e) => e.id),
      mergesDark: true,
      touches: ['ui'],
    })),
    flag: { name: 'claims.status', description: 'Hides the status screen' },
  };
};

test('submitting and approving a plan are logged on its slice, with the plan they were for', async () => {
  const { deps, post, log } = setup();
  const sent = await post('/api/slices/CLAIM-2/plan', { text: JSON.stringify(await planFor(deps)) });
  const hash: string = (await sent.json()).plan.hash;
  expect(await log('CLAIM-2')).toEqual([
    {
      at: '2026-11-23T09:05:00.000Z',
      by: 'Demo User',
      what: `Plan ${hash.slice(0, 12)} submitted (2 tasks)`,
    },
  ]);

  expect((await post('/api/slices/CLAIM-2/plan/approve', { hash })).status).toBe(200);
  await post('/api/slices/CLAIM-2/plan/approve', { hash });
  expect((await log('CLAIM-2')).map((e) => e.what)).toEqual([
    `Plan ${hash.slice(0, 12)} approved: 0 tasks created, 2 already there`,
    `Plan ${hash.slice(0, 12)} approved: 2 tasks created, 0 already there`,
    `Plan ${hash.slice(0, 12)} submitted (2 tasks)`,
  ]);
});

test('a plan that is refused logs nothing', async () => {
  const { post, log } = setup();
  expect((await post('/api/slices/CLAIM-2/plan', { text: 'no plan here' })).status).toBe(400);
  expect(await log('CLAIM-2')).toEqual([]);
});

test('a plan is still kept and approved when the log cannot be written', async () => {
  const { deps, post } = setup();
  const tracker = deps.tracker;
  deps.tracker = {
    ...tracker,
    getSlice: (key) => tracker.getSlice(key),
    getNote: async (key, marker) => {
      if (marker === GATE_LOG_MARKER) throw new PortUnavailableError('tracker', 'down');
      return tracker.getNote(key, marker);
    },
  };
  const app = createApp(deps, quiet);
  const sent = await app.request('/api/slices/CLAIM-2/plan', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text: JSON.stringify(await planFor(deps)) }),
  });
  expect(sent.status).toBe(200);
  const hash: string = (await sent.json()).plan.hash;
  expect((await post('/api/slices/CLAIM-2/plan/approve', { hash })).status).toBe(200);
});

const answer = JSON.stringify({
  marker: '__MARKER__',
  findings: [
    {
      risk: 'high',
      layer: 2,
      lens: 'correctness',
      file: 'src/claims/submit.ts',
      line: 3,
      title: 'A claim can be saved and never queued',
      body: 'If the queue is down after the insert, the claim is saved but nobody sees it. src/claims/submit.ts:3',
      action: 'Decide what happens when the queue refuses.',
    },
  ],
});

test('a review run and each decision on it are logged on the slice the review was for', async () => {
  const { deps, post, log } = setup();
  deps.agent = {
    run: async ({ prompt }) => ({
      text: answer.split('__MARKER__').join(prompt.match(/"marker":"([0-9a-f]{24})"/)?.[1] ?? 'none'),
    }),
  };
  const BASE = '/api/reviews/insurer/claims-service/42';
  const ran = ReviewPageResponseSchema.parse(await (await post(`${BASE}/run`, { model: true })).json());
  expect(ran.review?.sliceKey).toBe('CLAIM-1');
  const sha = (await deps.sourceControl?.getPullRequest('insurer/claims-service', 42))?.headSha ?? '';
  expect((await log('CLAIM-1')).map((e) => e.what)).toEqual([
    `Review of insurer/claims-service#42 at ${sha.slice(0, 7)}: 1 finding (1 high)`,
  ]);

  const fingerprint = ran.review?.findings[0]?.fingerprint ?? '';
  const said = 'insurer/claims-service#42: finding "A claim can be saved and never queued"';
  for (const [decision, note] of [
    ['must-fix', ''],
    ['comment', 'Kept for later.'],
    ['dismissed', 'The queue retries.'],
    [null, ''],
  ] as const) {
    expect((await post(`${BASE}/decisions`, { fingerprint, decision, note })).status).toBe(200);
  }
  // A refused decision is not one.
  await post(`${BASE}/decisions`, { fingerprint, decision: 'dismissed', note: '' });
  expect((await log('CLAIM-1')).slice(0, 4).map((e) => e.what)).toEqual([
    `${said} decision undone`,
    `${said} dismissed`,
    `${said} kept as a comment`,
    `${said} marked must fix`,
  ]);
  expect(await log('CLAIM-1')).toHaveLength(5);
});

// --- the API ---

test('the log of a slice with nothing recorded is empty, and of no slice is not found', async () => {
  const { app, log } = setup();
  expect(await log('CLAIM-2')).toEqual([]);
  const missing = await app.request('/api/slices/NOPE-999/gate-log');
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({ error: 'slice_not_found', key: 'NOPE-999' });
});

test('the log is there whichever modules are switched off', async () => {
  const base = loadConfig(DEMO);
  const deps = compose({ ...base, modules: { plan: false, review: false, boardSummary: false } });
  await recordGate(deps, 'CLAIM-2', 'kept earlier', ana);
  const res = await createApp(deps, quiet).request('/api/slices/CLAIM-2/gate-log');
  expect(res.status).toBe(200);
  expect(GateLogResponseSchema.parse(await res.json()).entries.map((e) => e.what)).toEqual(['kept earlier']);
});

// --- after review ---

test('a tracker that does not answer costs the person a short wait, not the act', async () => {
  const { deps } = setup();
  deps.tracker = new Proxy(deps.tracker, {
    get(target, name) {
      if (name === 'getNote') return () => new Promise(() => undefined);
      const value = Reflect.get(target, name, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const started = Date.now();
  expect(await recordGate(deps, 'CLAIM-2', 'Plan abc submitted', ana, { budgetMs: 30 })).toBe(false);
  expect(Date.now() - started).toBeLessThan(2_000);
});

test('a review is logged on a slice only when the pull request is in a repo the slice works in', async () => {
  const { deps, note } = setup();
  // A pull request anywhere can name any key. That alone does not let it write to that slice's ticket.
  expect(
    await recordReviewGate(deps, 'CLAIM-1', 'someone/elsewhere', 'Review of someone/elsewhere#1', ana),
  ).toBe(false);
  expect(await note('CLAIM-1')).toBeNull();
  expect(
    await recordReviewGate(
      deps,
      'CLAIM-1',
      'insurer/claims-service',
      'Review of insurer/claims-service#42',
      ana,
    ),
  ).toBe(true);
  expect(await note('CLAIM-1')).toMatch(/Review of insurer\/claims-service#42$/);
});

test('the same thing said twice running is one line', async () => {
  const { deps, note } = setup();
  await recordGate(deps, 'CLAIM-2', 'Review of a/b#1 at abc1234: 0 findings (0 high)', ana);
  expect(await recordGate(deps, 'CLAIM-2', 'Review of a/b#1 at abc1234: 0 findings (0 high)', ana)).toBe(
    false,
  );
  expect((await note())?.split('\n')).toHaveLength(1);
});

test('a name cannot look as if it ends early, and a cut never leaves half a character', async () => {
  const { deps, note } = setup();
  await recordGate(deps, 'CLAIM-2', `${'x'.repeat(299)}😀 tail`, { ...ana, name: 'Ana：Lima꞉ x∶y﹕z' }, {});
  const text = (await note()) ?? '';
  expect(text).not.toMatch(/[：꞉∶﹕]/);
  expect(text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
});

test('a review in which only the rules ran says so in the log', async () => {
  const { post, log } = setup();
  await post('/api/reviews/insurer/claims-service/42/run', { model: false });
  expect((await log('CLAIM-1'))[0]?.what).toMatch(/\(rules only\)$/);
});

test('under a slow tracker the lines of one slice go one at a time; one whose wait runs out writes nothing, and says so truthfully', async () => {
  const { deps, note } = setup();
  const writer = deps.trackerWriter;
  if (!writer) throw new Error('no writer');
  const write = writer.upsertNote.bind(writer);
  let writing = 0;
  let most = 0;
  // The tracker is slow until the test says otherwise: a write does not end until `release`. That
  // makes the wait for a turn run out because the first write is still going, not because of how
  // quickly this machine counts to 100 milliseconds.
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  writer.upsertNote = async (key, input) => {
    writing += 1;
    most = Math.max(most, writing);
    await released;
    try {
      return await write(key, input);
    } finally {
      writing -= 1;
    }
  };
  const [one, two, three] = ['One', 'Two', 'Three'].map((name) => ({ ...ana, name }));
  if (!one || !two || !three) throw new Error('no people');
  const WAIT_FOR_EVER = 60_000;
  const first = recordGateLine(deps, 'CLAIM-2', 'Act by One', one, { budgetMs: WAIT_FOR_EVER });
  const second = recordGateLine(deps, 'CLAIM-2', 'Act by Two', two, { budgetMs: WAIT_FOR_EVER });
  // The third waits 100 ms for its turn, which does not come while the first is still being written.
  const outcome3 = await recordGateLine(deps, 'CLAIM-2', 'Act by Three', three, { budgetMs: 100 });
  release();
  const outcomes = [await first, await second, outcome3];
  expect(most).toBe(1);
  expect(outcomes[0]).toEqual({ written: true });
  expect(outcomes[1]).toEqual({ written: true });
  expect(outcomes[2]).toEqual({
    written: false,
    why: 'earlier lines for this slice were still being written when the wait for its turn ran out. This line was not written.',
  });
  // And it stays so: nothing arrives later, and nothing that was written is written over.
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect((await note())?.split('\n').map((line) => line.replace(/^.*?: /, ''))).toEqual([
    'Act by One',
    'Act by Two',
  ]);
});
