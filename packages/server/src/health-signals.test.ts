import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { GATE_ANSWER_MARKER, ReleasePackResponseSchema } from '@rangefinder-dev/core';
import { readDecisions, readGateAnswers } from '@rangefinder-dev/release';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';
import { healthSignalsState } from './health-signals.js';

// Health signals on a release's page, and the gate a release owner's decision to release is held to.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_TYPE = { 'content-type': 'application/json' };
const RELEASE = '/api/releases/rel-2026-11';
const ID = 'health-signals-before-release';
// biome-ignore lint/suspicious/noExplicitAny: a response body as it arrived; each test says what it expects of it
type Body = any;

function setup(
  modules: Record<string, boolean> = { specify: true, release: true },
  moves = false,
  /** A clock that stands still, where two worlds are to write the same act at the same moment. */
  at?: Date,
) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, reporting: true, ...modules },
    release: { flagLevel: 'gradual' },
    reporting: { weeks: 6 },
    // With moves on the walk looks at the gates slices sit past.
    ...(moves ? { tracker: { kind: 'memory', moves: { enabled: true, useConfiguredAccount: true } } } : {}),
  });
  const composed = compose(config, {});
  const deps: Deps = at ? { ...composed, clock: { now: () => at } } : composed;
  const app = createApp(deps, { logError: () => undefined, releasePack: { keptMs: 0 } });
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) });
  const get = async (path: string): Promise<{ status: number; body: Body }> => {
    const res = await app.request(path);
    return { status: res.status, body: await res.json() };
  };
  const pack = async () => ReleasePackResponseSchema.parse(await (await app.request(RELEASE)).json());
  /** One act on a slice's specification, against what is kept now. */
  const act = async (key: string, operation: unknown) => {
    const path = `/api/slices/${key}/specify`;
    const { revision } = (await get(path)).body;
    expect((await post(path, { revision, operation })).status).toBe(200);
  };
  return { deps, app, post, get, pack, act };
}
const SIGNAL = {
  type: 'add-health-signal',
  healthy: 'Quotes are sent in under a minute',
  where: 'Quotes board',
};
const LIST = `${RELEASE}/health-signals`;

test("a release's page is told of each slice whether it has health signals: how many, none, or not known; and how many slices were not looked at", async () => {
  const { get, act, deps } = setup();
  await act('QUOTE-3', SIGNAL);
  await act('QUOTE-3', { ...SIGNAL, healthy: 'No quote is lost' });
  await act('QUOTE-4', { type: 'add-out-of-scope', text: 'Refunds' });
  const said = await get(LIST);
  expect(said.status).toBe(200);
  expect(said.body).toEqual({
    slices: [
      // The sample specification of CLAIM-1 holds two.
      { key: 'CLAIM-1', state: 'written', count: 2 },
      { key: 'QUOTE-3', state: 'written', count: 2 },
      { key: 'QUOTE-4', state: 'none', count: 0 },
    ],
    notLookedAt: 0,
  });
  // A specification that cannot be read is not known to have any.
  const writer = deps.trackerWriter;
  if (!writer) throw new Error('no writer');
  await writer.upsertNote('QUOTE-4', {
    marker: 'specification-v1',
    text: 'Typed over by somebody.',
    actor: { id: 'x', name: 'X', email: 'x@example.com' },
  });
  deps.tracker.forget?.();
  const again = (await get(LIST)).body;
  expect(again.slices[2]).toEqual({ key: 'QUOTE-4', state: 'not-known', count: 0 });
});

test('a spike or enabling work is said not to be asked, and never counted as lacking', () => {
  const none = { state: 'none' } as const;
  expect(healthSignalsState('CLAIM-15', none, { kind: 'spike' })).toMatchObject({
    key: 'CLAIM-15',
    state: 'not-asked',
    count: 0,
    kind: 'spike',
    reason: null,
  });
  expect(healthSignalsState('CLAIM-16', none, { kind: 'enabling' })).toMatchObject({
    state: 'not-asked',
    kind: 'enabling',
  });
  expect(healthSignalsState('CLAIM-2', none, {})).toMatchObject({ state: 'none', count: 0 });
});

test('the list exists only with both modules on, and only for a release there is', async () => {
  const { get } = setup();
  expect((await get('/api/releases/nope/health-signals')).status).toBe(404);
  expect((await setup({ specify: false, release: true }).get(LIST)).status).toBe(404);
  expect((await setup({ specify: true, release: false }).get(LIST)).status).toBe(404);
  // The list by keys, which read every slice again and stopped silently at 50, is gone.
  expect((await get('/api/release/health-signals?keys=CLAIM-1')).status).toBe(404);
});

test('a decision to release slices with no health signal asks for a comment, names the gate and the slices, and with the comment is recorded; each such slice gets the gate comment', async () => {
  const { post, pack, deps, get, act } = setup();
  await act('QUOTE-3', SIGNAL);
  const shown = await pack();
  const decide = (more: Record<string, unknown> = {}) =>
    post(`${RELEASE}/decision`, { decision: 'release', reason: 'Proved.', packHash: shown.hash, ...more });
  const asked = await decide();
  expect(asked.status).toBe(409);
  const body = (await asked.json()) as Body;
  expect(body.error).toBe('comment_needed');
  expect(body.gates).toEqual([
    {
      id: ID,
      name: 'Released without health signals',
      reason:
        '1 of the 3 slices of this release has no health signal written: QUOTE-4. Nobody has said what healthy looks like once it is released, or where to look.',
    },
  ]);
  // Nothing was recorded, on any slice.
  for (const key of ['CLAIM-1', 'QUOTE-3', 'QUOTE-4']) {
    expect((await readDecisions(deps.tracker, key)).decisions).toEqual([]);
  }
  // A comment nobody can see does not count, nor one that names no gate.
  expect((await decide({ comment: ' ㅤ ', gates: [ID] })).status).toBe(409);
  expect((await decide({ comment: 'We will write it on Monday.' })).status).toBe(409);
  const done = await decide({ comment: 'We will write it on Monday.', gates: [ID] });
  expect(done.status).toBe(200);
  const after = ReleasePackResponseSchema.parse(await done.json());
  expect(after.decisions[0]).toMatchObject({ decision: 'release', slices: 3, of: 3, current: true });
  const whats = async (key: string) => (await readGateLog(deps, key)).map((entry) => entry.what);
  expect(await whats('QUOTE-4')).toContainEqual(
    expect.stringMatching(
      /^Gate comment \[health-signals-before-release\] on the release decision for 2026\.11: This slice has no specification, so no health signal is written: .* Comment: see the gate answer for the release decision for 2026\.11 on this ticket, which holds it in full\.$/,
    ),
  );
  // A slice that has its signals gets no gate comment: it broke nothing.
  expect((await whats('QUOTE-3')).filter((what) => what.startsWith('Gate comment'))).toEqual([]);
  expect((await whats('CLAIM-1')).filter((what) => what.startsWith('Gate comment'))).toEqual([]);
  // Counted in the report like any gate comment, once, and by nobody's name.
  const report = (await get('/api/reporting/gates')).body;
  const total = report.weeks.reduce((sum: number, week: Body) => sum + (week.counts[ID] ?? 0), 0);
  expect(total).toBe(1);
  expect(JSON.stringify(report)).not.toContain('Demo User');
});

test('a decision not to release asks nothing; nor does one to release when every slice has its signals, or with Specify off', async () => {
  const first = setup();
  const shown = await first.pack();
  const no = await first.post(`${RELEASE}/decision`, {
    decision: 'do-not-release',
    reason: 'Not proved.',
    packHash: shown.hash,
  });
  expect(no.status).toBe(200);
  const second = setup();
  await second.act('QUOTE-3', SIGNAL);
  await second.act('QUOTE-4', SIGNAL);
  const yes = await second.post(`${RELEASE}/decision`, {
    decision: 'release',
    reason: 'Proved.',
    packHash: (await second.pack()).hash,
  });
  expect(yes.status).toBe(200);
  const off = setup({ specify: false, release: true });
  const plain = await off.post(`${RELEASE}/decision`, {
    decision: 'release',
    reason: 'Proved.',
    packHash: (await off.pack()).hash,
  });
  expect(plain.status).toBe(200);
});

test('a slice that sits in Released after such a decision is not listed by the walk for this gate: its owner said why', async () => {
  const { post, pack, deps, get } = setup(undefined, true);
  const sitting = async () =>
    ((await get('/api/board?team=sales')).body.gates?.sitting ?? [])
      .filter((one: Body) => one.gate.id === ID)
      .map((one: Body) => one.key);
  // QUOTE-6 sits in Released with no specification: listed.
  expect(await sitting()).toContain('QUOTE-6');
  const done = await post(`${RELEASE}/decision`, {
    decision: 'release',
    reason: 'Proved.',
    packHash: (await pack()).hash,
    comment: 'Signals come with the next slice.',
    gates: [ID],
  });
  expect(done.status).toBe(200);
  if (!deps.trackerMoves || !deps.configuredAccount) throw new Error('no moves');
  await deps.trackerMoves.moveToStage('QUOTE-4', { stage: 'released' }, deps.configuredAccount);
  deps.tracker.forget?.();
  expect(await sitting()).not.toContain('QUOTE-4');
});

/** A decision as main (58bf54a) keeps it: these fields, in this order, and no other. */
const MAIN_DECISION_FIELDS = [
  'release',
  'versionId',
  'decision',
  'reason',
  'by',
  'email',
  'at',
  'packHash',
  'tickets',
];
const LONG = `${'We release without them because the dashboards are not built yet. '.repeat(14)}END`;

test('the whole comment is kept in a note of its own kind beside the decision, on each slice, with the act it answers, the gates and the slices; the gate log points there', async () => {
  const { post, pack, deps, act } = setup();
  await act('QUOTE-3', SIGNAL);
  expect(LONG.length).toBeGreaterThan(900);
  const done = await post(`${RELEASE}/decision`, {
    decision: 'release',
    reason: 'Proved.',
    packHash: (await pack()).hash,
    comment: `  ${LONG}  `,
    gates: [ID],
  });
  expect(done.status).toBe(200);
  const answered = { comment: LONG, gates: [ID], slices: ['QUOTE-4'] };
  // Shown with the decision on the page, whole.
  expect(ReleasePackResponseSchema.parse(await done.json()).decisions[0]?.gateComment).toEqual(answered);
  expect((await pack()).decisions[0]?.gateComment).toEqual(answered);
  for (const key of ['CLAIM-1', 'QUOTE-3', 'QUOTE-4']) {
    const decision = (await readDecisions(deps.tracker, key)).decisions[0];
    // The decision note is what it is on main: no field was added to it.
    expect(Object.keys(decision ?? {})).toEqual(MAIN_DECISION_FIELDS);
    const answers = await readGateAnswers(deps.tracker, key);
    expect(answers.unreadable).toBe(false);
    expect(answers.answers).toEqual([
      {
        act: { kind: 'release-decision', release: '2026.11', versionId: 'rel-2026-11', at: decision?.at },
        gates: [ID],
        slices: ['QUOTE-4'],
        comment: LONG,
        by: 'Demo User',
        email: 'demo@example.com',
        at: decision?.at,
      },
    ]);
    // And readable on the ticket by a person, in the part of the note people read.
    const note = await deps.tracker.getNote(key, GATE_ANSWER_MARKER);
    const readable = (note?.text ?? '').split('\n').slice(0, -2).join(' ');
    expect(readable).toContain('Gate answer for the release decision for 2026.11 by Demo User');
    expect(readable).toContain(LONG);
  }
  const whats = (await readGateLog(deps, 'QUOTE-4')).map((entry) => entry.what);
  expect(whats).toContainEqual(
    expect.stringMatching(
      /^Gate comment \[health-signals-before-release\] on the release decision for 2026\.11: .* Comment: see the gate answer for the release decision for 2026\.11 on this ticket, which holds it in full\.$/,
    ),
  );
  expect(whats.join(' ')).not.toContain('dashboards');
});

test('the release decision note written with a gate comment is byte for byte the note written for the same decision without one', async () => {
  const AT = new Date('2026-11-27T10:00:00.000Z');
  // The same decision at the same moment: once where the gate asks and is answered, once where
  // there is no gate (Specify off), which is the note main writes.
  const texts = async (specify: boolean) => {
    const { post, pack, deps } = setup({ specify, release: true }, false, AT);
    const done = await post(`${RELEASE}/decision`, {
      decision: 'release',
      reason: 'Proved.',
      packHash: (await pack()).hash,
      ...(specify ? { comment: LONG, gates: [ID] } : {}),
    });
    expect(done.status).toBe(200);
    const notes: string[] = [];
    for (const key of ['CLAIM-1', 'QUOTE-3', 'QUOTE-4']) {
      notes.push((await deps.tracker.getNote(key, 'release-decision'))?.text ?? '');
    }
    return notes;
  };
  const withComment = await texts(true);
  expect(withComment.every((text) => text.length > 0)).toBe(true);
  expect(withComment).toEqual(await texts(false));
  expect(withComment.join(' ')).not.toContain('dashboards');
});

test('a decision that broke no gate holds no gate comment, whatever was sent', async () => {
  const { post, pack, deps } = setup();
  const done = await post(`${RELEASE}/decision`, {
    decision: 'do-not-release',
    reason: 'Not proved.',
    packHash: (await pack()).hash,
    comment: 'Not asked for.',
    gates: [ID],
  });
  expect(done.status).toBe(200);
  expect('gateComment' in ((await readDecisions(deps.tracker, 'QUOTE-4')).decisions[0] ?? {})).toBe(false);
});
