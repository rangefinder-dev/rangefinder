import { fileURLToPath } from 'node:url';
import type { InMemoryTrackerMoves } from '@rangefinder-dev/adapter-memory';
import { composeLive, type Live, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { MOVE_PHRASES } from '@rangefinder-dev/core';
import { MoveRefusedError, PortUnavailableError, type TrackerMoves } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';
import { GATES } from './gates.js';

const JSON_HEADERS = { 'content-type': 'application/json' };
const local = { kind: 'local', user: { id: 'u', name: 'Local Person', email: 'me@example.com' } };
// biome-ignore lint/suspicious/noExplicitAny: a response body as it arrived; each test says what it expects of it
type Body = any;

/** In build is full (one slice is in it, and the limit is one); Ready has no limit unless a test gives one. */
const FULL_BUILD = { countBy: 'slice', limits: { ready: null, 'in-build': 1 } };

function make(
  over: { modules?: Record<string, boolean>; board?: unknown; tracker?: Record<string, unknown> } = {},
  wrap: (moves: TrackerMoves) => TrackerMoves = (moves) => moves,
) {
  const config = RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true, ...over.modules },
    tracker: { kind: 'memory', moves: { enabled: true, useConfiguredAccount: true }, ...over.tracker },
    identity: local,
    demo: true,
    board: over.board ?? FULL_BUILD,
    ...(over.modules?.reporting ? { reporting: { weeks: 6 } } : {}),
  });
  const composed = composeLive(config, {});
  const first = composed.deps();
  const moves = first.trackerMoves ? wrap(first.trackerMoves) : null;
  const live: Live = { ...composed, deps: () => ({ ...composed.deps(), trackerMoves: moves }) };
  const app = createApp(live.deps(), { live });
  const move = async (
    key: string,
    body: unknown,
  ): Promise<{ status: number; body: Body; notice: string }> => {
    const res = await app.request(`/api/issues/${key}/move`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    });
    return {
      status: res.status,
      body: await res.json(),
      notice: decodeURIComponent(res.headers.get('x-rangefinder-notice') ?? ''),
    };
  };
  const get = async (path: string): Promise<{ status: number; body: Body }> => {
    const res = await app.request(path);
    return { status: res.status, body: await res.json() };
  };
  const stageOf = async (key: string) => (await live.deps().tracker.getSlice(key))?.stage;
  const comments = (key: string) => (first.trackerMoves as InMemoryTrackerMoves).comments(key);
  const log = (key: string) => readGateLog(live.deps(), key);
  return { app, live, move, get, stageOf, comments, log };
}

const WHY = 'The customer call is tomorrow: we start now.';

describe('into a column at or over its limit', () => {
  test('without a comment nothing is moved: the answer names the gate and says why, from what was read', async () => {
    const { move, stageOf, comments, log } = make();
    const asked = await move('CLAIM-2', { toStage: 'in-build' });
    expect(asked.status).toBe(409);
    expect(asked.body.error).toBe('comment_needed');
    expect(asked.body.message).toBe(MOVE_PHRASES.comment_needed);
    expect(asked.body.changed).toBe(false);
    expect(asked.body.gates).toHaveLength(1);
    expect(asked.body.gates[0]).toMatchObject({ id: 'column-limit', name: 'Column limit' });
    expect(asked.body.gates[0].reason).toMatch(
      /^In build already holds \d+ of 1 slices( and defects)?\. That is the limit the team set\.$/,
    );
    expect(await stageOf('CLAIM-2')).toBe('ready');
    expect(comments('CLAIM-2')).toEqual([]);
    expect(await log('CLAIM-2')).toEqual([]);
  });

  test('a limit nobody set is called the suggested limit', async () => {
    // No limit given for Ready: the book's suggestion of six is in force. OPS-7 has no team, so
    // it is held against the count for every team together, and six are in Ready.
    const { move } = make({ board: { countBy: 'slice' }, tracker: { groupedSlice: true } });
    const asked = await move('OPS-7', { toStage: 'ready' });
    expect(asked.status).toBe(409);
    expect(asked.body.gates[0].reason).toMatch(
      /^Ready already holds 6 of 6 slices( and defects)?\. That is the suggested limit\.$/,
    );
  });

  test('a comment that is empty or only white space does not count', async () => {
    const { move, stageOf } = make();
    for (const comment of ['', '   ', '\n\t ']) {
      const asked = await move('CLAIM-2', { toStage: 'in-build', comment, gates: ['column-limit'] });
      expect(asked.status).toBe(409);
      expect(asked.body.error).toBe('comment_needed');
    }
    expect(await stageOf('CLAIM-2')).toBe('ready');
  });

  test('with the comment the move goes ahead, and the comment and a gate-log line are written beside it', async () => {
    const { move, stageOf, comments, log } = make();
    const done = await move('CLAIM-2', { toStage: 'in-build', comment: WHY, gates: ['column-limit'] });
    expect(done.status).toBe(200);
    expect(done.body.now).toMatchObject({ key: 'CLAIM-2', stage: 'in-build' });
    expect(done.body.beside ?? []).toEqual([]);
    expect(await stageOf('CLAIM-2')).toBe('in-build');
    // One comment on the ticket: the move, the gate, its reason, and the person's words.
    const written = comments('CLAIM-2');
    expect(written).toHaveLength(1);
    expect(written[0]).toContain('Moved to In build through Rangefinder');
    expect(written[0]).toContain('Column limit');
    expect(written[0]).toMatch(/In build already holds \d+ of 1 slices/);
    expect(written[0]).toContain(WHY);
    // And a line of the slice's gate log: the gate's id, the reason, the comment, who and when.
    const entries = await log('CLAIM-2');
    expect(entries).toHaveLength(1);
    expect(entries[0]?.by).toBe('Local Person');
    expect(entries[0]?.what).toMatch(
      /^Gate comment \[column-limit\] on the move to In build: In build already holds/,
    );
    expect(entries[0]?.what).toContain(`Comment: ${WHY}`);
  });

  test('any comment at all will do: its quality is not judged', async () => {
    const { move } = make();
    expect(
      (await move('CLAIM-2', { toStage: 'in-build', comment: '.', gates: ['column-limit'] })).status,
    ).toBe(200);
  });

  test('a column under its limit asks for nothing, and neither does a task or a defect', async () => {
    const { move, comments } = make({ board: { countBy: 'slice', limits: { ready: null, 'in-build': 50 } } });
    expect((await move('CLAIM-2', { toStage: 'in-build' })).status).toBe(200);
    expect(comments('CLAIM-2')).toEqual([]);
    const full = make();
    // A task and a defect are not slices: a gate is looked at when a slice is moved.
    expect((await full.move('CLAIM-13', { toStage: 'in-build' })).status).toBe(200);
    expect((await full.move('CLAIM-71', { toStage: 'in-build' })).status).toBe(200);
  });
});

describe('into Ready without the ready conditions', () => {
  const SPECIFY = { modules: { specify: true } };

  test('with the Specify module on, a slice with no specification needs a comment', async () => {
    const { move, stageOf } = make(SPECIFY);
    const asked = await move('CLAIM-20', { toStage: 'ready' });
    expect(asked.status).toBe(409);
    expect(asked.body.error).toBe('comment_needed');
    expect(asked.body.gates).toEqual([
      {
        id: 'ready-conditions',
        name: 'Ready conditions',
        reason: 'This slice has no specification, so none of its ready conditions is met.',
      },
    ]);
    expect(await stageOf('CLAIM-20')).toBe('committed');
    const done = await move('CLAIM-20', { toStage: 'ready', comment: WHY, gates: ['ready-conditions'] });
    expect(done.status).toBe(200);
    expect(await stageOf('CLAIM-20')).toBe('ready');
  });

  test('with the module off the gate does not exist, and nothing is said', async () => {
    const { move, comments, log } = make();
    const done = await move('CLAIM-20', { toStage: 'ready' });
    expect(done.status).toBe(200);
    expect(done.body.beside ?? []).toEqual([]);
    expect(comments('CLAIM-20')).toEqual([]);
    expect(await log('CLAIM-20')).toEqual([]);
  });
});

describe('the flow', () => {
  const BOTH = { modules: { specify: true }, board: { countBy: 'slice', limits: { ready: 1 } } };

  test('every gate broken is named; answering one of two asks again, showing the other', async () => {
    const { move, stageOf } = make(BOTH);
    const asked = await move('CLAIM-20', { toStage: 'ready' });
    expect(asked.body.gates.map((gate: Body) => gate.id).sort()).toEqual([
      'column-limit',
      'ready-conditions',
    ]);
    // The request answers only one of them: the other is new to it, so it is asked again.
    const again = await move('CLAIM-20', { toStage: 'ready', comment: WHY, gates: ['column-limit'] });
    expect(again.status).toBe(409);
    expect(again.body.error).toBe('comment_needed');
    expect(again.body.gates.map((gate: Body) => gate.id)).toContain('ready-conditions');
    expect(await stageOf('CLAIM-20')).toBe('committed');
    const done = await move('CLAIM-20', {
      toStage: 'ready',
      comment: WHY,
      gates: ['column-limit', 'ready-conditions'],
    });
    expect(done.status).toBe(200);
  });

  test('fewer gates broken than were answered: the move goes ahead, and only what was broken is written', async () => {
    const { move, comments, log } = make();
    const done = await move('CLAIM-2', {
      toStage: 'in-build',
      comment: WHY,
      gates: ['column-limit', 'ready-conditions'],
    });
    expect(done.status).toBe(200);
    expect(comments('CLAIM-2')[0]).not.toContain('Ready conditions');
    expect((await log('CLAIM-2')).map((entry) => entry.what.slice(0, 28))).toEqual([
      'Gate comment [column-limit] ',
    ]);
  });

  test('a comment sent where no gate is broken changes nothing about the move, and is not written', async () => {
    const { move, comments, log } = make({
      board: { countBy: 'slice', limits: { ready: null, 'in-build': 50 } },
    });
    const done = await move('CLAIM-2', { toStage: 'in-build', comment: WHY, gates: ['column-limit'] });
    expect(done.status).toBe(200);
    expect(comments('CLAIM-2')).toEqual([]);
    expect(await log('CLAIM-2')).toEqual([]);
  });

  test('a body that is not what a move takes is refused as before', async () => {
    const { move } = make();
    expect((await move('CLAIM-2', { toStage: 'in-build', comment: 'x'.repeat(1001) })).status).toBe(400);
    expect((await move('CLAIM-2', { toStage: 'in-build', gates: ['Not An Id'] })).status).toBe(400);
    expect((await move('CLAIM-2', { toStage: 'in-build', refuse: true })).status).toBe(400);
  });

  test('a slice of several tickets: one confirmation answers the list and the gates together', async () => {
    const { move, stageOf, comments, log } = make({ tracker: { groupedSlice: true } });
    const asked = await move('CLAIM-30', { toStage: 'in-build' });
    // One answer carries both: the tickets to confirm, and the gate to answer.
    expect(asked.status).toBe(409);
    expect(asked.body.error).toBe('confirm_group');
    expect(asked.body.members.length).toBeGreaterThan(1);
    expect(asked.body.plan).toMatch(/^[a-f0-9]{64}$/);
    expect(asked.body.gates.map((gate: Body) => gate.id)).toEqual(['column-limit']);
    const confirmMembers = asked.body.members.map((member: Body) => member.key);
    // The list confirmed without the comment: still nothing moves.
    const held = await move('CLAIM-30', {
      toStage: 'in-build',
      confirmMembers,
      confirmPlan: asked.body.plan,
    });
    expect(held.status).toBe(409);
    expect(held.body.error).toBe('comment_needed');
    expect(await stageOf('CLAIM-30')).toBe('ready');
    const done = await move('CLAIM-30', {
      toStage: 'in-build',
      confirmMembers,
      confirmPlan: asked.body.plan,
      comment: WHY,
      gates: ['column-limit'],
    });
    expect(done.status).toBe(200);
    expect(await stageOf('CLAIM-30')).toBe('in-build');
    // Once, on the slice's own ticket, and on none of its other stories.
    expect(comments('CLAIM-30')).toHaveLength(1);
    expect(comments('CLAIM-31')).toEqual([]);
    expect(comments('CLAIM-32')).toEqual([]);
    expect(await log('CLAIM-30')).toHaveLength(1);
  });
});

describe('never prevented', () => {
  test('for each gate there is, a move that breaks it goes ahead with a comment', async () => {
    const broken: Record<string, { over: Parameters<typeof make>[0]; key: string; to: string }> = {
      'ready-conditions': {
        over: { modules: { specify: true }, board: { limits: { ready: null } } },
        key: 'CLAIM-20',
        to: 'ready',
      },
      'column-limit': { over: {}, key: 'CLAIM-2', to: 'in-build' },
    };
    // Every gate in the registry is tried: a gate added later has to be added here.
    expect(Object.keys(broken).sort()).toEqual(GATES.map((gate) => gate.id).sort());
    for (const gate of GATES) {
      const { over, key, to } = broken[gate.id] as (typeof broken)[string];
      const { move, stageOf } = make(over);
      const asked = await move(key, { toStage: to });
      expect(asked.body.gates.map((held: Body) => held.id)).toEqual([gate.id]);
      const done = await move(key, { toStage: to, comment: 'because', gates: [gate.id] });
      expect(done.status).toBe(200);
      expect(await stageOf(key)).toBe(to);
    }
  });

  test('a gate has no way to refuse, and no setting names a gate', () => {
    for (const gate of GATES) {
      // All a gate can do is say whether it guards a move and, if so, why the move breaks it.
      expect(Object.keys(gate).sort()).toEqual(['broken', 'guards', 'id', 'name']);
    }
    const base = {
      modules: { plan: false, review: false, boardSummary: true },
      tracker: { kind: 'memory', moves: { enabled: true, useConfiguredAccount: true } },
      identity: local,
      demo: true,
    };
    expect(RangefinderConfigSchema.safeParse(base).success).toBe(true);
    for (const over of [
      { gates: { refuse: true } },
      { gates: { 'column-limit': 'refuse' } },
      { tracker: { ...base.tracker, moves: { ...base.tracker.moves, gates: 'refuse' } } },
      { tracker: { ...base.tracker, moves: { ...base.tracker.moves, refuseOverLimit: true } } },
      { board: { enforceLimits: true } },
      { modules: { ...base.modules, gates: true } },
    ]) {
      expect(RangefinderConfigSchema.safeParse({ ...base, ...over }).success).toBe(false);
    }
  });

  test('with tracker.moves off there are no moves at all, and the walk says nothing of gates', async () => {
    const { app } = make({ modules: { specify: true }, tracker: { moves: { enabled: false } } });
    const res = await app.request('/api/issues/CLAIM-2/move', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ toStage: 'in-build', comment: WHY, gates: ['column-limit'] }),
    });
    expect(res.status).toBe(404);
    const board = await (await app.request('/api/board')).json();
    expect(board.gates).toBeUndefined();
  });
});

describe('what is written, and in which order', () => {
  test('a move that is not made writes no comment and no gate-log line', async () => {
    const { move, comments, log } = make({}, (moves) =>
      Object.assign(Object.create(moves) as TrackerMoves, {
        moveToStage: async (key: string, to: Parameters<TrackerMoves['moveToStage']>[1]) => {
          if (to.hold === true) throw new MoveRefusedError('comment_needed');
          void key;
          throw new MoveRefusedError('workflow_refused');
        },
      }),
    );
    const refused = await move('CLAIM-2', { toStage: 'in-build', comment: WHY, gates: ['column-limit'] });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('workflow_refused');
    expect(comments('CLAIM-2')).toEqual([]);
    expect(await log('CLAIM-2')).toEqual([]);
  });

  test('the move is made first: when the comment then cannot be written, the move stands, it is said plainly, and the gate-log line is still written', async () => {
    const calls: string[] = [];
    const { move, stageOf, log } = make({}, (moves) =>
      Object.assign(Object.create(moves) as TrackerMoves, {
        moveToStage: async (...args: Parameters<TrackerMoves['moveToStage']>) => {
          const done = await moves.moveToStage(...args);
          calls.push('move');
          return done;
        },
        addComment: async () => {
          calls.push('comment');
          throw new PortUnavailableError('tracker', new Error('Jira answered 503'));
        },
      }),
    );
    const done = await move('CLAIM-2', { toStage: 'in-build', comment: WHY, gates: ['column-limit'] });
    expect(done.status).toBe(200);
    expect(calls).toEqual(['move', 'comment']);
    expect(await stageOf('CLAIM-2')).toBe('in-build');
    expect(done.body.beside).toEqual([
      'The move was made, but your comment could not be written on CLAIM-2 (Jira answered 503). Add it to the ticket in Jira.',
    ]);
    const entries = await log('CLAIM-2');
    expect(entries).toHaveLength(1);
    expect(entries[0]?.what).toContain(`Comment: ${WHY}`);
  });

  test('the comment is never written before the move, and a move is made once', async () => {
    const calls: string[] = [];
    const { move } = make({}, (moves) =>
      Object.assign(Object.create(moves) as TrackerMoves, {
        moveToStage: async (...args: Parameters<TrackerMoves['moveToStage']>) => {
          calls.push(args[1].hold === true ? 'held' : 'move');
          return moves.moveToStage(...args);
        },
        addComment: async (...args: Parameters<TrackerMoves['addComment']>) => {
          calls.push('comment');
          return moves.addComment(...args);
        },
      }),
    );
    await move('CLAIM-2', { toStage: 'in-build' });
    await move('CLAIM-2', { toStage: 'in-build', comment: WHY, gates: ['column-limit'] });
    expect(calls).toEqual(['held', 'move', 'comment']);
  });
});

describe('the walk points out what was moved in Jira itself', () => {
  test('a slice sitting in Ready without its ready conditions, and one in a column over its limit, with no comment recorded', async () => {
    const { get, move } = make({
      modules: { specify: true },
      board: { countBy: 'slice', limits: { ready: 1, 'in-build': null } },
    });
    const board = (await get('/api/board')).body;
    const sitting: Body[] = board.gates.sitting;
    // CLAIM-2 sits in Ready with no specification, and Ready is over its limit of one.
    expect(
      sitting
        .filter((one) => one.key === 'CLAIM-2')
        .map((one) => one.gate.id)
        .sort(),
    ).toEqual(['column-limit', 'ready-conditions']);
    const limit = sitting.find((one) => one.key === 'CLAIM-2' && one.gate.id === 'column-limit');
    expect(limit.gate.reason).toMatch(
      /^Ready holds \d+ of 1 slices( and defects)?: over the limit the team set\.$/,
    );
    expect(limit).toMatchObject({ stage: 'ready' });
    expect(JSON.stringify(board.gates)).not.toMatch(/Local Person/);
    // A slice moved there through Rangefinder with a comment is not pointed out for the gates it answered.
    const done = await move('CLAIM-20', {
      toStage: 'ready',
      comment: WHY,
      gates: ['column-limit', 'ready-conditions'],
    });
    expect(done.status).toBe(200);
    const after: Body[] = (await get('/api/board')).body.gates.sitting;
    expect(after.some((one) => one.key === 'CLAIM-20')).toBe(false);
    expect(after.some((one) => one.key === 'CLAIM-2')).toBe(true);
  });

  test('with nothing sitting past a gate it is there and empty', async () => {
    const { get } = make({ board: { limits: { ready: null, 'in-build': null, 'in-testing': null } } });
    expect((await get('/api/board')).body.gates).toEqual({ sitting: [], more: 0, notLookedAt: 0 });
  });
});

describe('the report', () => {
  test('counts gate comments by week and by gate for a team, and names nobody', async () => {
    const { get, move } = make({ modules: { specify: true, reporting: true }, board: FULL_BUILD });
    await move('CLAIM-2', { toStage: 'in-build', comment: WHY, gates: ['column-limit'] });
    await move('CLAIM-20', { toStage: 'ready', comment: WHY, gates: ['ready-conditions'] });
    const said = await get('/api/reporting/gates');
    expect(said.status).toBe(200);
    expect(said.body.gates).toEqual([
      { id: 'ready-conditions', name: 'Ready conditions' },
      { id: 'column-limit', name: 'Column limit' },
    ]);
    const total: Record<string, number> = {};
    for (const week of said.body.weeks) {
      for (const [gate, count] of Object.entries(week.counts))
        total[gate] = (total[gate] ?? 0) + (count as number);
    }
    expect(total).toEqual({ 'column-limit': 1, 'ready-conditions': 1 });
    expect(said.body.weeks.length).toBeGreaterThanOrEqual(6);
    // Never per person: no name, and no field for one.
    expect(JSON.stringify(said.body)).not.toMatch(/Local Person|me@example\.com/);
    expect(Object.keys(said.body).sort()).toEqual([
      'gates',
      'generatedAt',
      'notes',
      'slicesRead',
      'team',
      'weeks',
    ]);
    for (const week of said.body.weeks) expect(Object.keys(week).sort()).toEqual(['counts', 'week']);
    // Another team's count holds none of them.
    const other = await get(`/api/reporting/gates?team=${encodeURIComponent('No Such Team')}`);
    expect(other.body.weeks.every((week: Body) => Object.keys(week.counts).length === 0)).toBe(true);
  });

  test('with the reporting module off the route is not there', async () => {
    const { get } = make();
    expect((await get('/api/reporting/gates')).status).toBe(404);
  });
});

describe('the sample data, to try both gates on', () => {
  const GATES_DEMO = fileURLToPath(new URL('../../../config/demo.gates.yaml', import.meta.url));

  test('config/demo.gates.yaml has a column at its limit and a slice that is not ready, and each asks for a comment', async () => {
    const live = composeLive(loadConfig(GATES_DEMO), {});
    const app = createApp(live.deps(), { live });
    const columns = await (await app.request('/api/board/columns')).json();
    expect(columns.columns.find((column: Body) => column.stage === 'in-build')).toMatchObject({
      state: 'at',
    });
    const move = async (key: string, body: unknown) => {
      const res = await app.request(`/api/issues/${key}/move`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Body };
    };
    const limit = await move('CLAIM-2', { toStage: 'in-build' });
    expect(limit.body.gates.map((gate: Body) => gate.id)).toEqual(['column-limit']);
    const ready = await move('CLAIM-20', { toStage: 'ready' });
    expect(ready.body.gates.map((gate: Body) => gate.id)).toEqual(['ready-conditions']);
    // And neither is stopped: with a comment each goes ahead.
    expect(
      (await move('CLAIM-2', { toStage: 'in-build', comment: 'ok', gates: ['column-limit'] })).status,
    ).toBe(200);
    expect(
      (await move('CLAIM-20', { toStage: 'ready', comment: 'ok', gates: ['ready-conditions'] })).status,
    ).toBe(200);
  });
});
