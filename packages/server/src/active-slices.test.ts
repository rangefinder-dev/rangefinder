import { fileURLToPath } from 'node:url';
import { BoardSummaryConfigSchema } from '@rangefinder-dev/board-summary';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { BoardColumnsResponseSchema, type Slice, type Stage } from '@rangefinder-dev/core';
import { structuredNoteText, type Tracker } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { BoardResponseSchema } from './board.js';
import { brokenGates, GATES, gatesGuarding, gatesThere } from './gates.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

/** The sample, with the stages of some slices set by the test, and slice cards of the test's own. */
function setup(
  options: {
    board?: Record<string, unknown>;
    stages?: Record<string, Stage>;
    cards?: Record<string, Record<string, unknown> | 'damaged'>;
  } = {},
) {
  const base = loadConfig(DEMO);
  // What was worked out for the file's own limits is not for a test's: it is worked out again.
  const { suggestedLimits: _worked, ...board } = base.board;
  const config = RangefinderConfigSchema.parse({ ...base, board: { ...board, ...options.board } });
  let deps: Deps = compose(config, {});
  const inner = deps.tracker;
  const staged = (slice: Slice): Slice =>
    options.stages?.[slice.key] ? { ...slice, stage: options.stages[slice.key] as Stage } : slice;
  const card = (key: string) => {
    const held = options.cards?.[key];
    if (!held) return null;
    if (held === 'damaged') return { text: 'Somebody typed over this.', by: 'Rangefinder' };
    const note = { version: 1, sliceKey: key, by: 'Dana', at: '2026-11-20T09:00:00.000Z', ...held };
    return { text: structuredNoteText(`Slice card for ${key}.`, note, []), by: 'Rangefinder' };
  };
  const tracker = new Proxy(inner, {
    get(target, name) {
      if (name === 'listSlices') {
        return async (query: Parameters<Tracker['listSlices']>[0]) => {
          const list = await target.listSlices(query);
          return { ...list, slices: list.slices.map(staged) };
        };
      }
      if (name === 'getSlice') {
        return async (key: string) => {
          const slice = await target.getSlice(key);
          return slice ? staged(slice) : slice;
        };
      }
      if (name === 'getNote') {
        return async (key: string, marker: string) =>
          marker === 'slice-card' ? card(key) : target.getNote(key, marker);
      }
      if (name === 'getNotes') return undefined;
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  deps = { ...deps, tracker };
  const app = createApp(deps, { logError: () => undefined });
  const slices = async () => (await deps.tracker.listSlices({})).slices;
  const inBuild = async (team: string) =>
    (await slices()).filter((s) => s.owningTeam === team && s.stage === 'in-build' && s.kind === undefined);
  const moving = async (key: string, team: string | null = null) => {
    const slice = (await slices()).find((one) => one.key === key);
    if (!slice) throw new Error(`no slice ${key}`);
    return brokenGates(deps, { slice, stage: 'in-build', team, sitting: false });
  };
  return { deps, app, slices, inBuild, moving };
}

test('the number is a setting of the board in the file: two by default, the book’s; null turns the advice and the gate off', () => {
  expect(BoardSummaryConfigSchema.parse({}).activeSlicesLimit).toBe(2);
  expect(BoardSummaryConfigSchema.parse({ activeSlicesLimit: null }).activeSlicesLimit).toBeNull();
  expect(BoardSummaryConfigSchema.parse({ activeSlicesLimit: 1 }).activeSlicesLimit).toBe(1);
  expect(BoardSummaryConfigSchema.safeParse({ activeSlicesLimit: 0 }).success).toBe(false);
});

test('the registry holds the two new gates, by their ids, each guarding the move into In build', () => {
  const { deps } = setup();
  expect(GATES.map((gate) => gate.id)).toEqual([
    'ready-conditions',
    'column-limit',
    // Into Committed.
    'committed-one-in-one-out',
    // Into In build, after the limit of the column it is moving into.
    'two-active-slices',
    'too-big',
    // To Released, and on from there.
    'health-signals-before-release',
    'expectation-before-on',
    'learn-decision',
    // An incident's own, and no slice's.
    'incident-leaves-something',
    // A hand-off to an agent: not a move, so no stage guards it.
    'handoff-unready',
  ]);
  const guarding = gatesGuarding(deps.config, 'in-build').map((gate) => gate.id);
  expect(guarding).toContain('two-active-slices');
  expect(guarding).toContain('too-big');
  expect(gatesGuarding(deps.config, 'planning').map((gate) => gate.id)).not.toContain('too-big');
  expect(gatesThere(deps.config).map((gate) => gate.name)).toEqual(
    expect.arrayContaining(['More than two active slices', 'Too big to start']),
  );
  const off = setup({ board: { activeSlicesLimit: null } });
  const there = gatesGuarding(off.deps.config, 'in-build').map((gate) => gate.id);
  expect(there).not.toContain('two-active-slices');
  expect(there).toContain('too-big');
});

test('two-active-slices: a move into In build when the team already has two slices in build asks for a comment, and says why', async () => {
  // Every limit of a column lifted, so that only the gate under test speaks.
  const board = { limits: { ready: null, 'in-build': null, 'in-testing': null } };
  const probe = setup({ board });
  const all = await probe.slices();
  const claims = all.filter((s) => s.owningTeam === 'claims' && s.kind === undefined);
  const [a, b, c] = claims.filter(
    (s) => s.stage !== 'in-build' && s.stage !== 'released' && s.stage !== 'closed',
  );
  if (!a || !b || !c) throw new Error('the sample has three slices of claims outside In build');
  const building = Object.fromEntries(
    claims.filter((s) => s.stage === 'in-build').map((s) => [s.key, 'in-review' as Stage]),
  );
  // One slice in build: a second may start with nothing asked.
  const one = setup({
    board,
    stages: { ...building, [a.key]: 'in-build', [b.key]: 'planning', [c.key]: 'planning' },
  });
  expect(await one.inBuild('claims')).toHaveLength(1);
  expect(await one.moving(b.key)).toEqual([]);
  // Two in build: the third is asked.
  const two = setup({
    board,
    stages: { ...building, [a.key]: 'in-build', [b.key]: 'in-build', [c.key]: 'planning' },
  });
  expect(await two.moving(c.key)).toEqual([
    {
      id: 'two-active-slices',
      name: 'More than two active slices',
      reason:
        'The team claims already has 2 slices in build. A team has one or two active slices: this would be a third.',
    },
  ]);
  // A slice already in build is not counted against itself.
  expect(await two.moving(b.key)).toEqual([]);
  // The limit is the setting's; null asks nothing.
  const off = setup({
    board: { ...board, activeSlicesLimit: null },
    stages: { ...building, [a.key]: 'in-build', [b.key]: 'in-build', [c.key]: 'planning' },
  });
  expect(await off.moving(c.key)).toEqual([]);
  const strict = setup({
    board: { ...board, activeSlicesLimit: 1 },
    stages: { ...building, [a.key]: 'in-build', [b.key]: 'planning', [c.key]: 'planning' },
  });
  expect((await strict.moving(b.key))[0]?.reason).toBe(
    'The team claims already has 1 slice in build. The team’s limit is 1 active slice: this would be one more.',
  );
});

test('too-big: a slice marked too big moving into In build asks for a comment; one that is small, or has no card, does not', async () => {
  const board = { limits: { ready: null, 'in-build': null, 'in-testing': null }, activeSlicesLimit: null };
  const probe = setup({ board });
  const [a, b] = (await probe.slices()).filter((s) => s.stage === 'planning' || s.stage === 'committed');
  if (!a || !b) throw new Error('the sample has two slices waiting');
  const { moving } = setup({ board, cards: { [a.key]: { size: 'too-big' }, [b.key]: { size: 'medium' } } });
  expect(await moving(a.key)).toEqual([
    {
      id: 'too-big',
      name: 'Too big to start',
      reason:
        'This slice is marked too big on its slice card. A slice that is too big is sliced again before it is started.',
    },
  ]);
  expect(await moving(b.key)).toEqual([]);
  const none = setup({ board });
  expect(await none.moving(a.key)).toEqual([]);
});

test('the Team board and the walk point out a team with more than two slices in build; with the setting null they say nothing', async () => {
  const probe = setup();
  const claims = (await probe.slices()).filter(
    (s) =>
      s.owningTeam === 'claims' && s.kind === undefined && s.stage !== 'released' && s.stage !== 'closed',
  );
  const stages = Object.fromEntries(claims.slice(0, 3).map((s) => [s.key, 'in-build' as Stage]));
  const { app, inBuild } = setup({ stages });
  const count = (await inBuild('claims')).length;
  expect(count).toBeGreaterThanOrEqual(3);
  const board = BoardColumnsResponseSchema.parse(
    await (await app.request('/api/board/columns?team=claims')).json(),
  );
  expect(board.activeSlices?.limit).toBe(2);
  expect(board.activeSlices?.teams).toMatchObject([{ team: 'claims', count }]);
  const walk = BoardResponseSchema.parse(await (await app.request('/api/board?team=claims')).json());
  expect(walk.activeSlices).toEqual(board.activeSlices);
  // Nobody is named: the count is of the team's system.
  expect(JSON.stringify(board.activeSlices)).not.toMatch(/assignee|Priya|Ana/);
  const off = setup({ stages, board: { activeSlicesLimit: null } });
  const quiet = BoardColumnsResponseSchema.parse(await (await off.app.request('/api/board/columns')).json());
  expect(quiet.activeSlices).toBeUndefined();
  expect(
    BoardResponseSchema.parse(await (await off.app.request('/api/board')).json()).activeSlices,
  ).toBeUndefined();
});

test('too-big: a slice card that cannot be read (damaged, or of a newer version) asks, saying it could not be checked; it is never passed over in silence', async () => {
  const board = { limits: { ready: null, 'in-build': null, 'in-testing': null }, activeSlicesLimit: null };
  const probe = setup({ board });
  // Slices, that is: a spike or enabling work is not asked by this gate at all.
  const [a, b, c] = (await probe.slices()).filter(
    (s) => s.kind === undefined && ['planning', 'committed', 'being-sliced', 'proposed'].includes(s.stage),
  );
  if (!a || !b || !c) throw new Error('the sample has three slices waiting');
  const { moving } = setup({
    board,
    cards: { [a.key]: 'damaged', [b.key]: { version: 2, size: 'small', more: 1 } },
  });
  for (const key of [a.key, b.key]) {
    expect(await moving(key)).toEqual([
      {
        id: 'too-big',
        name: 'Too big to start',
        reason: `Too big to start could not be checked: the slice card on ${key} cannot be read.`,
      },
    ]);
  }
  // No card at all: nothing is asked, as before.
  expect(await moving(c.key)).toEqual([]);
});
