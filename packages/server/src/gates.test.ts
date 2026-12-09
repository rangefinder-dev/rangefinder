import { fileURLToPath } from 'node:url';
import { type InMemoryTrackerMoves, storeOf } from '@rangefinder-dev/adapter-memory';
import { composeLive, type Live, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { MOVE_PHRASES, type Slice } from '@rangefinder-dev/core';
import {
  MoveRefusedError,
  NoteNotKeptError,
  PortUnavailableError,
  type TrackerMoves,
} from '@rangefinder-dev/ports';
import { readGateAnswers } from '@rangefinder-dev/release';
import { describe, expect, test, vi } from 'vitest';
import { createApp } from './app.js';
import { readGateLog, readSliceGateLog } from './gate-log.js';
import { brokenGates, GATES, type GateReading, gatesGuarding } from './gates.js';
import { Moves } from './moves.js';

const JSON_HEADERS = { 'content-type': 'application/json' };
const local = { kind: 'local', user: { id: 'u', name: 'Local Person', email: 'me@example.com' } };
// biome-ignore lint/suspicious/noExplicitAny: a response body as it arrived; each test says what it expects of it
type Body = any;

/** In build is full (one slice is in it, and the limit is one); Ready has no limit unless a test gives one. */
const FULL_BUILD = { countBy: 'slice', limits: { ready: null, 'in-build': 1 } };

function make(
  over: {
    modules?: Record<string, boolean>;
    board?: unknown;
    tracker?: Record<string, unknown>;
    /** A clock that stands still. */
    clock?: Date;
  } = {},
  wrap: (moves: TrackerMoves) => TrackerMoves = (moves) => moves,
) {
  const config = RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true, ...over.modules },
    tracker: { kind: 'memory', moves: { enabled: true, useConfiguredAccount: true }, ...over.tracker },
    identity: local,
    demo: true,
    // The right-size question at the pull has tests of its own, at the end: off unless a test asks for it.
    board: { askRightSize: false, ...((over.board ?? FULL_BUILD) as object) },
    ...(over.modules?.reporting ? { reporting: { weeks: 6 } } : {}),
  });
  // A clock that stands still is the sample's clock too: what it seeds is dated from it.
  const fixed = over.clock;
  const composed = composeLive(config, {}, fixed ? { now: () => fixed.getTime() } : {});
  const first = composed.deps();
  // A test's stand-in is made over the real adapter: what it does not replace is the real one's.
  const real = first.trackerMoves;
  const bound = real
    ? (Object.assign(Object.create(null) as object, {
        tokenCredential: real.tokenCredential.bind(real),
        whoAmI: real.whoAmI.bind(real),
        moveToStage: real.moveToStage.bind(real),
        rank: real.rank.bind(real),
        priorities: real.priorities.bind(real),
        setPriority: real.setPriority.bind(real),
        addComment: real.addComment.bind(real),
        addGateNote: real.addGateNote.bind(real),
      }) as TrackerMoves)
    : null;
  const moves = bound ? wrap(bound) : null;
  const at = over.clock;
  const live: Live = {
    ...composed,
    deps: () => ({
      ...composed.deps(),
      trackerMoves: moves,
      ...(at ? { clock: { now: () => at } } : {}),
    }),
  };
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
  const log = (key: string) => readSliceGateLog(live.deps(), key);
  const claim = async (key: string, body: unknown): Promise<{ status: number; body: Body }> => {
    const res = await app.request(`/api/slices/${key}/claim`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  return { app, live, move, claim, get, stageOf, comments, log };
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
      /^In build already holds \d+ of 1 slices( and defects)?\. That is the limit the team set\. An urgent defect may go past it, one at a time\.$/,
    );
    expect(await stageOf('CLAIM-2')).toBe('planning');
    expect(comments('CLAIM-2')).toEqual([]);
    expect(await log('CLAIM-2')).toEqual([]);
  });

  test('a limit nobody set is called the suggested limit', async () => {
    // No limit given for In testing: the book's suggestion is in force. OPS-7 has no team, so it
    // is held against the count for every team together, and three are in testing against a suggested two.
    const { move } = make({ board: { countBy: 'slice' }, tracker: { groupedSlice: true } });
    const asked = await move('OPS-7', { toStage: 'in-testing' });
    expect(asked.status).toBe(409);
    expect(asked.body.gates[0].reason).toMatch(
      /^In testing already holds 3 of 2 slices( and defects)?\. That is the suggested limit\. An urgent defect may go past it, one at a time\.$/,
    );
  });

  test('a comment that is empty or only white space does not count', async () => {
    const { move, stageOf } = make();
    for (const comment of ['', '   ', '\n\t ']) {
      const asked = await move('CLAIM-2', { toStage: 'in-build', comment, gates: ['column-limit'] });
      expect(asked.status).toBe(409);
      expect(asked.body.error).toBe('comment_needed');
    }
    expect(await stageOf('CLAIM-2')).toBe('planning');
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
    // Who is the tracker's to say: here the one account the sample data has.
    expect(entries[0]?.by).toBe('the sample data');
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

describe('the slice limit, per team: claimedLimit is read as a team’s own limit', () => {
  // The column limits lifted: only the team's own slice limit speaks.
  const lifted = { countBy: 'slice', limits: { ready: null, 'in-build': null } };
  const REASON = (team: string, limit: number) =>
    new RegExp(
      `^The team ${team} already has \\d+ slices? from Specifying to In testing\\. The team’s slice limit is ${limit}: this would be one more\\.$`,
    );

  test('a slice claimed by a team already at its limit is asked, and the reason names the team and its limit; a comment lets it go ahead', async () => {
    const { move, stageOf } = make({ board: { ...lifted, claimedLimit: { claims: 2 } } });
    // CLAIM-20 is Committed: it has not been claimed, and the move would claim it.
    const asked = await move('CLAIM-20', { toStage: 'specifying', rightSize: 'yes' });
    expect(asked.status).toBe(409);
    expect(asked.body.gates.map((held: Body) => held.id)).toEqual(['two-active-slices']);
    expect(asked.body.gates[0].reason).toMatch(REASON('claims', 2));
    expect(await stageOf('CLAIM-20')).toBe('committed');
    const done = await move('CLAIM-20', {
      toStage: 'specifying',
      rightSize: 'yes',
      comment: WHY,
      gates: ['two-active-slices'],
    });
    expect(done.status).toBe(200);
    expect(await stageOf('CLAIM-20')).toBe('specifying');
  });

  /**
   * The slices of a claim, set by hand: CLAIM-20 to be claimed, and each team's slices in flight.
   * Seeded in the store itself, so the sample's teams and counts are not what a test depends on.
   */
  const seedTeams = (
    h: ReturnType<typeof make>,
    claimedBy: string | null,
    inFlight: Record<string, number>,
  ) => {
    const seed = storeOf(h.live.deps().tracker)?.seed;
    const target = seed?.slices.find((held) => held.key === 'CLAIM-20');
    const template = seed?.slices.find((held) => held.key === 'CLAIM-2');
    if (!seed || !target || !template) throw new Error('the sample has no CLAIM-20 or CLAIM-2');
    target.owningTeam = claimedBy;
    seed.slices = [
      target,
      ...Object.entries(inFlight).flatMap(([team, many]) =>
        Array.from({ length: many }, (_, index) => ({
          ...template,
          key: `HELD-${team.toUpperCase()}-${index}`,
          stage: 'in-build' as const,
          owningTeam: team,
        })),
      ),
    ];
  };

  test('a team at its limit is asked at a claim, though the slice claimed has no team yet', async () => {
    const h = make({ board: { ...lifted, claimedLimit: { claims: 2, sales: 1 } } });
    // sales has one in flight (its limit is 1); claims has none. Nobody owns CLAIM-20.
    seedTeams(h, null, { sales: 1 });
    const asked = await h.claim('CLAIM-20', { team: 'sales', rightSize: 'yes' });
    expect(asked.status).toBe(409);
    expect(asked.body.gates.map((held: Body) => held.id)).toEqual(['two-active-slices']);
    expect(asked.body.gates[0].reason).toMatch(REASON('sales', 1));
    // Claimed for claims, which has room, the same slice is not asked.
    const roomy = await h.claim('CLAIM-20', { team: 'claims', rightSize: 'yes' });
    expect(roomy.body.gates ?? []).toEqual([]);
    expect(roomy.status).toBe(200);
  });

  test('a slice owned by one team and claimed for another counts the team it is claimed for', async () => {
    const { live } = make({ board: { ...lifted, claimedLimit: { claims: 2, sales: 1 } } });
    const deps = live.deps();
    const slice = await deps.tracker.getSlice('CLAIM-20');
    if (!slice) throw new Error('no CLAIM-20');
    // The slice names claims (which has room); sales is claiming it, and is at its limit of 1.
    const owned = { ...slice, owningTeam: 'claims', stage: 'committed' as const };
    const inFlight = (team: string, key: string) => ({
      ...slice,
      key,
      owningTeam: team,
      stage: 'in-build' as const,
    });
    const reading: GateReading = {
      board: async () => {
        throw new Error('the board is not read by this gate');
      },
      slices: async () => [inFlight('sales', 'HELD-1')],
    };
    const claim = { slice: owned, stage: 'specifying' as const, team: 'sales', sitting: false };
    const asked = await brokenGates(deps, claim, reading);
    expect(asked.map((held) => held.id)).toEqual(['two-active-slices']);
    expect(asked[0]?.reason).toMatch(REASON('sales', 1));
    // Claimed for claims, which has none in flight, the same slice is not asked.
    expect(await brokenGates(deps, { ...claim, team: 'claims' }, reading)).toEqual([]);
  });

  test('a team written in another case is the same team when its slices are counted', async () => {
    const h = make({ board: { ...lifted, claimedLimit: { claims: 2, sales: 1 } } });
    seedTeams(h, null, { Sales: 1 });
    const asked = await h.claim('CLAIM-20', { team: 'sales', rightSize: 'yes' });
    expect(asked.body.gates.map((held: Body) => held.id)).toEqual(['two-active-slices']);
  });

  test('the retired activeSlicesLimit and the one number sliceLimit are read too, and a team’s own entry wins', async () => {
    const retired = make({ board: { ...lifted, activeSlicesLimit: 1 } });
    const asked = await retired.move('CLAIM-20', { toStage: 'specifying', rightSize: 'yes' });
    expect(asked.body.gates.map((held: Body) => held.id)).toEqual(['two-active-slices']);
    expect(asked.body.gates[0].reason).toMatch(REASON('claims', 1));
    const own = make({ board: { ...lifted, sliceLimit: 1, claimedLimit: { claims: 2 } } });
    expect(
      (await own.move('CLAIM-20', { toStage: 'specifying', rightSize: 'yes' })).body.gates[0].reason,
    ).toMatch(REASON('claims', 2));
  });

  test('a team under its limit is asked nothing, and with the limit lifted (null) nobody is', async () => {
    const roomy = make({ board: { ...lifted, claimedLimit: { claims: 2, sales: 2 } } });
    seedTeams(roomy, null, { sales: 1, claims: 2 });
    // sales has one of two; claims is full but is not the team claiming.
    const one = await roomy.claim('CLAIM-20', { team: 'sales', rightSize: 'yes' });
    expect(one.status).toBe(200);
    expect(one.body.gates ?? []).toEqual([]);
    const off = make({ board: { ...lifted, sliceLimit: null, claimedLimit: {} } });
    const asked = await off.move('CLAIM-20', { toStage: 'specifying', rightSize: 'yes' });
    expect((asked.body.gates ?? []).map((held: Body) => held.id)).not.toContain('two-active-slices');
  });

  test('a move between stages after the claim adds nothing, and is not asked', async () => {
    const { move } = make({ board: { ...lifted, claimedLimit: { claims: 1 } } });
    expect((await move('CLAIM-2', { toStage: 'in-build' })).status).toBe(200);
  });

  test('a slice found sitting in a column is never asked the slice limit: the advice points the team out', async () => {
    const { live } = make({ board: { ...lifted, claimedLimit: { claims: 2 } } });
    const deps = live.deps();
    const slice = await deps.tracker.getSlice('CLAIM-1');
    if (!slice) throw new Error('no CLAIM-1');
    const reading: GateReading = {
      board: async () => {
        throw new Error('not read');
      },
      slices: async () =>
        Array.from({ length: 3 }, (_, i) => ({
          ...slice,
          key: `CLAIM-${100 + i}`,
          stage: 'in-build' as const,
        })),
    };
    const at = { slice, stage: 'specifying' as const, team: null, sitting: true };
    expect(await brokenGates(deps, at, reading)).toEqual([]);
  });
});

describe('one in, one out on Committed', () => {
  // Every column limit lifted, so that only the gate under test speaks.
  const open = { countBy: 'slice', limits: { ready: null, 'in-build': null } };

  test('a slice moved into Committed while Committed holds slices is asked what it displaces, or which date or cost moves', async () => {
    const { move, stageOf, comments } = make({ board: open });
    const asked = await move('RENEW-4', { toStage: 'committed' });
    expect(asked.status).toBe(409);
    expect(asked.body.error).toBe('comment_needed');
    expect(asked.body.gates.map((held: Body) => held.id)).toEqual(['committed-one-in-one-out']);
    expect(asked.body.gates[0].name).toBe('One in, one out on Committed');
    expect(asked.body.gates[0].reason).toMatch(
      /^Committed already holds \d+ slices?\. Nothing is added to what is promised without something taken out, or a date or cost moving\.$/,
    );
    expect(await stageOf('RENEW-4')).toBe('proposed');
    expect(comments('RENEW-4')).toEqual([]);
  });

  test('with a comment the move goes ahead, and the comment is kept like any gate comment', async () => {
    const { move, stageOf, comments, log } = make({ board: open });
    const done = await move('RENEW-4', {
      toStage: 'committed',
      comment: 'It takes the place of CLAIM-20, which waits.',
      gates: ['committed-one-in-one-out'],
    });
    expect(done.status).toBe(200);
    expect(await stageOf('RENEW-4')).toBe('committed');
    expect(comments('RENEW-4')[0]).toContain('One in, one out on Committed');
    expect(comments('RENEW-4')[0]).toContain('It takes the place of CLAIM-20, which waits.');
    const entries = await log('RENEW-4');
    expect(entries[0]?.what).toMatch(/^Gate comment \[committed-one-in-one-out\] on the move to Committed:/);
  });

  test('a blank comment does not count', async () => {
    const { move, stageOf } = make({ board: open });
    const asked = await move('RENEW-4', {
      toStage: 'committed',
      comment: '  ',
      gates: ['committed-one-in-one-out'],
    });
    expect(asked.status).toBe(409);
    expect(await stageOf('RENEW-4')).toBe('proposed');
  });

  test('a slice moved into Committed when nothing is in it asks nothing, and the slice itself is not counted', async () => {
    const { live } = make({ board: open });
    const deps = live.deps();
    const slice = await deps.tracker.getSlice('RENEW-4');
    if (!slice) throw new Error('no RENEW-4');
    const only = (kept: readonly Slice[]): GateReading => ({
      board: async () => {
        throw new Error('the board is not read by this gate');
      },
      slices: async () => kept,
    });
    const move = { slice, stage: 'committed' as const, team: null, sitting: false };
    // Nothing held, or only the slice itself: nothing is displaced.
    expect(await brokenGates(deps, move, only([]))).toEqual([]);
    expect(await brokenGates(deps, move, only([{ ...slice, stage: 'committed' }]))).toEqual([]);
    // One other slice held: asked, and the sentence says one slice.
    const other = { ...slice, key: 'OTHER-1', stage: 'committed' as const };
    const asked = await brokenGates(deps, move, only([other]));
    expect(asked.map((held) => held.reason)).toEqual([
      'Committed already holds 1 slice. Nothing is added to what is promised without something taken out, or a date or cost moving.',
    ]);
    // A slice found sitting there is not asked: the gate is of the move.
    expect(await brokenGates(deps, { ...move, sitting: true }, only([other]))).toEqual([]);
  });

  test('when the slices on the board cannot be read, the gate asks for the comment and says it could not be checked, and never lets the move pass unasked', async () => {
    const { live } = make({ board: open });
    const deps = live.deps();
    const slice = await deps.tracker.getSlice('RENEW-4');
    if (!slice) throw new Error('no RENEW-4');
    const unreadable: GateReading = {
      board: async () => {
        throw new PortUnavailableError('tracker', new Error('Jira answered 503'));
      },
      slices: async () => {
        throw new PortUnavailableError('tracker', new Error('Jira answered 503'));
      },
    };
    const asked = await brokenGates(
      deps,
      { slice, stage: 'committed', team: null, sitting: false },
      unreadable,
    );
    expect(asked).toEqual([
      {
        id: 'committed-one-in-one-out',
        name: 'One in, one out on Committed',
        reason: 'One in, one out on Committed could not be checked just now: the tracker could not be read.',
      },
    ]);
  });

  test('a slice that has been claimed is no longer in Committed: moved back to it, it is asked like any other', async () => {
    // CLAIM-2 is at Planning, which is claimed, so Committed does not hold it; CLAIM-20 is in Committed.
    const { move } = make({ board: open });
    const asked = await move('CLAIM-2', { toStage: 'committed' });
    expect((asked.body.gates ?? []).map((held: Body) => held.id)).toEqual(['committed-one-in-one-out']);
  });

  test('a spike or enabling work is not asked: the gate is for slices', async () => {
    const { move } = make({ board: open });
    const asked = await move('CLAIM-15', { toStage: 'committed' });
    expect((asked.body.gates ?? []).map((held: Body) => held.id)).not.toContain('committed-one-in-one-out');
  });
});

describe('the gates after the stage model changed', () => {
  test('every gate keeps its id', () => {
    expect(GATES.map((gate) => gate.id).sort()).toEqual(
      [
        'column-limit',
        'committed-one-in-one-out',
        'expectation-before-on',
        'handoff-unready',
        'health-signals-before-release',
        'incident-leaves-something',
        'learn-decision',
        'ready-conditions',
        'too-big',
        'two-active-slices',
      ].sort(),
    );
  });

  test('the ready conditions are asked on the move into Planning, and into the name it had, Ready', () => {
    const config = RangefinderConfigSchema.parse({
      modules: { plan: false, review: false, boardSummary: true, specify: true },
      tracker: { kind: 'memory' },
      identity: local,
    });
    const ids = (stage: Parameters<typeof gatesGuarding>[1]) =>
      gatesGuarding(config, stage)
        .map((gate) => gate.id)
        .filter((id) => id === 'ready-conditions');
    expect(ids('planning')).toEqual(['ready-conditions']);
    expect(ids('ready')).toEqual(['ready-conditions']);
    for (const stage of ['committed', 'specifying', 'in-build', 'in-testing', 'proved'] as const) {
      expect(ids(stage)).toEqual([]);
    }
  });

  test('a move to the old name, Ready, is a move to Planning and is asked the same gate', async () => {
    const { move, stageOf } = make({ modules: { specify: true }, board: { limits: { ready: null } } });
    const asked = await move('CLAIM-20', { toStage: 'ready' });
    expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
    expect(asked.body.gates.map((held: Body) => held.id)).toEqual(['ready-conditions']);
    const done = await move('CLAIM-20', { toStage: 'ready', comment: WHY, gates: ['ready-conditions'] });
    expect(done.status).toBe(200);
    expect(await stageOf('CLAIM-20')).toBe('planning');
  });

  test('the limit set for Ready is the limit of Planning: a move into it at the limit asks, by the same gate', async () => {
    const { move, stageOf } = make({ board: { countBy: 'slice', limits: { ready: 1, 'in-build': null } } });
    const asked = await move('CLAIM-20', { toStage: 'planning' });
    expect(asked.body.gates.map((held: Body) => held.id)).toEqual(['column-limit']);
    expect(asked.body.gates[0].reason).toMatch(
      /^Planning already holds \d+ of 1 slices( and defects)?\. That is the limit the team set\. An urgent defect may go past it, one at a time\.$/,
    );
    expect(await stageOf('CLAIM-20')).toBe('committed');
  });
});

describe('into Ready without the ready conditions', () => {
  const SPECIFY = { modules: { specify: true } };

  test('with the Specify module on, a slice with no specification needs a comment', async () => {
    const { move, stageOf } = make(SPECIFY);
    const asked = await move('CLAIM-20', { toStage: 'planning' });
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
    const done = await move('CLAIM-20', { toStage: 'planning', comment: WHY, gates: ['ready-conditions'] });
    expect(done.status).toBe(200);
    expect(await stageOf('CLAIM-20')).toBe('planning');
  });

  /** A specification on CLAIM-20 that meets the book's five conditions, with or without a why. */
  const SHAPED = [
    { type: 'set-link', what: 'design', url: 'https://design.example/claim-20' },
    { type: 'none-needed', what: 'solution-design', why: 'It reuses the upload service as it is.' },
  ];
  const shape = (app: ReturnType<typeof make>['app'], act: unknown) =>
    app.request('/api/slices/CLAIM-20/shape', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(act),
    });
  const specified = async (app: ReturnType<typeof make>['app'], why: string | null, shaped = true) => {
    const path = '/api/slices/CLAIM-20/specify';
    const acts = [
      { type: 'start-session', business: 'Ana', technical: 'Ben', testing: 'Cy' },
      { type: 'add-example', title: 'One', given: 'a claim', when: 'it is sent', then: 'it is listed' },
      { type: 'add-out-of-scope', text: 'Refunds', ...(why === null ? {} : { why }) },
      { type: 'end-session' },
      { type: 'declare-scenarios' },
    ];
    for (const operation of acts) {
      const { revision } = await (await app.request(path)).json();
      const res = await app.request(path, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ revision, operation }),
      });
      expect(res.status, JSON.stringify(operation)).toBe(200);
    }
    // And shaped, unless the test is about the shape: a design linked, and a line on why no solution design is needed.
    if (shaped) {
      for (const act of SHAPED) expect((await shape(app, act)).status, JSON.stringify(act)).toBe(200);
    }
    const page = await (await app.request(path)).json();
    return (page.conditions as Body[]).filter((one) => !one.met).map((one) => one.id);
  };
  const WRITES = SPECIFY;

  test('a slice that is specified and not shaped is asked for a comment: ready means shaped and specified', async () => {
    const { app, move, stageOf } = make(WRITES);
    expect(await specified(app, 'They need the payments slice first.', false)).toEqual([
      'design',
      'solution-design',
    ]);
    const asked = await move('CLAIM-20', { toStage: 'planning' });
    expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
    expect(asked.body.gates).toEqual([
      {
        id: 'ready-conditions',
        name: 'Ready conditions',
        reason:
          'No design is linked, and nothing says why none is needed. Link the design, or say in a line why this slice needs none, and 1 other ready condition is not met.',
      },
    ]);
    expect(await stageOf('CLAIM-20')).toBe('committed');
    // A slice with no user interface says so in a line, and that meets "has a design".
    expect(
      (await shape(app, { type: 'none-needed', what: 'design', why: 'No user interface.' })).status,
    ).toBe(200);
    const again = await move('CLAIM-20', { toStage: 'planning' });
    expect(again.body.gates[0].reason).toBe(
      'No solution design is linked, and nothing says why none is needed. Link the solution design, or say in a line why this slice needs none.',
    );
    expect((await shape(app, SHAPED[1])).status).toBe(200);
    expect((await move('CLAIM-20', { toStage: 'planning' })).status).toBe(200);
    expect(await stageOf('CLAIM-20')).toBe('planning');
  });

  test('a slice whose specification fails only "says why" is asked for a comment like any other, and then moves', async () => {
    const { app, move, stageOf } = make(WRITES);
    expect(await specified(app, null)).toEqual(['why']);
    const asked = await move('CLAIM-20', { toStage: 'planning' });
    expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
    expect(asked.body.gates).toEqual([
      {
        id: 'ready-conditions',
        name: 'Ready conditions',
        reason:
          'No example and no out-of-scope line says why it is there. Write down the rule, the risk, the cost or the number that at least one of them serves.',
      },
    ]);
    expect(await stageOf('CLAIM-20')).toBe('committed');
    const done = await move('CLAIM-20', { toStage: 'planning', comment: WHY, gates: ['ready-conditions'] });
    expect(done.status).toBe(200);
    expect(await stageOf('CLAIM-20')).toBe('planning');
  });

  test('with one why on one line the same slice moves into Ready with nothing asked', async () => {
    const { app, move, stageOf } = make(WRITES);
    expect(await specified(app, 'They need the payments slice first.')).toEqual([]);
    const done = await move('CLAIM-20', { toStage: 'planning' });
    expect(done.status).toBe(200);
    expect(await stageOf('CLAIM-20')).toBe('planning');
  });

  test('with the module off the gate does not exist, and nothing is said', async () => {
    const { move, comments, log } = make();
    const done = await move('CLAIM-20', { toStage: 'planning' });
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

  test('a gate that asks again does not use up the one move a person has: the same comment, answering both, then moves the slice', async () => {
    const { move, stageOf } = make({
      ...BOTH,
      tracker: { moves: { enabled: true, useConfiguredAccount: true, perMinute: 1 } },
    });
    const again = await move('CLAIM-20', { toStage: 'ready', comment: WHY, gates: ['column-limit'] });
    expect([again.status, again.body.error]).toEqual([409, 'comment_needed']);
    const done = await move('CLAIM-20', {
      toStage: 'ready',
      comment: WHY,
      gates: ['column-limit', 'ready-conditions'],
    });
    expect(done.status).toBe(200);
    expect(await stageOf('CLAIM-20')).toBe('planning');
    // The move itself is one act, and the bound on moves still holds for the next.
    const next = await move('CLAIM-2', { toStage: 'in-review', comment: WHY });
    expect([next.status, next.body.error]).toEqual([429, 'too_many_requests']);
  });

  test("what Rangefinder's own gate log holds is read apart from people's gate comments", async () => {
    const { move, live } = make();
    await move('CLAIM-2', { toStage: 'in-build', comment: WHY, gates: ['column-limit'] });
    expect(await readGateLog(live.deps(), 'CLAIM-2')).toEqual([]);
    expect(await readSliceGateLog(live.deps(), 'CLAIM-2')).toHaveLength(1);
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
    // And the answer says so, so that nobody thinks their words were kept.
    expect(done.body.beside).toEqual([
      'No gate was broken when the move was made, so your comment was not recorded.',
    ]);
    // A comment of nothing visible was no comment: nothing is said of it.
    const { move: again } = make({ board: { countBy: 'slice', limits: { ready: null, 'in-build': 50 } } });
    expect((await again('CLAIM-2', { toStage: 'in-build', comment: ' \u3164 ' })).body.beside ?? []).toEqual(
      [],
    );
  });

  test('a comment nobody can see does not count', async () => {
    const { move, stageOf } = make();
    for (const comment of ['\u3164', '\u2800\ufe0f', '\u034f\u115f']) {
      const asked = await move('CLAIM-2', { toStage: 'in-build', comment, gates: ['column-limit'] });
      expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
    }
    expect(await stageOf('CLAIM-2')).toBe('planning');
  });

  test('a body that is not what a move takes is refused as before, and says why where it is the comment or a gate', async () => {
    const { move, stageOf } = make();
    const long = await move('CLAIM-2', {
      toStage: 'in-build',
      comment: 'x'.repeat(1001),
      gates: ['column-limit'],
    });
    expect([long.status, long.body]).toEqual([
      400,
      { error: 'bad_request', reason: 'A comment can be at most 1,000 characters: this one is 1,001.' },
    ]);
    const id = await move('CLAIM-2', { toStage: 'in-build', comment: 'ok', gates: ['Not An Id'] });
    expect([id.status, id.body]).toEqual([
      400,
      {
        error: 'bad_request',
        reason: 'A gate named in the request is not a gate id. Reload the page and make the move again.',
      },
    ]);
    const other = await move('CLAIM-2', { toStage: 'in-build', refuse: true });
    expect([other.status, other.body]).toEqual([400, { error: 'bad_request' }]);
    expect(await stageOf('CLAIM-2')).toBe('planning');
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
    expect(await stageOf('CLAIM-30')).toBe('planning');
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
    const broken: Record<
      string,
      {
        over: Parameters<typeof make>[0];
        key: string;
        to: string;
        /** What has to be so before the move, where the sample does not already make it so. */
        first?: (app: ReturnType<typeof make>['app']) => Promise<void>;
      }
    > = {
      'ready-conditions': {
        over: { modules: { specify: true }, board: { limits: { ready: null } } },
        key: 'CLAIM-20',
        to: 'planning',
      },
      'column-limit': { over: {}, key: 'CLAIM-2', to: 'in-build' },
      // The sample holds a slice in Committed: one more coming in is asked.
      'committed-one-in-one-out': {
        over: { board: { limits: { ready: null, 'in-build': null } } },
        key: 'RENEW-4',
        to: 'committed',
      },
      'expectation-before-on': {
        over: { modules: { release: true }, board: { limits: { ready: null, 'in-build': null } } },
        key: 'QUOTE-3',
        to: 'released',
      },
      'learn-decision': {
        over: { modules: { release: true }, board: { limits: { ready: null, 'in-build': null } } },
        key: 'QUOTE-6',
        to: 'closed',
      },
      // The team holds slices from Specifying on: with its number set to one, claiming another is asked.
      'two-active-slices': {
        over: {
          board: { limits: { ready: null, 'in-build': null }, sliceLimit: 1, askRightSize: false },
        },
        key: 'CLAIM-20',
        to: 'specifying',
      },
      'too-big': {
        over: {
          board: { limits: { ready: null, 'in-build': null }, sliceLimit: null, askRightSize: false },
        },
        key: 'CLAIM-20',
        to: 'specifying',
        first: async (app) => {
          const res = await app.request('/api/slices/CLAIM-20/card', {
            method: 'POST',
            headers: JSON_HEADERS,
            body: JSON.stringify({ size: 'too-big' }),
          });
          expect(res.status).toBe(200);
        },
      },
      'health-signals-before-release': {
        over: { modules: { specify: true }, board: { limits: { ready: null, 'in-build': null } } },
        key: 'QUOTE-3',
        to: 'released',
      },
      // An incident's own gate: asked of an incident, the sample's open one.
      'incident-leaves-something': {
        over: { modules: { operate: true }, board: { limits: { ready: null, 'in-build': null } } },
        key: 'OPS-1',
        to: 'closed',
      },
    };
    // Every gate in the registry that guards a move is tried: a gate added later has to be added
    // here. The hand-off gate guards no stage (a hand-off is not a move): handoff.test.ts holds
    // that it asks, and that a comment lets the hand-off go ahead.
    const ofMoves = GATES.filter((gate) => gate.id !== 'handoff-unready');
    expect(Object.keys(broken).sort()).toEqual(ofMoves.map((gate) => gate.id).sort());
    for (const gate of ofMoves) {
      const { over, key, to, first } = broken[gate.id] as (typeof broken)[string];
      const { move, stageOf, app } = make(over);
      await first?.(app);
      const asked = await move(key, { toStage: to });
      expect(asked.body.gates.map((held: Body) => held.id)).toEqual([gate.id]);
      const done = await move(key, { toStage: to, comment: 'because', gates: [gate.id] });
      expect(done.status).toBe(200);
      // Where it now stands, as the tracker says: an incident is no slice, and is read as itself.
      expect(done.body.now?.stage).toBe(to);
      if (gate.id !== 'incident-leaves-something') expect(await stageOf(key)).toBe(to);
    }
  });

  test('a claim that breaks every gate there names them all in one ask, in the registry’s order, and one comment answers them', async () => {
    // The team's slice limit is one and the slice is marked too big: the two gates of the claim, together.
    const { move, stageOf, app, log } = make({
      board: { ...FULL_BUILD, sliceLimit: 1, askRightSize: false },
    });
    const card = await app.request('/api/slices/CLAIM-20/card', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ size: 'too-big' }),
    });
    expect(card.status).toBe(200);
    const asked = await move('CLAIM-20', { toStage: 'specifying' });
    expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
    // Only the gates of this stage: none of those that guard Planning, Released or Closed.
    expect(asked.body.gates.map((gate: Body) => gate.id)).toEqual(['two-active-slices', 'too-big']);
    expect(await stageOf('CLAIM-20')).toBe('committed');
    // Answering only some of them asks again; answering all of them moves.
    const some = await move('CLAIM-20', {
      toStage: 'specifying',
      comment: WHY,
      gates: ['two-active-slices'],
    });
    expect(some.status).toBe(409);
    const done = await move('CLAIM-20', {
      toStage: 'specifying',
      comment: WHY,
      gates: ['two-active-slices', 'too-big'],
    });
    expect(done.status).toBe(200);
    expect(await stageOf('CLAIM-20')).toBe('specifying');
    const lines = (await log('CLAIM-20')).map((entry) => entry.what);
    for (const id of ['two-active-slices', 'too-big'])
      expect(lines.some((line) => line.startsWith(`Gate comment [${id}] on the move to Specifying`))).toBe(
        true,
      );
  });

  test('a gate has no way to refuse, and no setting names a gate', () => {
    for (const gate of GATES) {
      // All a gate can do is say which kinds of work it applies to, whether it guards a move and,
      // if so, why the move breaks it (`brokenIncident` for the one gate that is an incident's).
      expect(Object.keys(gate).sort()).toEqual([
        'appliesTo',
        gate.id === 'incident-leaves-something'
          ? 'brokenIncident'
          : gate.id === 'handoff-unready'
            ? 'brokenHandoff'
            : 'broken',
        'guards',
        'id',
        'name',
      ]);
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
      /^Planning holds \d+ of 1 slices( and defects)?: over the limit the team set\.$/,
    );
    expect(limit).toMatchObject({ stage: 'planning' });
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
    expect((await get('/api/board')).body.gates).toEqual({
      sitting: [],
      unknown: [],
      more: 0,
      notLookedAt: 0,
      exempt: 0,
    });
  });
});

describe('the walk goes by the stage and the time of a comment, not by its gate alone', () => {
  const OVER_TESTING = {
    modules: { specify: true },
    board: { countBy: 'slice', limits: { ready: null, 'in-build': 1, 'in-testing': 1 } },
  };
  /** A move made in Jira itself: straight to the tracker, with nothing asked of Rangefinder. */
  const inJira = async (live: Live, key: string, stage: string) => {
    const deps = live.deps();
    await deps.trackerMoves?.moveToStage(
      key,
      { stage: stage as 'ready' },
      { authorization: async () => 'x' },
    );
    deps.tracker.forget?.();
  };
  const sittingOf = async (get: ReturnType<typeof make>['get'], key: string) =>
    ((await get('/api/board')).body.gates.sitting as Body[])
      .filter((one) => one.key === key)
      .map((one) => `${one.gate.id}@${one.stage}`)
      .sort();

  test('a comment for In build does not answer for In testing, where the slice was then moved in Jira', async () => {
    const { get, move, live } = make(OVER_TESTING);
    const done = await move('CLAIM-2', { toStage: 'in-build', comment: WHY, gates: ['column-limit'] });
    expect(done.status).toBe(200);
    // In build is over its limit and CLAIM-2 has its comment for it: not pointed out.
    expect(await sittingOf(get, 'CLAIM-2')).toEqual([]);
    await inJira(live, 'CLAIM-2', 'in-testing');
    // In testing is over its limit too, and the comment CLAIM-2 has is for another column.
    expect(await sittingOf(get, 'CLAIM-2')).toEqual(['column-limit@in-testing']);
  });

  test('a comment, then back out, then in again through Jira: the comment was for the earlier visit', async () => {
    const { get, move, live } = make({ modules: { specify: true }, board: { limits: { ready: null } } });
    const done = await move('CLAIM-20', { toStage: 'planning', comment: WHY, gates: ['ready-conditions'] });
    expect(done.status).toBe(200);
    expect(await sittingOf(get, 'CLAIM-20')).toEqual([]);
    await inJira(live, 'CLAIM-20', 'backlog');
    await new Promise((resolve) => setTimeout(resolve, 5));
    await inJira(live, 'CLAIM-20', 'planning');
    expect(await sittingOf(get, 'CLAIM-20')).toEqual(['ready-conditions@planning']);
  });

  test('a column over its limit names the slices that came in last, as many as it is over by, and not those there first', async () => {
    const { get, live } = make({ board: { countBy: 'slice', limits: { ready: null, 'in-build': 2 } } });
    // A slice and a defect are in build already, which is its limit. Two more are moved in, in
    // Jira itself, one after the other.
    await inJira(live, 'CLAIM-2', 'in-build');
    await new Promise((resolve) => setTimeout(resolve, 5));
    await inJira(live, 'CLAIM-3', 'in-build');
    const board = (await get('/api/board')).body.gates;
    const column = (await get('/api/board/columns')).body.columns.find((c: Body) => c.stage === 'in-build');
    const over = column.count - column.limit;
    const named = (board.sitting as Body[])
      .filter((one) => one.gate.id === 'column-limit')
      .map((one) => one.key);
    // Latest first, and CLAIM-1, which was there before the column filled, is never among them.
    expect(named.slice(0, 2)).toEqual(['CLAIM-3', 'CLAIM-2'].slice(0, Math.min(2, over)));
    expect(named).not.toContain('CLAIM-1');
    expect(named.length).toBeLessThanOrEqual(over);
    expect(board.unknown).toEqual([]);
  });

  test('where the tracker keeps no record of when a slice entered a stage, the column is said to be over and no slice is named', async () => {
    const { get, live } = make({
      board: { countBy: 'slice', limits: { ready: null, 'in-build': 1, 'in-testing': null } },
    });
    await inJira(live, 'CLAIM-2', 'in-build');
    const tracker = live.deps().tracker as { stageHistory?: unknown };
    tracker.stageHistory = undefined;
    const board = (await get('/api/board')).body.gates;
    expect((board.sitting as Body[]).filter((one) => one.gate.id === 'column-limit')).toEqual([]);
    expect(board.unknown).toHaveLength(1);
    expect(board.unknown[0]).toMatchObject({ stage: 'in-build', gate: { id: 'column-limit' } });
    expect(board.unknown[0].gate.reason).toMatch(
      /^In build holds \d+ of 1 slices( and defects)?: over the limit the team set\. Which slice went past the gate is not known: this tracker keeps no record of when a slice entered a stage\.$/,
    );
  });

  test('a gate broken between the reading and the move: the move stands with no comment, and the walk points it out', async () => {
    // The column fills (in Jira) after the gates were looked at and before the move is made.
    let fill: (() => Promise<void>) | null = null;
    const { get, move, live, stageOf } = make(
      { board: { countBy: 'slice', limits: { ready: null, 'in-build': 3 } } },
      (moves) =>
        Object.assign(Object.create(moves) as TrackerMoves, {
          moveToStage: async (...args: Parameters<TrackerMoves['moveToStage']>) => {
            await fill?.();
            return moves.moveToStage(...args);
          },
        }),
    );
    fill = async () => {
      fill = null;
      await inJira(live, 'CLAIM-3', 'in-build');
      await new Promise((resolve) => setTimeout(resolve, 5));
    };
    const done = await move('CLAIM-2', { toStage: 'in-build' });
    expect(done.status).toBe(200);
    expect(await stageOf('CLAIM-2')).toBe('in-build');
    expect(await sittingOf(get, 'CLAIM-2')).toEqual(['column-limit@in-build']);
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
      { id: 'committed-one-in-one-out', name: 'One in, one out on Committed' },
      { id: 'two-active-slices', name: 'More slices than the slice limit' },
      { id: 'too-big', name: 'Too big to start' },
      { id: 'health-signals-before-release', name: 'Released without health signals' },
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

  test('the five-part report carries the same counts for the weeks of its period, and names nobody', async () => {
    // The store stamps a move from the system clock, so that clock stands still on a Monday: the
    // move is made in the week that began today, however the real day falls.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-23T09:00:00.000Z') });
    try {
      const { get, move } = make({ modules: { specify: true, reporting: true }, board: FULL_BUILD });
      await move('CLAIM-2', { toStage: 'in-build', comment: WHY, gates: ['column-limit'] });
      const since = new Date(Date.now() - 20 * 86_400_000).toISOString().slice(0, 10);
      const said = await get(`/api/reporting/report?since=${since}`);
      expect(said.status).toBe(200);
      const counts = said.body.report.gateComments;
      expect(counts.gates.map((gate: Body) => gate.id)).toEqual([
        'ready-conditions',
        'column-limit',
        'committed-one-in-one-out',
        'two-active-slices',
        'too-big',
        'health-signals-before-release',
      ]);
      const total = counts.weeks.reduce(
        (sum: number, week: Body) => sum + ((week.counts['column-limit'] as number | undefined) ?? 0),
        0,
      );
      expect(total).toBe(1);
      expect(counts.weeks.length).toBeGreaterThanOrEqual(2);
      expect(counts.weeks.length).toBeLessThanOrEqual(5);
      expect(JSON.stringify(counts)).not.toMatch(/Local Person|me@example\.com/);
      // With moves off there are no gates, and the report says nothing of them.
      const off = make({ modules: { reporting: true }, tracker: { moves: { enabled: false } } });
      expect((await off.get('/api/reporting/report')).body.report.gateComments).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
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
      // Into In build the right-size question is answered in the same confirmation.
      (
        await move('CLAIM-2', {
          toStage: 'in-build',
          comment: 'ok',
          gates: ['column-limit'],
          rightSize: 'yes',
        })
      ).status,
    ).toBe(200);
    expect(
      (await move('CLAIM-20', { toStage: 'ready', comment: 'ok', gates: ['ready-conditions'] })).status,
    ).toBe(200);
  });
});

describe('a deployment that sets no limits at all', () => {
  test("the book's suggested limits are the ones the gate uses: a move into a column at its suggested limit asks for a comment, and then goes ahead", async () => {
    // No `board` in the config: Planning 2 and In testing 2 are in force, counted by slices and defects.
    const config = RangefinderConfigSchema.parse({
      modules: { plan: false, review: false, boardSummary: true },
      tracker: { kind: 'memory', moves: { enabled: true, useConfiguredAccount: true } },
      identity: local,
      demo: true,
    });
    const live = composeLive(config, {});
    const app = createApp(live.deps(), { live });
    const move = async (key: string, body: unknown) => {
      const res = await app.request(`/api/issues/${key}/move`, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Body };
    };
    // Under the suggested limit a move asks for nothing.
    expect((await move('CLAIM-2', { toStage: 'in-build', rightSize: 'yes' })).status).toBe(200);
    // A task is moved into In testing: a task is not gated, and the slice board counts slices and defects.
    expect((await move('CLAIM-13', { toStage: 'in-testing' })).status).toBe(200);
    const asked = await move('CLAIM-2', { toStage: 'in-testing' });
    expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
    expect(asked.body.gates).toEqual([
      {
        id: 'column-limit',
        name: 'Column limit',
        reason:
          'In testing already holds 3 of 2 slices. That is the suggested limit. An urgent defect may go past it, one at a time.',
      },
    ]);
    const done = await move('CLAIM-2', { toStage: 'in-testing', comment: 'ok', gates: ['column-limit'] });
    expect(done.status).toBe(200);
    expect((await live.deps().tracker.getSlice('CLAIM-2'))?.stage).toBe('in-testing');
  });

  test('a column whose limit is set to none has no gate on it', async () => {
    const { move } = make({ board: { limits: { 'in-testing': null } } });
    expect((await move('CLAIM-13', { toStage: 'in-testing' })).status).toBe(200);
    expect((await move('CLAIM-2', { toStage: 'in-testing' })).status).toBe(200);
  });
});

describe('on for users without an expectation', () => {
  const RELEASE = { modules: { release: true }, board: { limits: { ready: null, 'in-build': null } } };
  const post = async (app: ReturnType<typeof make>['app'], path: string, body: unknown) => {
    const res = await app.request(path, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Body };
  };
  const EXPECTED = { lines: [{ expect: 'More quotes are finished.' }], reviewOn: '2030-01-10' };

  test('the gate is in the registry, and only with the release module on does it guard anything', async () => {
    const gate = GATES.find((one) => one.id === 'expectation-before-on');
    expect(gate?.name).toBe('On for users without an expectation');
    const on = make(RELEASE).live.deps().config;
    const off = make().live.deps().config;
    expect(gate?.guards(on, 'released')).toBe(true);
    expect(gate?.guards(on, 'ready')).toBe(false);
    expect(gate?.guards(off, 'released')).toBe(false);
    // A gate has two parts only: whether it is there, and why a slice breaks it. Nothing refuses.
    expect(Object.keys(gate ?? {}).sort()).toEqual(['appliesTo', 'broken', 'guards', 'id', 'name']);
  });

  test('a move to Released with no expectation asks for a comment and then moves; with one written it moves at once', async () => {
    const { move, stageOf, log, app } = make(RELEASE);
    const asked = await move('QUOTE-3', { toStage: 'released' });
    expect(asked.status).toBe(409);
    expect(asked.body.error).toBe('comment_needed');
    expect(asked.body.gates).toEqual([
      {
        id: 'expectation-before-on',
        name: 'On for users without an expectation',
        reason:
          'Nobody has written down what this slice is expected to show once it is on, or when it will be looked at.',
      },
    ]);
    expect(await stageOf('QUOTE-3')).toBe('proved');
    const done = await move('QUOTE-3', {
      toStage: 'released',
      comment: WHY,
      gates: ['expectation-before-on'],
    });
    expect(done.status).toBe(200);
    expect(await stageOf('QUOTE-3')).toBe('released');
    expect((await log('QUOTE-3')).map((entry) => entry.what)).toContainEqual(
      expect.stringMatching(
        /^Gate comment \[expectation-before-on\] on the move to Released: .* Comment: The customer call/,
      ),
    );
    expect((await post(app, '/api/slices/QUOTE-4/learn/expectation', EXPECTED)).status).toBe(200);
    expect((await move('QUOTE-4', { toStage: 'released' })).status).toBe(200);
  });

  test('with the release module off the same move asks nothing', async () => {
    const { move, get } = make({ modules: { reporting: true }, board: RELEASE.board });
    expect((await move('QUOTE-3', { toStage: 'released' })).status).toBe(200);
    expect((await get('/api/reporting/gates')).body.gates.map((gate: Body) => gate.id)).toEqual([
      'ready-conditions',
      'column-limit',
      'committed-one-in-one-out',
      'two-active-slices',
      'too-big',
    ]);
  });

  test('recording the flag step that turns it on for users asks the same gate, records the step with the comment, and leaves the person’s own gate note', async () => {
    const { app, log, get } = make({ ...RELEASE, modules: { release: true, reporting: true } });
    const FLAG = '/api/slices/QUOTE-3/proof/flag';
    const step = {
      rung: 'everyone',
      audience: null,
      note: '',
      rehearsed: true,
      rehearsalNote: 'Done.',
      reason: null,
    };
    const asked = await post(app, FLAG, step);
    expect(asked.status).toBe(409);
    expect(asked.body.error).toBe('comment_needed');
    expect(asked.body.gates.map((gate: Body) => gate.id)).toEqual(['expectation-before-on']);
    // Whatever else there is to point out comes in the same answer: one confirmation, not two.
    expect(asked.body.advice.length).toBeGreaterThan(0);
    // A comment of white space does not count; and nothing was recorded.
    const blank = await post(app, FLAG, {
      ...step,
      reason: 'Go.',
      comment: '  ',
      gates: ['expectation-before-on'],
    });
    expect(blank.status).toBe(409);
    const done = await post(app, FLAG, {
      ...step,
      reason: 'Go.',
      comment: WHY,
      gates: ['expectation-before-on'],
    });
    expect(done.status).toBe(200);
    const last = done.body.flag.steps.at(-1);
    expect(last.rung).toBe('everyone');
    expect(last.advice).toContain(
      'Nobody has written down what this slice is expected to show once it is on, or when it will be looked at.',
    );
    const whats = (await log('QUOTE-3')).map((entry) => entry.what);
    expect(whats).toContainEqual(
      expect.stringMatching(
        /^Gate comment \[expectation-before-on\] on the flag step to on for everyone: Nobody has written .* Comment: The customer call/,
      ),
    );
    // Counted in the report like any gate comment, and by nobody's name.
    const said = (await get('/api/reporting/gates')).body;
    expect(said.gates.map((gate: Body) => gate.id)).toContain('expectation-before-on');
    const total = said.weeks.reduce(
      (sum: number, week: Body) => sum + ((week.counts['expectation-before-on'] as number | undefined) ?? 0),
      0,
    );
    expect(total).toBe(1);
  });

  test('a step that does not turn it on for users asks nothing of the gate; nor does any step once an expectation is written', async () => {
    const { app } = make(RELEASE);
    const FLAG = '/api/slices/QUOTE-3/proof/flag';
    const off = await post(app, FLAG, {
      rung: 'off',
      audience: null,
      note: '',
      rehearsed: null,
      rehearsalNote: '',
      reason: null,
    });
    expect(off.status).toBe(200);
    expect((await post(app, '/api/slices/QUOTE-3/learn/expectation', EXPECTED)).status).toBe(200);
    const on = await post(app, FLAG, {
      rung: 'everyone',
      audience: null,
      note: '',
      rehearsed: true,
      rehearsalNote: '',
      reason: null,
    });
    // What is left is the advice the ladder always gave, asked the way it always was.
    expect(on.status).toBe(409);
    expect(on.body.error).toBe('flag_advice');
    expect(on.body.gates).toBeUndefined();
  });

  test('the walk lists a slice sitting in Released with no expectation and no comment', async () => {
    const { get } = make(RELEASE);
    const sitting: Body[] = (await get('/api/board?team=sales')).body.gates.sitting;
    expect(
      sitting.filter((one) => one.gate.id === 'expectation-before-on').map((one) => [one.key, one.stage]),
      // Of the slices released within the board's window: QUOTE-1 was released before it.
    ).toEqual([['QUOTE-6', 'released']]);
  });
});

describe('to Closed without a Learn decision', () => {
  const RELEASE = { modules: { release: true }, board: { limits: { ready: null, 'in-build': null } } };
  const post = async (app: ReturnType<typeof make>['app'], path: string, body: unknown) => {
    const res = await app.request(path, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Body };
  };

  test('the gate is in the registry, and only with the release module on does it guard Closed', () => {
    const gate = GATES.find((one) => one.id === 'learn-decision');
    expect(gate?.name).toBe('Closed without a Learn decision');
    const on = make(RELEASE).live.deps().config;
    expect(gate?.guards(on, 'closed')).toBe(true);
    expect(gate?.guards(on, 'released')).toBe(false);
    expect(gate?.guards(make().live.deps().config, 'closed')).toBe(false);
    expect(Object.keys(gate ?? {}).sort()).toEqual(['appliesTo', 'broken', 'guards', 'id', 'name']);
  });

  test('it asks for a comment and then moves; once a decision is recorded the move asks nothing; and recording a decision moves nothing', async () => {
    const { move, stageOf, log, app } = make(RELEASE);
    const asked = await move('QUOTE-6', { toStage: 'closed' });
    expect(asked.status).toBe(409);
    expect(asked.body.gates).toEqual([
      {
        id: 'learn-decision',
        name: 'Closed without a Learn decision',
        reason:
          'No Learn decision is recorded on this slice: nobody has looked at what it showed and decided to continue, change or stop.',
      },
    ]);
    expect(await stageOf('QUOTE-6')).toBe('released');
    const done = await move('QUOTE-6', { toStage: 'closed', comment: WHY, gates: ['learn-decision'] });
    expect(done.status).toBe(200);
    expect(await stageOf('QUOTE-6')).toBe('closed');
    expect((await log('QUOTE-6')).map((entry) => entry.what)).toContainEqual(
      expect.stringMatching(/^Gate comment \[learn-decision\] on the move to Closed: /),
    );
    // QUOTE-1 is released: a decision is recorded on it, and the card stays where it is.
    const decided = await post(app, '/api/slices/QUOTE-1/learn/decision', {
      decision: 'continue',
      why: 'It did what we hoped.',
      // The sample data gives QUOTE-1 two expectations: what was seen is said against each.
      seen: [
        { result: 'met', line: '5 in 10.' },
        { result: 'could-not-tell', line: 'Calls are not counted by reason.' },
      ],
    });
    expect(decided.status).toBe(200);
    expect(await stageOf('QUOTE-1')).toBe('released');
    expect((await move('QUOTE-1', { toStage: 'closed' })).status).toBe(200);
  });

  test('the walk lists a slice sitting in Closed with no decision and no comment; one closed on a decision is not listed', async () => {
    const { get, live, stageOf } = make(RELEASE);
    const closedOnes = async (): Promise<string[]> =>
      ((await get('/api/board?team=sales')).body.gates.sitting as Body[])
        .filter((one) => one.gate.id === 'learn-decision')
        .map((one) => `${one.key}:${one.stage}`);
    // The sample's closed slice, QUOTE-7, was closed on a recorded decision.
    expect(await closedOnes()).toEqual([]);
    // QUOTE-6 is closed in the tracker itself, past the gate: no comment was asked for or made.
    const deps = live.deps();
    if (!deps.trackerMoves || !deps.configuredAccount) throw new Error('no moves');
    await deps.trackerMoves.moveToStage('QUOTE-6', { stage: 'closed' }, deps.configuredAccount);
    deps.tracker.forget?.();
    expect(await stageOf('QUOTE-6')).toBe('closed');
    expect(await closedOnes()).toEqual(['QUOTE-6:closed']);
  });
});

describe('a comment given at the flag step answers the walk for that gate', () => {
  const RELEASE = { modules: { release: true }, board: { limits: { ready: null, 'in-build': null } } };
  const step = {
    rung: 'everyone',
    audience: null,
    note: '',
    rehearsed: true,
    rehearsalNote: '',
    reason: 'Go.',
    comment: WHY,
    gates: ['expectation-before-on'],
  };
  const listed = async (get: ReturnType<typeof make>['get']) =>
    ((await get('/api/board?team=sales')).body.gates.sitting as Body[])
      .filter((one) => one.gate.id === 'expectation-before-on')
      .map((one) => one.key);
  const record = async (app: ReturnType<typeof make>['app']) => {
    const res = await app.request('/api/slices/QUOTE-6/proof/flag', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(step),
    });
    expect(res.status).toBe(200);
  };

  test("written as the person's own gate note", async () => {
    const { app, get } = make(RELEASE);
    // QUOTE-6 sits in Released with no expectation: listed until somebody has said why.
    expect(await listed(get)).toEqual(['QUOTE-6']);
    await record(app);
    expect(await listed(get)).toEqual([]);
  });

  test('written in the gate log Rangefinder keeps, where the person has no connection of their own', async () => {
    const { app, get, live } = make(
      RELEASE,
      (moves) =>
        Object.assign(Object.create(null) as object, moves, {
          addGateNote: async () => {
            throw new MoveRefusedError('not_connected');
          },
        }) as TrackerMoves,
    );
    await record(app);
    expect((await readGateLog(live.deps(), 'QUOTE-6')).map((entry) => entry.what)).toContainEqual(
      expect.stringMatching(/^Gate comment \[expectation-before-on\] on the flag step to on for everyone:/),
    );
    expect(await listed(get)).toEqual([]);
  });

  test('it answers that gate only: a slice closed with no decision is still listed for the other', async () => {
    const { app, get, live } = make(RELEASE);
    await record(app);
    const deps = live.deps();
    if (!deps.trackerMoves || !deps.configuredAccount) throw new Error('no moves');
    await deps.trackerMoves.moveToStage('QUOTE-6', { stage: 'closed' }, deps.configuredAccount);
    deps.tracker.forget?.();
    const sitting = (await get('/api/board?team=sales')).body.gates.sitting as Body[];
    expect(sitting.filter((one) => one.key === 'QUOTE-6').map((one) => one.gate.id)).toEqual([
      'learn-decision',
    ]);
  });
});

describe('a person with no connection of their own, at a flag step', () => {
  test('nothing is logged as a failure with its stack: the comment is kept another way, and that is all', async () => {
    const { live } = make({ modules: { release: true } });
    const logged: unknown[] = [];
    const moves = new Moves(live, { logError: (error) => logged.push(error) });
    const deps = { ...live.deps(), configuredAccount: null };
    const written = await moves.gateNote(
      deps,
      { id: 'someone', name: 'Someone Else', email: 'someone@example.com' },
      'QUOTE-6',
      'Gate comment [expectation-before-on] on the flag step to on for everyone: None. Comment: Why.',
    );
    expect(written).toBe(false);
    expect(logged.filter((one) => one instanceof Error)).toEqual([]);
    expect(logged.length).toBeLessThanOrEqual(1);
    // A write that fails for another reason is still logged as what it is.
    const failing = {
      ...live.deps(),
      trackerMoves: Object.assign(Object.create(null) as object, live.deps().trackerMoves, {
        tokenCredential: live.deps().trackerMoves?.tokenCredential,
        addGateNote: async () => {
          throw new PortUnavailableError('tracker');
        },
      }) as TrackerMoves,
    };
    expect(
      await moves.gateNote(
        failing,
        { id: 'u', name: 'Local Person', email: 'me@example.com' },
        'QUOTE-6',
        'x',
      ),
    ).toBe(false);
    expect(logged.some((one) => one instanceof PortUnavailableError)).toBe(true);
  });
});

describe('released without health signals', () => {
  const ID = 'health-signals-before-release';
  const SPECIFY = { modules: { specify: true }, board: { limits: { ready: null, 'in-build': null } } };
  const post = async (app: ReturnType<typeof make>['app'], path: string, body: unknown) => {
    const res = await app.request(path, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Body };
  };
  /** One act on a slice's specification, against what is kept now. */
  const act = async (app: ReturnType<typeof make>['app'], key: string, operation: unknown) => {
    const path = `/api/slices/${key}/specify`;
    const { revision } = (await (await app.request(path)).json()) as Body;
    const done = await post(app, path, { revision, operation });
    expect(done.status).toBe(200);
  };
  const SIGNAL = {
    type: 'add-health-signal',
    healthy: 'Quotes are sent in under a minute',
    where: 'Quotes board',
  };

  test('the gate is in the registry, guards Released only, and only with Specify on', async () => {
    const gate = GATES.find((one) => one.id === ID);
    expect(gate?.name).toBe('Released without health signals');
    const on = make(SPECIFY).live.deps().config;
    const off = make().live.deps().config;
    expect(gate?.guards(on, 'released')).toBe(true);
    expect(gate?.guards(on, 'proved')).toBe(false);
    expect(gate?.guards(on, 'closed')).toBe(false);
    expect(gate?.guards(off, 'released')).toBe(false);
    expect(Object.keys(gate ?? {}).sort()).toEqual(['appliesTo', 'broken', 'guards', 'id', 'name']);
  });

  test('a move to Released with no health signal asks for a comment and then moves; with one written it moves at once', async () => {
    const { move, stageOf, log, app } = make(SPECIFY);
    const asked = await move('QUOTE-3', { toStage: 'released' });
    expect(asked.status).toBe(409);
    expect(asked.body.error).toBe('comment_needed');
    expect(asked.body.gates).toEqual([
      {
        id: ID,
        name: 'Released without health signals',
        reason:
          'This slice has no specification, so no health signal is written: nobody has said what healthy looks like once it is released, or where to look.',
      },
    ]);
    expect(await stageOf('QUOTE-3')).toBe('proved');
    const done = await move('QUOTE-3', { toStage: 'released', comment: WHY, gates: [ID] });
    expect(done.status).toBe(200);
    expect(await stageOf('QUOTE-3')).toBe('released');
    expect((await log('QUOTE-3')).map((entry) => entry.what)).toContainEqual(
      expect.stringMatching(
        /^Gate comment \[health-signals-before-release\] on the move to Released: .* Comment: The customer call/,
      ),
    );
    // A specification with none: asked, with its own reason. With one: not asked.
    await act(app, 'QUOTE-4', { type: 'add-out-of-scope', text: 'Refunds' });
    const none = await move('QUOTE-4', { toStage: 'released' });
    expect(none.body.gates?.[0]?.reason).toBe(
      'No health signal is written on this slice: nobody has said what healthy looks like once it is released, or where to look.',
    );
    await act(app, 'QUOTE-4', SIGNAL);
    expect((await move('QUOTE-4', { toStage: 'released' })).status).toBe(200);
  });

  test('with Specify off the same move asks nothing, and no report names the gate', async () => {
    const { move, get } = make({ modules: { reporting: true }, board: SPECIFY.board });
    expect((await move('QUOTE-3', { toStage: 'released' })).status).toBe(200);
    expect((await get('/api/reporting/gates')).body.gates.map((gate: Body) => gate.id)).not.toContain(ID);
    const on = make({ modules: { reporting: true, specify: true }, board: SPECIFY.board });
    expect((await on.get('/api/reporting/gates')).body.gates.map((gate: Body) => gate.id)).toContain(ID);
  });

  test('a spike or enabling work is not asked: it moves, and one line of its gate log says so', async () => {
    const { move, log, stageOf, live } = make(SPECIFY);
    // The sample spike is committed and the enabling work proposed: put where a board can release them.
    const deps = live.deps();
    if (!deps.trackerMoves || !deps.configuredAccount) throw new Error('no moves');
    for (const key of ['CLAIM-15', 'CLAIM-16']) {
      await deps.trackerMoves.moveToStage(key, { stage: 'proved' }, deps.configuredAccount);
    }
    deps.tracker.forget?.();
    const spike = await move('CLAIM-15', { toStage: 'released' });
    expect([spike.status, spike.body.gates]).toEqual([200, undefined]);
    expect(await stageOf('CLAIM-15')).toBe('released');
    expect((await log('CLAIM-15')).map((entry) => entry.what)).toContain(
      'Health signals not asked on the move to Released: this is a spike, and a spike is not held to them.',
    );
    await move('CLAIM-16', { toStage: 'released' });
    expect((await log('CLAIM-16')).map((entry) => entry.what)).toContain(
      'Health signals not asked on the move to Released: this is enabling work, and enabling work is not held to them.',
    );
  });

  test('the walk lists a slice sitting in Released with no health signal and no comment, until one is written', async () => {
    // The walk reads the slices released lately only with the release module on.
    const { get, app } = make({ ...SPECIFY, modules: { specify: true, release: true } });
    const listed = async () =>
      ((await get('/api/board?team=sales')).body.gates.sitting as Body[])
        .filter((one) => one.gate.id === ID)
        .map((one) => [one.key, one.stage]);
    expect(await listed()).toEqual([['QUOTE-6', 'released']]);
    await act(app, 'QUOTE-6', SIGNAL);
    expect(await listed()).toEqual([]);
  });
});

describe('a gate comment at a flag step is kept whole, in a note of its own kind', () => {
  const RELEASE_ON = { modules: { release: true }, board: { limits: { ready: null, 'in-build': null } } };
  const LONG = `${'The expectation is written on Monday, once the numbers are agreed. '.repeat(14)}END`;
  /** A flag step as main (58bf54a) keeps it: these fields, in this order, and no other. */
  const MAIN_STEP_FIELDS = [
    'rung',
    'audience',
    'at',
    'by',
    'note',
    'rehearsed',
    'rehearsalNote',
    'advice',
    'reason',
  ];
  const step = (comment: string) => ({
    rung: 'everyone',
    audience: null,
    note: '',
    rehearsed: true,
    rehearsalNote: '',
    reason: 'Go.',
    comment,
    gates: ['expectation-before-on'],
  });
  const record = async (w: ReturnType<typeof make>, comment: string) => {
    const res = await w.app.request('/api/slices/QUOTE-3/proof/flag', {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(step(comment)),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as Body;
  };

  test('the step is kept as main keeps it; the gate answer note beside it holds every word, with the step it answers; the page shows it with the step', async () => {
    const w = make(RELEASE_ON);
    expect(LONG.length).toBeGreaterThan(900);
    const page = await record(w, LONG);
    const last = page.flag.steps.at(-1);
    expect(Object.keys(last)).toEqual(MAIN_STEP_FIELDS);
    expect(last.reason).toBe('Go.');
    // Shown with the step it belongs to, whole.
    expect(page.flag.gateAnswers).toEqual([
      { rung: 'everyone', at: last.at, comment: LONG, gates: ['expectation-before-on'] },
    ]);
    const answers = await readGateAnswers(w.live.deps().tracker, 'QUOTE-3');
    expect(answers.answers).toEqual([
      {
        act: { kind: 'flag-step', rung: 'everyone', at: last.at },
        gates: ['expectation-before-on'],
        slices: ['QUOTE-3'],
        comment: LONG,
        by: 'Local Person',
        email: 'me@example.com',
        at: last.at,
      },
    ]);
    const line = (await w.log('QUOTE-3'))
      .map((entry) => entry.what)
      .find((what) => what.startsWith('Gate comment'));
    expect(line?.endsWith('END')).toBe(false);
    // Read again, it is still there with its step.
    const again = (await w.get('/api/slices/QUOTE-3/proof')).body;
    expect(again.flag.gateAnswers).toHaveLength(1);
  });

  test('a step Jira refused after its gate answer was kept: the page shows the answer and says its step was not recorded; the next such step by the same person takes it up without asking again', async () => {
    const w = make(RELEASE_ON);
    const flags = w.live.deps().flags;
    if (!flags?.record) throw new Error('the sample records the flag');
    const real = flags.record.bind(flags);
    flags.record = async () => {
      throw new NoteNotKeptError();
    };
    const post = async (body: unknown) => {
      const res = await w.app.request('/api/slices/QUOTE-3/proof/flag', {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Body };
    };
    const refused = await post(step(LONG));
    expect(refused.status).toBe(409);
    expect(refused.body.error).toBe('not_kept');
    expect(refused.body.reason).toMatch(
      /Your gate comment is kept on the ticket: record the step again and it is taken up, without asking again\.$/,
    );
    // The ticket holds the answer and no such step: the page says so, and never shows it as a step's.
    const page = (await w.get('/api/slices/QUOTE-3/proof')).body;
    expect(page.flag.steps.some((one: Body) => one.rung === 'everyone')).toBe(false);
    expect(page.flag.gateAnswers).toHaveLength(1);
    const orphan = page.flag.gateAnswers[0];
    expect(orphan).toMatchObject({ rung: 'everyone', comment: LONG, gates: ['expectation-before-on'] });
    expect(orphan.unrecorded).toMatch(/^the step it answers was not recorded: .+/);
    flags.record = real;
    // The same step again, with no comment: not asked again, recorded, and the answer is shown with it.
    const again = await post({ ...step(''), comment: undefined, gates: [] });
    expect(again.status).toBe(200);
    const last = again.body.flag.steps.at(-1);
    expect(last.rung).toBe('everyone');
    expect(again.body.flag.gateAnswers).toEqual([
      {
        rung: 'everyone',
        at: last.at,
        comment: LONG,
        gates: ['expectation-before-on'],
        ...(orphan.at === last.at ? {} : { givenAt: orphan.at }),
      },
    ]);
    // Nothing held was changed: the one answer, as it was given.
    const kept = await readGateAnswers(w.live.deps().tracker, 'QUOTE-3');
    expect(kept.answers).toHaveLength(1);
    expect(kept.answers[0]?.act).toEqual({ kind: 'flag-step', rung: 'everyone', at: orphan.at });
    expect((await w.log('QUOTE-3')).map((entry) => entry.what).join('\n')).toMatch(
      /taking up the gate comment given on \d{4}-\d{2}-\d{2}/,
    );
    // Once taken up it is spent: a further such step is asked for its own comment.
    const third = await post({ ...step(''), comment: undefined, gates: [] });
    expect([third.status, third.body.error]).toEqual([409, 'comment_needed']);
  });

  test('a refused step retried WITH its own comment: the first answer is superseded, kept and shown, and never answers a later step. The gate is asked again', async () => {
    const AT = { ms: Date.parse('2026-11-27T10:00:00.000Z') };
    const w = make({ ...RELEASE_ON, clock: new Date(AT.ms) });
    const live = w.live;
    const app = createApp(
      { ...live.deps(), clock: { now: () => new Date(AT.ms) } },
      {
        live: { ...live, deps: () => ({ ...live.deps(), clock: { now: () => new Date(AT.ms) } }) },
      },
    );
    const flags = live.deps().flags;
    if (!flags?.record) throw new Error('the sample records the flag');
    const real = flags.record.bind(flags);
    const post = async (body: unknown) => {
      AT.ms += 60_000;
      const res = await app.request('/api/slices/QUOTE-3/proof/flag', {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Body };
    };
    // 1. The step is refused after its answer was kept.
    flags.record = async () => {
      throw new NoteNotKeptError();
    };
    expect((await post(step('First try.'))).status).toBe(409);
    flags.record = real;
    // 2. The retry carries a comment of its own, and is recorded with it.
    const retried = await post(step('First try.'));
    expect(retried.status).toBe(200);
    const kept = await readGateAnswers(live.deps().tracker, 'QUOTE-3');
    expect(kept.answers).toHaveLength(2);
    // The earlier answer is shown, as superseded by the retry: it is no step's and answers nothing more.
    const shown = retried.body.flag.gateAnswers as Body[];
    expect(shown.filter((one) => one.unrecorded === undefined)).toHaveLength(1);
    const first = shown.find((one) => one.unrecorded !== undefined);
    expect(first.unrecorded).toMatch(
      /^the step it answers was not recorded: the step was recorded again on 2026-11-27 with a comment of its own, which stands in its place\. This answer is kept and answers nothing further\.$/,
    );
    // 3. A LATER, separate step onto the same rung with no comment: the gate asks. It is never skipped.
    const later = await post({ ...step(''), comment: undefined, gates: [] });
    expect([later.status, later.body.error]).toEqual([409, 'comment_needed']);
    expect(later.body.gates.map((gate: Body) => gate.id)).toEqual(['expectation-before-on']);
  });

  test('two refused tries, then a retry with no comment: the later answer is taken up, and the earlier is said to be replaced by it, not by a comment of the retry\u2019s own', async () => {
    const AT = { ms: Date.parse('2026-11-27T10:00:00.000Z') };
    const w = make({ ...RELEASE_ON, clock: new Date(AT.ms) });
    const live = w.live;
    const clock = { now: () => new Date(AT.ms) };
    const app = createApp(
      { ...live.deps(), clock },
      { live: { ...live, deps: () => ({ ...live.deps(), clock }) } },
    );
    const flags = live.deps().flags;
    if (!flags?.record) throw new Error('the sample records the flag');
    const real = flags.record.bind(flags);
    const post = async (body: unknown) => {
      AT.ms += 60_000;
      const res = await app.request('/api/slices/QUOTE-3/proof/flag', {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Body };
    };
    flags.record = async () => {
      throw new NoteNotKeptError();
    };
    expect((await post(step('First try.'))).status).toBe(409);
    expect((await post(step('Second try.'))).status).toBe(409);
    // While both wait: only the later one is offered to the retry, and the earlier says so.
    const waiting = (await (await app.request('/api/slices/QUOTE-3/proof')).json()) as Body;
    const texts = (waiting.flag.gateAnswers as Body[]).map((one) => [one.comment, one.unrecorded]);
    expect(texts[0]?.[0]).toBe('First try.');
    expect(texts[0]?.[1]).toBe(
      'the step it answers was not recorded: the step was tried again on 2026-11-27 and that try left an answer of its own, which is the one the next such step takes up. This answer is kept and answers nothing further.',
    );
    expect(texts[1]?.[0]).toBe('Second try.');
    expect(texts[1]?.[1]).toMatch(/it takes this answer up without asking again\.$/);
    flags.record = real;
    const retried = await post({ ...step(''), comment: undefined, gates: [] });
    expect(retried.status).toBe(200);
    const shown = retried.body.flag.gateAnswers as Body[];
    const withStep = shown.filter((one) => one.unrecorded === undefined);
    expect(withStep.map((one) => one.comment)).toEqual(['Second try.']);
    const first = shown.find((one) => one.unrecorded !== undefined);
    expect(first.comment).toBe('First try.');
    expect(first.unrecorded).toBe(
      'the step it answers was not recorded: the step was tried again on 2026-11-27 and that try left an answer of its own, which the step recorded on 2026-11-27 took up. This answer is kept and answers nothing further.',
    );
    expect(first.unrecorded).not.toMatch(/comment of its own/);
    // The gate log's line for the step names the answer that was taken up: the later one.
    expect((await w.log('QUOTE-3')).map((entry) => entry.what).join('\n')).toMatch(/Second try\./);
  });

  test('the thirteenth gate answer lets the oldest go: the response says so, and so does the page from then on', async () => {
    const w = make(RELEASE_ON);
    const post = async (comment: string) => {
      const res = await w.app.request('/api/slices/QUOTE-3/proof/flag', {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(step(comment)),
      });
      expect(res.status).toBe(200);
      return {
        body: (await res.json()) as Body,
        notice: decodeURIComponent(res.headers.get('x-rangefinder-notice') ?? ''),
      };
    };
    const GONE =
      /1 older gate answer is no longer kept on this slice: its note holds the newest 12 at most\./;
    for (let n = 1; n <= 12; n += 1) {
      const kept = await post(`Answer number ${n}.`);
      expect(kept.notice).not.toMatch(/no longer kept/);
      expect(kept.body.notes.join(' ')).not.toMatch(/gate answer/);
    }
    const last = await post('Answer number 13.');
    expect(last.notice).toMatch(
      /The oldest gate answer on QUOTE-3 is no longer kept, to make room for this one: its note holds the newest 12 at most\./,
    );
    expect(last.body.notes.join(' ')).toMatch(GONE);
    expect((await w.get('/api/slices/QUOTE-3/proof')).body.notes.join(' ')).toMatch(GONE);
    expect((await readGateAnswers(w.live.deps().tracker, 'QUOTE-3')).answers).toHaveLength(12);
  });

  test('the flag note holds nothing of the comment: whatever the comment says, the note is byte for byte the same', async () => {
    const AT = new Date('2026-11-27T10:00:00.000Z');
    const text = async (comment: string) => {
      const w = make({ ...RELEASE_ON, clock: AT });
      await record(w, comment);
      // Both worlds are made with the one fixed clock, the sample's own earlier step included:
      // the notes are compared whole, to the millisecond.
      return (await w.live.deps().tracker.getNote('QUOTE-3', 'flag'))?.text ?? '';
    };
    const long = await text(LONG);
    expect(long).toContain('"rung":"everyone"');
    expect(long).toBe(await text('Short.'));
    expect(long).not.toContain('Monday');
  });
});

describe('right-sizing at the pull: one question when a slice is claimed into Specifying', () => {
  // In build has room, and no other gate is broken: the question is all that is asked.
  const ROOMY = {
    countBy: 'slice',
    askRightSize: true,
    limits: { ready: null, 'in-build': null },
    activeSlicesLimit: null,
  };
  const QUESTION = 'Can this get from planning to proved in a week or two?';
  const LINE = (answer: string) => `Right size at the pull: "${QUESTION}" answered ${answer}.`;

  test('without an answer nothing is moved: the answer asks the question, with any other gate in the same answer', async () => {
    const { move, stageOf, log } = make({ board: ROOMY });
    const asked = await move('CLAIM-20', { toStage: 'specifying' });
    expect(asked.status).toBe(409);
    expect(asked.body.error).toBe('comment_needed');
    expect(asked.body.rightSize).toEqual({
      question: QUESTION,
      offer:
        'If it is not, mark the slice card too big on the slice’s page, so that it is sliced again before it is started.',
    });
    expect(asked.body.gates).toEqual([]);
    expect(await stageOf('CLAIM-20')).not.toBe('specifying');
    expect((await log('CLAIM-20')).map((entry) => entry.what).join('\n')).not.toMatch(/Right size/);
    // With another gate broken (the column is full): one answer carries both.
    const full = make({ board: { ...FULL_BUILD, askRightSize: true } });
    const both = await full.move('CLAIM-20', { toStage: 'specifying' });
    expect(both.body.rightSize?.question).toBe(QUESTION);
    expect(both.body.gates.map((gate: Body) => gate.id)).toContain('two-active-slices');
  });

  test('"yes" moves, with no comment asked; the answer is kept as one line of the slice’s gate log, by the person, and no number is recorded', async () => {
    const { move, stageOf, log } = make({ board: ROOMY });
    const moved = await move('CLAIM-20', { toStage: 'specifying', rightSize: 'yes' });
    expect(moved.status).toBe(200);
    expect(await stageOf('CLAIM-20')).toBe('specifying');
    const entries = await log('CLAIM-20');
    const line = entries.find((entry) => entry.what === LINE('yes'));
    // Written with the connection the move itself was made with (here the sample's own account), as every line of a move is.
    expect(line?.by).toBe('the sample data');
    expect(entries.map((entry) => entry.what).join('\n')).not.toMatch(/\d+ (days|points|hours)/);
    // Nothing else was written for it: no slice card, and no gate comment.
    expect(entries.some((entry) => entry.what.startsWith('Gate comment'))).toBe(false);
  });

  test.each(['no', 'not-sure'] as const)(
    '"%s" behaves as the too-big gate does: it asks for the comment and never prevents, and offers to mark the card too big',
    async (answer) => {
      const { move, stageOf, log } = make({ board: ROOMY });
      const asked = await move('CLAIM-20', { toStage: 'specifying', rightSize: answer });
      expect(asked.status).toBe(409);
      expect(asked.body.error).toBe('comment_needed');
      expect(asked.body.gates.map((gate: Body) => gate.id)).toEqual(['too-big']);
      expect(asked.body.gates[0].reason).toBe(
        `You answered "${answer === 'no' ? 'no' : 'not sure'}" to "${QUESTION}" A slice that is too big is sliced again before it is started.`,
      );
      expect(await stageOf('CLAIM-20')).not.toBe('specifying');
      // A comment nobody can see does not count, as for any gate.
      expect(
        (
          await move('CLAIM-20', {
            toStage: 'specifying',
            rightSize: answer,
            comment: ' \u200b ',
            gates: ['too-big'],
          })
        ).status,
      ).toBe(409);
      const moved = await move('CLAIM-20', {
        toStage: 'specifying',
        rightSize: answer,
        comment: WHY,
        gates: ['too-big'],
      });
      expect(moved.status).toBe(200);
      expect(await stageOf('CLAIM-20')).toBe('specifying');
      expect(moved.body.beside ?? []).toContain(
        'If it is too big, mark the slice card too big on the slice’s page, so that it is sliced again.',
      );
      const what = (await log('CLAIM-20')).map((entry) => entry.what);
      expect(what).toContain(LINE(answer === 'no' ? 'no' : 'not sure'));
      expect(what.some((one) => one.startsWith('Gate comment [too-big] on the move to Specifying'))).toBe(
        true,
      );
    },
  );

  test('it is asked of a slice only, only into In build, and not where the file switches it off', async () => {
    const off = make({ board: { ...ROOMY, askRightSize: false } });
    expect((await off.move('CLAIM-20', { toStage: 'specifying' })).status).toBe(200);
    const on = make({ board: ROOMY });
    // Another stage: nothing is asked.
    const elsewhere = await on.move('CLAIM-20', { toStage: 'ready' });
    expect(elsewhere.body.rightSize).toBeUndefined();
    // A spike is not a slice to be sized.
    const deps = on.live.deps();
    const spike = (await deps.tracker.listSlices({})).slices.find((slice) => slice.kind === 'spike');
    if (!spike) throw new Error('the sample has a spike');
    const moved = await on.move(spike.key, { toStage: 'specifying' });
    expect(moved.body.rightSize).toBeUndefined();
  });

  test('past the bound on gate readings, in memory, the answer still carries the question and the move can be made', async () => {
    const { move, stageOf } = make({
      board: { ...FULL_BUILD, askRightSize: true },
      tracker: { moves: { enabled: true, useConfiguredAccount: true, perMinute: 4 } },
    });
    for (let i = 0; i < 20; i += 1) await move('CLAIM-20', { toStage: 'specifying' });
    const held = await move('CLAIM-20', { toStage: 'specifying' });
    expect([held.status, held.body.error]).toEqual([409, 'comment_needed']);
    expect(held.body.gates[0].reason).toMatch(/could not be checked just now\.$/);
    expect(held.body.rightSize?.question).toBe(QUESTION);
    const done = await move('CLAIM-20', {
      toStage: 'specifying',
      rightSize: 'yes',
      comment: WHY,
      gates: held.body.gates.map((gate: Body) => gate.id),
    });
    expect(done.status).toBe(200);
    expect(await stageOf('CLAIM-20')).toBe('specifying');
  });

  test('a slice of several tickets that has started is asked the list and no question: the question is of the claim, and it is no claim', async () => {
    const { move, stageOf } = make({
      board: { ...FULL_BUILD, askRightSize: true },
      tracker: { groupedSlice: true },
    });
    // CLAIM-30 is in Planning: moving it to Specifying claims nothing.
    const asked = await move('CLAIM-30', { toStage: 'specifying' });
    expect(asked.body.error).toBe('confirm_group');
    expect(asked.body.rightSize).toBeUndefined();
    expect(asked.body.gates).toEqual([]);
    expect(await stageOf('CLAIM-30')).toBe('planning');
  });
});
