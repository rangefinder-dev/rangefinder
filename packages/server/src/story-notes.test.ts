import { fileURLToPath } from 'node:url';
import { InMemoryTracker, InMemoryTrackerWriter, sampleData } from '@rangefinder-dev/adapter-memory';
import { compose, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { PlanSchema, SliceDetailResponseSchema } from '@rangefinder-dev/core';
import { structuredNoteText } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';
import { storyNotes } from './story-notes.js';

/*
 * What the page of a slice shown from several stories says of its notes, and the one thing a
 * person can do there. The sample's CLAIM-30 is such a slice, from CLAIM-30, CLAIM-31 and CLAIM-32.
 */

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const config = loadConfig(DEMO);
const actor = { id: 'u-1', name: 'Ana Lima', email: 'ana@example.test' };
const attribution = 'Recorded by Rangefinder on behalf of Ana Lima.';
const STORIES = ['CLAIM-30', 'CLAIM-31', 'CLAIM-32'];
const line = (under: string, members = STORIES) => ({ under, members, first: members });
const NO_SPEC =
  'This slice has no specification, so its examples and their ids are read from CLAIM-30, the story it is shown under: the ids will change if another story comes to lead it. Starting a specification fixes them.';
type Seeded = {
  sliceKey: string;
  marker: string;
  text: string;
  stories?: ReturnType<typeof line>;
  written?: number;
};

async function make(notes: Seeded[] = []) {
  const seed = sampleData(undefined, { groupedSlice: true });
  seed.notes = notes.map((note) => ({ ...note, attribution }));
  const tracker = new InMemoryTracker(seed);
  const slice = await tracker.getSlice('CLAIM-30');
  if (!slice) throw new Error('no grouped slice in the sample');
  return { tracker, writer: new InMemoryTrackerWriter(tracker), slice, deps: { tracker, config } };
}
const plan = (approach: string, sliceKey = 'CLAIM-30') =>
  JSON.stringify(
    PlanSchema.parse({
      version: 1,
      sliceKey,
      approach,
      examples: [],
      tasks: [],
      flag: null,
    }),
  );

test('a slice whose notes are all its own, on the story it is shown under, says only where its ids come from', async () => {
  const { deps, slice, writer } = await make();
  await writer.upsertNote('CLAIM-30', { marker: 'plan-approval', text: 'Plan abc approved by Ana.', actor });
  await writer.upsertNote('CLAIM-30', {
    marker: 'gate-log',
    text: '2026-11-23 09:05  Ana: x',
    actor,
    union: true,
  });
  expect(await storyNotes(deps, slice)).toEqual({ lines: [NO_SPEC], choices: [] });
});

test('a slice that is one ticket is not looked at', async () => {
  const { deps, tracker } = await make();
  const plain = await tracker.getSlice('CLAIM-1');
  let asked = 0;
  const counting = {
    ...deps,
    tracker: Object.assign(Object.create(tracker), {
      getNotes: async () => {
        asked += 1;
        return {};
      },
    }),
  };
  expect(await storyNotes(counting, plain as NonNullable<typeof plain>)).toEqual({ lines: [], choices: [] });
  expect(asked).toBe(0);
});

test('a story that has left the slice and is still read for its notes is said, in plain words', async () => {
  const was = ['CLAIM-29', ...STORIES];
  const { deps, slice } = await make([
    {
      sliceKey: 'CLAIM-30',
      marker: 'flag',
      text: structuredNoteText('Flag.', { version: 1, sliceKey: 'CLAIM-29', steps: [], dropped: 0 }),
      stories: line('CLAIM-29', was),
    },
    {
      sliceKey: 'CLAIM-29',
      marker: 'plan-approval',
      text: 'Plan abc approved by Ana.',
      stories: line('CLAIM-29', was),
    },
  ]);
  const { lines } = await storyNotes(deps, slice);
  expect(lines).toContain(
    'CLAIM-29 is no longer shown as part of this slice (it left scope, was put in a status that is left out, or was given another title); its notes are still read.',
  );
  expect(lines).toContain(
    'This slice was CLAIM-29 when its plan was approved and when a step of its flag was last recorded. It is shown under CLAIM-30 now. What was kept then is read from CLAIM-29 and CLAIM-30 and is what is shown.',
  );
});

test('a note on one of its stories that was not made for it is said, by story, and a plan among them can be taken up', async () => {
  const own = line('CLAIM-31', ['CLAIM-31']);
  const { deps, slice } = await make([
    { sliceKey: 'CLAIM-31', marker: 'plan', text: plan('Its own.', 'CLAIM-31'), stories: own },
    { sliceKey: 'CLAIM-31', marker: 'gate-log', text: '2026-11-20 09:05  Ana: older', stories: own },
  ]);
  const said = await storyNotes(deps, slice);
  expect(said.lines).toContain(
    'CLAIM-31 holds a plan and a gate log that were not made for this slice (made when CLAIM-31 was a slice of its own, or for stories this slice no longer has). They are not counted here, and are left as they are.',
  );
  expect(said.choices).toEqual([{ kind: 'plan', story: 'CLAIM-31', label: 'Use the plan on CLAIM-31' }]);
});

test('two plans on two stories: which is used is said, and either can be chosen; a list on two stories is simply all used', async () => {
  const { deps, slice } = await make([
    { sliceKey: 'CLAIM-30', marker: 'plan', text: plan('Older.'), stories: line('CLAIM-30'), written: 1 },
    { sliceKey: 'CLAIM-31', marker: 'plan', text: plan('Newer.'), stories: line('CLAIM-30'), written: 2 },
    {
      sliceKey: 'CLAIM-30',
      marker: 'gate-log',
      text: '2026-11-20 09:05  Ana: a',
      stories: line('CLAIM-30'),
      written: 1,
    },
    {
      sliceKey: 'CLAIM-31',
      marker: 'gate-log',
      text: '2026-11-21 09:05  Ana: b',
      stories: line('CLAIM-30'),
      written: 2,
    },
  ]);
  const said = await storyNotes(deps, slice);
  expect(said.lines).toContain(
    'This slice holds more than one of a kind of note that is one thing at a time. Its plan is on CLAIM-31, and an older one on CLAIM-30. Of each the one written last is used, and the older one is left where it is. A person can choose which is the slice’s.',
  );
  expect(said.lines.join(' ')).not.toMatch(/gate log/);
  expect(said.choices.map((choice) => choice.label)).toEqual([
    'Use the plan on CLAIM-31',
    'Use the plan on CLAIM-30',
  ]);
  expect((await readGateLog(deps, 'CLAIM-30')).map((entry) => entry.what)).toEqual(['b', 'a']);
});

test('evidence, or a plan, recorded under ids the slice no longer has is said: never silently "names no example"', async () => {
  const proof = structuredNoteText('Proof.', {
    version: 2,
    sliceKey: 'CLAIM-31',
    environment: 'test',
    entries: [
      {
        exampleId: 'CLAIM-31-E1',
        exampleHash: '0123456789ab',
        result: 'passed',
        kind: 'automated',
        environment: 'test',
        flag: 'on',
        at: '2026-11-20T10:00:00.000Z',
      },
    ],
    system: [],
    history: [],
    runs: [],
  });
  const { deps, slice } = await make([
    { sliceKey: 'CLAIM-31', marker: 'proof:test', text: proof, stories: line('CLAIM-31') },
  ]);
  expect((await storyNotes(deps, slice)).lines).toContain(
    'Tests tagged CLAIM-31-E1 no longer match: this slice’s examples are now CLAIM-30-E1. The evidence recorded for those ids is kept, and proves none of the examples shown.',
  );
});

test('when the notes cannot be read the page says that it does not know, in one line', async () => {
  const { deps, slice, tracker } = await make();
  tracker.failNextCall();
  expect(await storyNotes(deps, slice)).toEqual({
    lines: ['Where this slice’s notes are kept among its stories could not be read just now.'],
    choices: [],
  });
  const broken = {
    ...deps,
    tracker: Object.assign(Object.create(tracker), {
      getNotes: async () => {
        throw new TypeError('x');
      },
    }),
  };
  await expect(storyNotes(broken, slice)).rejects.toBeInstanceOf(TypeError);
});

test('a person chooses which story’s plan is the slice’s: it is written again where it is, in their name, logged, and nothing else changes', async () => {
  const deps = compose(
    RangefinderConfigSchema.parse({
      ...config,
      modules: { ...config.modules, plan: true },
      tracker: { kind: 'memory', groupedSlice: true },
    }),
    {},
  );
  const app = createApp(deps, { logError: () => undefined });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
  const first = await post('/api/slices/CLAIM-30/plan', { text: plan('The first.') });
  expect(first.status).toBe(200);
  // Nothing to choose between while one story holds the plan.
  const before = SliceDetailResponseSchema.parse(await (await app.request('/api/slices/CLAIM-31')).json());
  expect(before.slice.key).toBe('CLAIM-30');
  expect(before.noteChoices).toBeUndefined();
  expect(before.storyNotes).toEqual([NO_SPEC]);
  const plain = SliceDetailResponseSchema.parse(await (await app.request('/api/slices/CLAIM-1')).json());
  expect(plain.storyNotes).toBeUndefined();

  const kept = await post('/api/slices/CLAIM-30/notes/keep', { kind: 'plan', story: 'CLAIM-30' });
  expect(kept.status).toBe(200);
  expect(await kept.json()).toEqual({ kept: ['plan'] });
  expect((await deps.tracker.getNote('CLAIM-30', 'plan'))?.by).toBe('Demo User');
  expect((await readGateLog(deps, 'CLAIM-30'))[0]?.what).toBe(
    'The plan on CLAIM-30 chosen as the slice’s plan',
  );

  // A story that holds none, a request from another site, and a body that is not one, are refused.
  const none = await post('/api/slices/CLAIM-30/notes/keep', { kind: 'plan', story: 'CLAIM-32' });
  expect(none.status).toBe(409);
  expect(((await none.json()) as { error: string }).error).toBe('no_such_note');
  expect(
    (
      await post(
        '/api/slices/CLAIM-30/notes/keep',
        { kind: 'plan', story: 'CLAIM-30' },
        { 'sec-fetch-site': 'cross-site' },
      )
    ).status,
  ).toBe(403);
  expect((await post('/api/slices/CLAIM-30/notes/keep', { kind: 'flag', story: 'CLAIM-30' })).status).toBe(
    400,
  );
});

test('the sample with notes as they stand after the stories changed: a story that left is still read, and two plans are offered', async () => {
  const deps = compose(
    RangefinderConfigSchema.parse({
      ...config,
      modules: { ...config.modules, plan: true, release: true },
      release: { flagLevel: 'gradual' },
      tracker: { kind: 'memory', groupedSlice: true, groupedNotes: true },
    }),
    {},
  );
  const app = createApp(deps, { logError: () => undefined });
  const detail = SliceDetailResponseSchema.parse(await (await app.request('/api/slices/CLAIM-30')).json());
  expect(detail.storyNotes?.[0]).toMatch(
    /^CLAIM-29 is no longer shown as part of this slice .*its notes are still read\.$/,
  );
  expect(detail.storyNotes?.join(' ')).toMatch(/Its plan is on CLAIM-31, and an older one on CLAIM-30/);
  expect(detail.noteChoices).toEqual([
    { kind: 'plan', story: 'CLAIM-31', label: 'Use the plan on CLAIM-31' },
    { kind: 'plan', story: 'CLAIM-30', label: 'Use the plan on CLAIM-30' },
  ]);
  const plan = (await (await app.request('/api/slices/CLAIM-30/plan')).json()) as {
    plan: { plan: { approach: string }; approval: { current: boolean } };
    notices: string[];
  };
  expect(plan.plan.plan.approach).toMatch(/^One subscription/);
  expect(plan.plan.approval.current).toBe(false);
  expect(plan.notices.join(' ')).toMatch(
    /An approved plan exists on CLAIM-30 .*the plan shown is newer and is not approved/,
  );
  // The evidence kept on the story that left is read: the example shows as passed in test.
  const proof = (await (await app.request('/api/slices/CLAIM-30/proof')).json()) as {
    grid: Array<{ cells: Array<{ environment: string; state: string }> }>;
  };
  expect(proof.grid[0]?.cells.find((cell) => cell.environment === 'test')?.state).toBe('passed');

  // Choosing the older, approved plan makes it the slice's: it is then the plan shown, and approved.
  const chosen = await app.request('/api/slices/CLAIM-30/notes/keep', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'plan', story: 'CLAIM-30' }),
  });
  expect(await chosen.json()).toEqual({ kept: ['plan', 'plan-approval'] });
  const after = (await (await app.request('/api/slices/CLAIM-30/plan')).json()) as typeof plan;
  expect(after.plan.plan.approach).toMatch(/^Poll the claim/);
  expect(after.plan.approval.current).toBe(true);
  // The newer plan is still on CLAIM-31, untouched.
  expect((await deps.tracker.getNote('CLAIM-30', 'plan'))?.stories?.others?.[0]?.text).toMatch(
    /One subscription/,
  );
});
