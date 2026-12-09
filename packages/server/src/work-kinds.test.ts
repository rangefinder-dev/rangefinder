import { composeLive, type Live, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { BoardColumnsResponseSchema, UpstreamResponseSchema } from '@rangefinder-dev/core';
import { describe, expect, test } from 'vitest';
import { createApp } from './app.js';

const JSON_HEADERS = { 'content-type': 'application/json' };
// biome-ignore lint/suspicious/noExplicitAny: a response body as it arrived; each test says what it expects of it
type Body = any;

/** The sample data has one spike (CLAIM-15, committed) and one piece of enabling work (CLAIM-16, proposed). */
function make(over: { specify?: boolean; reporting?: boolean; limits?: Record<string, number | null> } = {}) {
  const config = RangefinderConfigSchema.parse({
    modules: {
      plan: false,
      review: false,
      boardSummary: true,
      roadmap: true,
      ...(over.specify === false ? {} : { specify: true }),
      ...(over.reporting ? { reporting: true } : {}),
    },
    tracker: { kind: 'memory', moves: { enabled: true, useConfiguredAccount: true } },
    identity: { kind: 'local', user: { id: 'u', name: 'Local Person', email: 'me@example.com' } },
    demo: true,
    board: { countBy: 'slice', limits: over.limits ?? { ready: null, 'in-build': 1 } },
    ...(over.reporting ? { reporting: { weeks: 6 } } : {}),
  });
  const composed = composeLive(config, {});
  const live: Live = composed;
  const app = createApp(live.deps(), { live });
  const get = async (path: string): Promise<{ status: number; body: Body; text: string }> => {
    const res = await app.request(path);
    const text = await res.text();
    return { status: res.status, body: JSON.parse(text), text };
  };
  const move = async (key: string, body: unknown): Promise<{ status: number; body: Body }> => {
    const res = await app.request(`/api/issues/${key}/move`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) });
  return { app, get, move, post, live };
}

describe('a spike and enabling work on the boards', () => {
  test('each card says what it is, and a slice says nothing: on the Upstream board and on the Team board', async () => {
    const { get } = make();
    const kinds = (cards: Array<{ key: string; kind?: string }>) =>
      Object.fromEntries(cards.flatMap((card) => (card.kind ? [[card.key, card.kind]] : [])));
    const upstream = UpstreamResponseSchema.parse((await get('/api/upstream?team=*')).body);
    expect(kinds(upstream.cards)).toEqual({ 'CLAIM-15': 'spike', 'CLAIM-16': 'enabling' });
    const board = BoardColumnsResponseSchema.parse((await get('/api/board/columns?team=*')).body);
    // The slice board shows work from Committed on: the enabling work is not there yet, and is not hidden, it is on the Upstream board.
    expect(kinds(board.cards)).toEqual({ 'CLAIM-15': 'spike' });
  });

  test('on the Release board too: a spike that is ready for release says it is a spike', async () => {
    const { get, move } = make({ specify: false, limits: { ready: null, 'in-build': null } });
    expect((await move('CLAIM-15', { toStage: 'proved' })).status).toBe(200);
    const release = (await get('/api/release?team=*')).body;
    const kinds = Object.fromEntries(
      (release.slices as Array<{ key: string; kind?: string }>).flatMap((one) =>
        one.kind ? [[one.key, one.kind]] : [],
      ),
    );
    expect(kinds).toEqual({ 'CLAIM-15': 'spike' });
  });

  test('they count against a column limit like any work', async () => {
    const { get, move } = make({ specify: false, limits: { ready: 1, 'in-build': null } });
    const ready = async () =>
      BoardColumnsResponseSchema.parse((await get('/api/board/columns?team=claims')).body).columns.find(
        (column) => column.stage === 'ready',
      )?.count;
    // The claims team's Ready is at its limit of one: the spike is asked for a comment like any
    // slice, and once moved it is counted there.
    expect(await ready()).toBe(1);
    const asked = await move('CLAIM-15', { toStage: 'ready' });
    expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
    expect(asked.body.gates.map((gate: Body) => gate.id)).toEqual(['column-limit']);
    const done = await move('CLAIM-15', {
      toStage: 'ready',
      comment: 'Two days, agreed.',
      gates: ['column-limit'],
    });
    expect(done.status).toBe(200);
    expect(await ready()).toBe(2);
  });
});

describe('a spike and enabling work against the ready conditions', () => {
  test('neither trips the ready-conditions gate: a spike has no examples, and moves into Ready with nothing asked', async () => {
    const { move, get } = make();
    // A slice with no specification is asked; the spike and the enabling work are not.
    const slice = await move('CLAIM-20', { toStage: 'ready' });
    expect([slice.status, slice.body.gates?.map((gate: Body) => gate.id)]).toEqual([
      409,
      ['ready-conditions'],
    ]);
    expect((await move('CLAIM-15', { toStage: 'ready' })).status).toBe(200);
    expect((await move('CLAIM-16', { toStage: 'ready' })).status).toBe(200);
    // And sitting in Ready, the walk does not hold them to the conditions, count them as unspecified,
    // or list them as past the gate with no comment.
    const walk = (await get('/api/board?team=*')).body;
    const named = JSON.stringify([walk.specify.notReady, walk.gates]);
    expect(named).not.toMatch(/CLAIM-15|CLAIM-16/);
    const without = make();
    const base = (await without.get('/api/board?team=*')).body.specify.unspecified;
    expect(walk.specify.unspecified).toBe(base);
  });

  test('the gate log of each says the ready conditions were not asked and why, with no comment asked; the walk counts them', async () => {
    const { move, get } = make();
    expect((await get('/api/board?team=*')).body.gates.exempt).toBe(0);
    const spike = await move('CLAIM-15', { toStage: 'ready' });
    expect([spike.status, spike.body.beside ?? []]).toEqual([200, []]);
    expect((await move('CLAIM-16', { toStage: 'ready' })).status).toBe(200);
    const whats = async (key: string) =>
      ((await get(`/api/slices/${key}/gate-log`)).body.entries as Array<{ what: string }>).map(
        (entry) => entry.what,
      );
    expect(await whats('CLAIM-15')).toEqual([
      'Ready conditions not asked on the move to Ready: this is a spike, and a spike is not held to them.',
    ]);
    expect(await whats('CLAIM-16')).toEqual([
      'Ready conditions not asked on the move to Ready: this is enabling work, and enabling work is not held to them.',
    ]);
    // Not a gate comment: nothing is counted as one, and nobody was asked for words.
    const gates = (await get('/api/board?team=*')).body.gates;
    expect(gates.exempt).toBe(2);
    expect(JSON.stringify(gates.sitting)).not.toMatch(/CLAIM-15|CLAIM-16/);
    // A slice moved into Ready past the gate gets no such line.
    await move('CLAIM-20', { toStage: 'ready', comment: 'Agreed with Ana.', gates: ['ready-conditions'] });
    expect(JSON.stringify(await whats('CLAIM-20'))).not.toMatch(/not asked/);
  });

  test('with the Specify module off there are no ready conditions to be exempt from: no line, none counted', async () => {
    const { move, get } = make({ specify: false, limits: { ready: null, 'in-build': null } });
    expect((await move('CLAIM-15', { toStage: 'ready' })).status).toBe(200);
    expect((await get('/api/slices/CLAIM-15/gate-log')).body.entries).toEqual([]);
    expect((await get('/api/board?team=*')).body.gates.exempt).toBe(0);
  });

  test('the page of one says so beside its conditions, so that eight unmet conditions are not read as a failing', async () => {
    const { get } = make();
    const spike = (await get('/api/slices/CLAIM-15/specify')).body;
    expect(spike.conditions).toHaveLength(8);
    expect(spike.notices).toContain(
      'This is a spike, not a slice. It is not held to the ready conditions: the gate into Ready does not ask about them, and the walk of the board does not list it.',
    );
    expect((await get('/api/slices/CLAIM-16/specify')).body.notices).toContain(
      'This is enabling work, not a slice. It is not held to the ready conditions: the gate into Ready does not ask about them, and the walk of the board does not list it.',
    );
    expect(JSON.stringify((await get('/api/slices/CLAIM-20/specify')).body.notices)).not.toMatch(
      /not a slice/,
    );
  });

  test('neither is counted as shaped and not started, committed or past it', async () => {
    const { move, get } = make();
    await move('CLAIM-15', { toStage: 'ready' });
    const shaped = (await get('/api/shaped-ahead?team=claims')).body;
    // CLAIM-2 is claimed, so it has started; the spike is committed and is not a slice.
    expect(shaped.teams).toEqual([]);
  });
});

describe('a spike and enabling work on the roadmap and in reporting', () => {
  test('the roadmap does not list them, by title or by count', async () => {
    const { get } = make();
    const roadmap = await get('/api/roadmap?team=*');
    expect(roadmap.status).toBe(200);
    expect(roadmap.text).not.toMatch(/photo store can hold|shared email service/);
    // The claims feature has its slices and no more: the two are not among them.
    const all = JSON.stringify(roadmap.body);
    expect(all).toContain('Upload photos of the damage with a claim');
  });

  test('the names of a designer and a technical lead are in no answer of the roadmap or of reporting', async () => {
    const { get, post } = make({ reporting: true });
    for (const key of ['CLAIM-2', 'CLAIM-20', 'CLAIM-3', 'QUOTE-2']) {
      await post(`/api/slices/${key}/shape`, {
        type: 'set-name',
        role: 'designer',
        name: 'Zadie Quillfeather',
      });
      await post(`/api/slices/${key}/shape`, {
        type: 'set-name',
        role: 'technical-lead',
        name: 'Orrin Vandermolen',
      });
    }
    const answers = await Promise.all(
      [
        '/api/roadmap?team=*',
        '/api/roadmap?team=claims',
        '/api/reporting/flow?team=*',
        '/api/reporting/report?team=*',
      ].map(get),
    );
    for (const answer of answers) {
      expect(answer.status, answer.text.slice(0, 200)).toBe(200);
      // Not the names set here, and not the sample's own.
      expect(answer.text).not.toMatch(/Quillfeather|Vandermolen|Dee Okafor|Raj Patel|Sam Reyes/);
    }
  });
});
