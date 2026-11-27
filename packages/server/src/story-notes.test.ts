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
/** The sample slice's title key: its title in small letters. */
const T = 'see a claim change status as it happens';
const line = (under: string, members = STORIES, title = T, part?: string) => ({
  title,
  under,
  members,
  ...(part ? { part } : {}),
});
const NO_SPEC =
  'This slice has no specification, so its examples and their ids are read from CLAIM-30, the story it is shown under: the ids will change if another story comes to lead it. Starting a specification fixes them.';
const NONE_OF_ITS_OWN =
  'Nothing on this slice’s stories names any other story. If it was shown under another story before, earlier records may be on a story that is no longer in view.';
const SHOWN = { title: T, members: STORIES };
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

test('a slice whose notes are all its own says only where its ids come from, and what it is', async () => {
  const { deps, slice, writer } = await make();
  await writer.upsertNote('CLAIM-30', { marker: 'plan-approval', text: 'Plan abc approved by Ana.', actor });
  await writer.upsertNote('CLAIM-30', {
    marker: 'gate-log',
    text: '2026-11-23 09:05  Ana: x',
    actor,
    union: true,
  });
  expect(await storyNotes(deps, slice)).toEqual({
    lines: [NO_SPEC],
    choices: [],
    takeUp: null,
    shown: SHOWN,
  });
});

test('a slice with no note of its own says that earlier records may be on a story no longer in view', async () => {
  const { deps, slice } = await make();
  expect((await storyNotes(deps, slice)).lines).toEqual([NONE_OF_ITS_OWN, NO_SPEC]);
});

test('a slice that is one ticket, on a tracker that keeps no notes by title for it, is not looked at', async () => {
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
      notesApart: (key: string) => tracker.notesApart(key),
    }),
  };
  expect(await storyNotes(counting, plain as NonNullable<typeof plain>)).toEqual({
    lines: [],
    choices: [],
    takeUp: null,
    shown: null,
  });
  expect(asked).toBe(0);
});

test('a story that has left the slice and is still read for its notes is said, in the brief’s words', async () => {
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
  expect(lines).toContain('CLAIM-29 is no longer shown as part of this slice; its notes are still read.');
  expect(lines).toContain(
    'This slice was CLAIM-29 when its plan was approved and when a step of its flag was last recorded. It is shown under CLAIM-30 now. What was kept then is read from CLAIM-29 and CLAIM-30 and is what is shown.',
  );
  expect(lines).not.toContain(NONE_OF_ITS_OWN);
});

test('a note made under another title is said quietly, by story and by that title, and can be taken up or, a plan, chosen: both are copies', async () => {
  const other = line('CLAIM-31', ['CLAIM-31'], 'export claims');
  const { deps, slice } = await make([
    { sliceKey: 'CLAIM-31', marker: 'plan', text: plan('Its own.', 'CLAIM-31'), stories: other },
    { sliceKey: 'CLAIM-31', marker: 'gate-log', text: '2026-11-20 09:05  Ana: older', stories: other },
    { sliceKey: 'CLAIM-30', marker: 'flag', text: 'x', stories: line('CLAIM-30') },
  ]);
  const said = await storyNotes(deps, slice);
  expect(said.lines).toContain(
    'CLAIM-31 holds a plan and a gate log made under the title ‘export claims’: not this slice’s.',
  );
  // The slice has notes of its own, and the offer is there all the same: taking up copies, and takes nothing away.
  expect(said.takeUp).toMatchObject({
    title: 'export claims',
    label: 'Take up the notes made under the title ‘export claims’',
    items: [
      expect.stringMatching(/^a plan on CLAIM-31, by Ana Lima on /),
      expect.stringMatching(/^a gate log on CLAIM-31/),
    ],
  });
  expect(said.takeUp?.says).toMatch(/makes copies .*The originals stay exactly as they are/);
  expect(said.choices).toEqual([
    {
      kind: 'plan',
      story: 'CLAIM-31',
      id: expect.any(String),
      label: 'Use the plan on CLAIM-31 made under the title ‘export claims’',
    },
  ]);
});

test('notes under two other titles are offered one title at a time', async () => {
  const old = (under: string) => line(under, STORIES, 'see a claim chnage status as it happens');
  const two = await make([
    { sliceKey: 'CLAIM-30', marker: 'plan', text: plan('One.'), stories: old('CLAIM-30') },
    { sliceKey: 'CLAIM-31', marker: 'flag', text: 'x', stories: line('CLAIM-31', ['CLAIM-31'], '=CLAIM-31') },
  ]);
  const mixed = await storyNotes(two.deps, two.slice);
  expect(mixed.takeUp?.title).toBe('=CLAIM-31');
  expect(mixed.takeUp?.label).toBe(
    'Take up the notes made when CLAIM-31 was a slice of its own, with no platform in its title',
  );
  expect(mixed.lines).toContain(
    'CLAIM-31 holds the record of its flag made when CLAIM-31 was a slice of its own, with no platform in its title: not this slice’s.',
  );
  expect(mixed.lines.join(' ')).not.toMatch(/cannot be taken up together/);
});

test('a note from before notes said their slice, on a story of several, is said to predate that, is not counted, and is offered', async () => {
  const { deps, slice, tracker } = await make([
    { sliceKey: 'CLAIM-31', marker: 'plan', text: plan('Old.', 'CLAIM-31') },
    { sliceKey: 'CLAIM-31', marker: 'plan-approval', text: 'Plan abc approved by Ana.' },
  ]);
  expect(await tracker.getNote('CLAIM-30', 'plan')).toBeNull();
  const said = await storyNotes(deps, slice);
  expect(said.lines).toContain(
    'CLAIM-31 holds a plan and the approval of its plan written before notes said which slice they were for (they predate the showing of stories as one slice): not counted for this slice, and left as they are.',
  );
  expect(said.takeUp).toMatchObject({
    title: null,
    label: 'Take up the notes written before stories were shown as one slice',
  });
  expect(said.takeUp?.items[1]).toMatch(
    /the approval of its plan on CLAIM-31.*: not copied, an approval is never carried$/,
  );
  expect(said.choices.map((choice) => choice.label)).toEqual([
    'Use the plan on CLAIM-31 written before stories were shown as one slice',
  ]);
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
    takeUp: null,
    shown: null,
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

function served(tracker: Record<string, unknown> = { kind: 'memory', groupedSlice: true }) {
  const deps = compose(
    RangefinderConfigSchema.parse({
      ...config,
      modules: { ...config.modules, plan: true, release: true },
      release: { flagLevel: 'gradual' },
      tracker,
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
  const detail = async (key: string) =>
    SliceDetailResponseSchema.parse(await (await app.request(`/api/slices/${key}`)).json());
  return { deps, app, post, detail };
}

test('a person chooses which story’s plan is the slice’s: it is written again where it is, in their name, logged, and nothing else changes', async () => {
  const { deps, post, detail } = served();
  const first = await post('/api/slices/CLAIM-30/plan', {
    text: plan('The first.'),
    shown: { hash: null, story: null },
  });
  expect(first.status).toBe(200);
  // Nothing to choose between while one story holds the plan.
  const before = await detail('CLAIM-31');
  expect(before.slice.key).toBe('CLAIM-30');
  expect(before.noteChoices).toBeUndefined();
  expect(before.storyNotes).toEqual([NO_SPEC]);
  expect(before.sliceShown).toEqual(SHOWN);
  const plain = await detail('CLAIM-1');
  expect(plain.storyNotes).toBeUndefined();
  expect(plain.sliceShown).toBeUndefined();

  const id = (await deps.tracker.getNote('CLAIM-30', 'plan'))?.stories?.id as string;
  const kept = await post('/api/slices/CLAIM-30/notes/keep', { kind: 'plan', story: 'CLAIM-30', id });
  expect(kept.status).toBe(200);
  expect(await kept.json()).toEqual({ kept: ['plan'] });
  expect((await deps.tracker.getNote('CLAIM-30', 'plan'))?.by).toBe('Demo User');
  expect((await readGateLog(deps, 'CLAIM-30'))[0]?.what).toBe(
    'The plan on CLAIM-30 chosen as the slice’s plan',
  );

  // A story that holds none, a note that is not there, a request from another site, and a body that is not one, are refused.
  for (const body of [
    { kind: 'plan', story: 'CLAIM-32', id },
    { kind: 'plan', story: 'CLAIM-30', id: 'not-a-note' },
  ]) {
    const none = await post('/api/slices/CLAIM-30/notes/keep', body);
    expect(none.status).toBe(409);
    expect(((await none.json()) as { error: string }).error).toBe('no_such_note');
  }
  expect(
    (
      await post(
        '/api/slices/CLAIM-30/notes/keep',
        { kind: 'plan', story: 'CLAIM-30', id },
        { 'sec-fetch-site': 'cross-site' },
      )
    ).status,
  ).toBe(403);
  for (const body of [
    { kind: 'flag', story: 'CLAIM-30', id },
    { kind: 'plan', story: 'CLAIM-30' },
  ]) {
    expect((await post('/api/slices/CLAIM-30/notes/keep', body)).status).toBe(400);
  }
});

test('a write from the page carries what the page showed of the slice; when that is no longer so nothing is written and the answer says what it is now', async () => {
  const { deps, post, detail } = served();
  const shown = (await detail('CLAIM-30')).sliceShown;
  const header = (value: unknown) => ({
    'x-rangefinder-slice-shown': encodeURIComponent(JSON.stringify(value)),
  });
  const body = { text: plan('The first.'), shown: { hash: null, story: null } };
  for (const stale of [
    { ...shown, title: 'another title' },
    { ...shown, members: ['CLAIM-30', 'CLAIM-31'] },
    { ...shown, members: ['CLAIM-31', 'CLAIM-30', 'CLAIM-32'] },
    'not an object',
  ]) {
    const refused = await post('/api/slices/CLAIM-30/plan', body, header(stale));
    expect(refused.status).toBe(409);
    expect(await refused.json()).toEqual({
      error: 'grouping_changed',
      reason:
        'The stories of this slice, or its title, changed after this page was read: nothing was written. Read the page again and repeat what you did.',
      now: SHOWN,
    });
  }
  const garbled = await post('/api/slices/CLAIM-30/plan', body, { 'x-rangefinder-slice-shown': '%E0%A4%A' });
  expect(garbled.status).toBe(409);
  expect(await deps.tracker.getNote('CLAIM-30', 'plan')).toBeNull();
  expect((await post('/api/slices/CLAIM-30/plan', body, header(shown))).status).toBe(200);
  // A slice whose notes are not kept by title has nothing to compare, and is written as before.
  expect(
    (
      await post(
        // CLAIM-2, which has no plan yet: the sample's CLAIM-1 comes with one, kept and approved.
        '/api/slices/CLAIM-2/plan',
        { text: plan('Plain.', 'CLAIM-2') },
        header({ title: 'x', members: ['CLAIM-9'] }),
      )
    ).status,
  ).toBe(200);
});

test('after a title was edited across the stories, one act by a person copies every note made under the old title, and it is logged; the originals stay', async () => {
  const { deps, post, detail } = served({ kind: 'memory', groupedSlice: true, groupedNotes: 'retitled' });
  const before = await detail('CLAIM-30');
  expect(before.noteTakeUp).toMatchObject({
    title: 'see a claim chnage status as it happens',
    label: 'Take up the notes made under the title ‘see a claim chnage status as it happens’',
  });
  expect(before.noteTakeUp?.items.length).toBeGreaterThan(3);
  const apart = await deps.tracker.notesApart?.('CLAIM-30');
  const held = apart?.notCounted.map((note) => [note.on, note.id, note.marker, note.text]);
  // Another title than the one offered is refused, and so is a request from another site.
  const wrong = await post('/api/slices/CLAIM-30/notes/take-up', { title: 'export claims' });
  expect(wrong.status).toBe(409);
  expect(((await wrong.json()) as { error: string }).error).toBe('nothing_to_take_up');
  expect(
    (
      await post(
        '/api/slices/CLAIM-30/notes/take-up',
        { title: before.noteTakeUp?.title },
        { 'sec-fetch-site': 'cross-site' },
      )
    ).status,
  ).toBe(403);
  expect((await deps.tracker.notesApart?.('CLAIM-30'))?.counted).toBe(0);

  const taken = await post('/api/slices/CLAIM-30/notes/take-up', { title: before.noteTakeUp?.title });
  expect(taken.status).toBe(200);
  // Two plans, evidence and the flag are copied; the approval is not.
  expect(await taken.json()).toEqual({ copied: 4, left: 1, failed: 0 });
  // Every original is as it was, and is now marked as taken up.
  const after = await deps.tracker.notesApart?.('CLAIM-30');
  expect(after?.notCounted.map((note) => [note.on, note.id, note.marker, note.text])).toEqual(held);
  expect(
    after?.notCounted.filter((note) => note.marker !== 'plan-approval').every((note) => note.taken),
  ).toBe(true);
  expect((await readGateLog(deps, 'CLAIM-30'))[0]).toMatchObject({
    by: 'Demo User',
    what: 'Notes made under the title ‘see a claim chnage status as it happens’ taken up as copies: 4 copied, 1 not copied (an approval is never carried)',
  });
  const then = await detail('CLAIM-30');
  expect(then.noteTakeUp).toBeUndefined();
  expect(then.storyNotes?.join(' ')).not.toMatch(/not this slice’s/);
  // The newer of the two plans is still the slice's, and it is not approved.
  const plan = (await (await deps.tracker.getNote('CLAIM-30', 'plan'))?.text) ?? '';
  expect(plan).toMatch(/One subscription/);
  // Nothing is left to take up: the same request again is refused and writes nothing.
  expect((await post('/api/slices/CLAIM-30/notes/take-up', { title: before.noteTakeUp?.title })).status).toBe(
    409,
  );
});

test('the sample with notes as they stand after the stories changed: a story that left is still read, two plans are offered, and a note made under another title is said', async () => {
  const { deps, app, post, detail } = served({ kind: 'memory', groupedSlice: true, groupedNotes: true });
  const page = await detail('CLAIM-30');
  expect(page.storyNotes?.[0]).toBe(
    'CLAIM-29 is no longer shown as part of this slice; its notes are still read.',
  );
  expect(page.storyNotes?.join(' ')).toMatch(/Its plan is on CLAIM-31, and an older one on CLAIM-30/);
  expect(page.storyNotes).toContain(
    'CLAIM-32 holds a plan made under the title ‘export claims’: not this slice’s.',
  );
  expect(page.noteChoices?.map((choice) => choice.label)).toEqual([
    'Use the plan on CLAIM-31',
    'Use the plan on CLAIM-30',
    'Use the plan on CLAIM-32 made under the title ‘export claims’',
  ]);
  const plan = (await (await app.request('/api/slices/CLAIM-30/plan')).json()) as {
    plan: { plan: { approach: string }; approval: { current: boolean } };
    notices: string[];
  };
  expect(plan.plan.plan.approach).toMatch(/^One subscription/);
  expect(plan.plan.approval.current).toBe(false);
  // The evidence kept on the story that left is read: the example shows as passed in test.
  const proof = (await (await app.request('/api/slices/CLAIM-30/proof')).json()) as {
    grid: Array<{ cells: Array<{ environment: string; state: string }> }>;
  };
  expect(proof.grid[0]?.cells.find((cell) => cell.environment === 'test')?.state).toBe('passed');

  // Choosing the older, approved plan makes it the slice's: it is then the plan shown, with its own approval.
  const older = page.noteChoices?.find((choice) => choice.story === 'CLAIM-30');
  const chosen = await post('/api/slices/CLAIM-30/notes/keep', {
    kind: 'plan',
    story: 'CLAIM-30',
    id: older?.id,
  });
  expect(await chosen.json()).toEqual({ kept: ['plan'] });
  const after = (await (await app.request('/api/slices/CLAIM-30/plan')).json()) as typeof plan;
  expect(after.plan.plan.approach).toMatch(/^Poll the claim/);
  expect(after.plan.approval.current).toBe(true);
  // The newer plan is still on CLAIM-31, untouched.
  expect((await deps.tracker.getNote('CLAIM-30', 'plan'))?.stories?.others?.[0]?.text).toMatch(
    /One subscription/,
  );
});

test('a taking up is refused, and not offered, while more stories are in scope than were read: a story that still carries the title may be among them', async () => {
  const { deps, post, detail } = served({ kind: 'memory', groupedSlice: true, groupedNotes: 'retitled' });
  const inner = deps.tracker.notesApart?.bind(deps.tracker);
  deps.tracker.notesApart = async (key) => {
    const apart = (await inner?.(key)) ?? null;
    return apart ? { ...apart, incomplete: true } : null;
  };
  expect((await detail('CLAIM-30')).noteTakeUp).toBeUndefined();
  const refused = await post('/api/slices/CLAIM-30/notes/take-up', {
    title: 'see a claim chnage status as it happens',
  });
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as { error: string }).error).toBe('stories_cut');
  expect((await deps.tracker.notesApart?.('CLAIM-30'))?.counted).toBe(0);
});
