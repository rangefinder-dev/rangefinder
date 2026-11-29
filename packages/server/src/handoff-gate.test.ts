import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { brokenHandoffGate, GATES, gatesGuarding, gatesThere, incidentGatesGuarding } from './gates.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

function setup(over: { specify?: boolean; handoff?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, specify: over.specify ?? true },
    plan: { draft: { checkouts: { 'insurer/claims-service': '/no/such/claims' } } },
    handoff:
      over.handoff === false
        ? undefined
        : { enabled: true, repos: ['insurer/claims-service'], mode: 'paste' },
  });
  const deps: Deps = compose(config, {});
  return deps;
}

test('the registry holds the hand-off gate, by its id, for slices and tasks, guarding no stage', () => {
  const deps = setup();
  const gate = GATES.find((one) => one.id === 'handoff-unready');
  expect(gate?.name).toBe('Hand-off before ready');
  expect([...(gate?.appliesTo ?? [])]).toEqual(['slice', 'task']);
  // It is asked of an act that is not a move: no move, and no walk of a column, ever asks it.
  for (const stage of [
    'backlog',
    'proposed',
    'being-sliced',
    'committed',
    'ready',
    'in-build',
    'in-review',
    'handover',
    'in-testing',
    'ready-for-release',
    'in-release-testing',
    'released',
    'closed',
  ] as const) {
    expect(gatesGuarding(deps.config, stage).map((one) => one.id)).not.toContain('handoff-unready');
    expect(incidentGatesGuarding(deps.config, stage).map((one) => one.id)).not.toContain('handoff-unready');
  }
});

test('the report names the gate only where hand-off is on and the ready conditions are asked at all', () => {
  expect(gatesThere(setup().config).map((gate) => gate.id)).toContain('handoff-unready');
  expect(gatesThere(setup({ handoff: false }).config).map((gate) => gate.id)).not.toContain(
    'handoff-unready',
  );
  expect(gatesThere(setup({ specify: false }).config).map((gate) => gate.id)).not.toContain(
    'handoff-unready',
  );
});

test('a slice with no specification, and a task of one, ask for a comment, with the reason from what was read', async () => {
  const deps = setup();
  const slice = await deps.tracker.getSlice('CLAIM-20');
  expect(slice).not.toBeNull();
  const asked = await brokenHandoffGate(deps, { slice: slice as NonNullable<typeof slice>, task: null });
  expect(asked).toEqual({
    id: 'handoff-unready',
    name: 'Hand-off before ready',
    reason: 'This slice has no specification, so none of its ready conditions is met.',
  });
  const { tasks } = await deps.tracker.listTasks('CLAIM-20');
  const task = tasks[0] ?? {
    key: 'CLAIM-20-T1',
    sliceKey: 'CLAIM-20',
    title: 't',
    stage: 'ready' as const,
    repo: null,
    blockers: [],
    url: null,
  };
  const forTask = await brokenHandoffGate(deps, { slice: slice as NonNullable<typeof slice>, task });
  expect(forTask?.id).toBe('handoff-unready');
  // A task's reason says it is the slice's conditions that are meant.
  expect(forTask?.reason).toMatch(/slice/i);
});

test('a spike or enabling work is not asked, as for the ready conditions', async () => {
  const deps = setup();
  const spike = await deps.tracker.getSlice('CLAIM-15');
  const enabling = await deps.tracker.getSlice('CLAIM-16');
  expect(spike?.kind).toBe('spike');
  expect(enabling?.kind).toBe('enabling');
  expect(await brokenHandoffGate(deps, { slice: spike as NonNullable<typeof spike>, task: null })).toBeNull();
  expect(
    await brokenHandoffGate(deps, { slice: enabling as NonNullable<typeof enabling>, task: null }),
  ).toBeNull();
});

test('with the Specify module off the gate does not exist: nothing is asked', async () => {
  const deps = setup({ specify: false });
  const slice = await deps.tracker.getSlice('CLAIM-20');
  expect(await brokenHandoffGate(deps, { slice: slice as NonNullable<typeof slice>, task: null })).toBeNull();
});

test('a reading that fails asks for the comment all the same, and says it could not be checked', async () => {
  const deps = setup();
  const slice = (await deps.tracker.getSlice('CLAIM-20')) as NonNullable<
    Awaited<ReturnType<Deps['tracker']['getSlice']>>
  >;
  const failing: Deps = {
    ...deps,
    tracker: new Proxy(deps.tracker, {
      get(target, name) {
        if (name === 'getNote' || name === 'getNotes') {
          return async () => {
            throw new PortUnavailableError('tracker', new Error('down'));
          };
        }
        const value = Reflect.get(target, name) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }),
  };
  const asked = await brokenHandoffGate(failing, { slice, task: null });
  expect(asked?.reason).toBe(
    'Hand-off before ready could not be checked just now: the tracker could not be read.',
  );
});
