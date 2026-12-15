import { AuthoringRefusedError, type PersonCredential } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { InMemoryTracker } from './memory-tracker.js';
import { InMemoryTrackerAuthoring } from './memory-tracker-authoring.js';
import { sampleData } from './sample-data.js';

const as: PersonCredential = { authorization: async () => 'Basic c2FtcGxl' };
const actor = { id: 'u1', name: 'Ada', email: 'ada@example.com', role: 'member' } as never;

function make() {
  const tracker = new InMemoryTracker(sampleData(new Date('2026-11-23T00:00:00.000Z')));
  return { tracker, authoring: new InMemoryTrackerAuthoring(tracker) };
}
async function code(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof AuthoringRefusedError) return error.code;
    throw error;
  }
  return 'not refused';
}

test('a feature and a slice under it are made, and the tracker then reads them', async () => {
  const { tracker, authoring } = make();
  const feature = await authoring.createFeature({ actor, as, title: '  Claims status  ' });
  expect((await tracker.getFeature(feature.key))?.title).toBe('Claims status');
  const slice = await authoring.createSlice({
    actor,
    as,
    featureKey: feature.key,
    title: ' See status ',
    outcome: ' A claimant sees where the claim is. ',
  });
  const read = await tracker.getSlice(slice.key);
  expect(read).toMatchObject({
    title: 'See status',
    featureKey: feature.key,
    intent: 'A claimant sees where the claim is.',
  });
});

test("a slice takes the owning team its feature's other slices have", async () => {
  const { tracker, authoring } = make();
  const feature = (await tracker.listFeatures()).features.find((f) => f.slices > 0)?.feature;
  expect(feature).toBeDefined();
  const sibling = (await tracker.listSlices({})).slices.find(
    (s) => s.featureKey === feature?.key && s.owningTeam !== null,
  );
  const made = await authoring.createSlice({
    actor,
    as,
    featureKey: feature?.key as string,
    title: 't',
    outcome: 'o',
  });
  expect((await tracker.getSlice(made.key))?.owningTeam).toBe(sibling?.owningTeam);
});

test('titles are checked before anything is written', async () => {
  const { tracker, authoring } = make();
  const before = (await tracker.listFeatures()).features.length;
  expect(await code(authoring.createFeature({ actor, as, title: '   ' }))).toBe('title_empty');
  expect(await code(authoring.createFeature({ actor, as, title: 'x'.repeat(256) }))).toBe('title_too_long');
  expect((await tracker.listFeatures()).features).toHaveLength(before);
});

test('an edit changes the title and outcome of a slice, and only a slice', async () => {
  const { tracker, authoring } = make();
  const [first] = (await tracker.listSlices({})).slices;
  await authoring.updateSlice({ actor, as, key: first?.key as string, title: ' Renamed ', outcome: 'New.' });
  expect(await tracker.getSlice(first?.key as string)).toMatchObject({ title: 'Renamed', intent: 'New.' });
  const feature = (await tracker.listFeatures()).features[0]?.feature;
  expect(await code(authoring.updateSlice({ actor, as, key: feature?.key as string, title: 'x' }))).toBe(
    'not_a_slice',
  );
});

test('a delete needs the key typed again, refuses non-slices and slices with tasks, and then deletes', async () => {
  const { tracker, authoring } = make();
  const made = await authoring.createSlice({
    actor,
    as,
    featureKey: (await tracker.listFeatures()).features[0]?.feature.key as string,
    title: 't',
    outcome: 'o',
  });
  expect(await code(authoring.deleteSlice({ actor, as, key: made.key, confirmKey: 'x' }))).toBe(
    'confirm_mismatch',
  );
  expect(await tracker.getSlice(made.key)).not.toBeNull();
  const featureKey = (await tracker.listFeatures()).features[0]?.feature.key as string;
  expect(await code(authoring.deleteSlice({ actor, as, key: featureKey, confirmKey: featureKey }))).toBe(
    'not_a_slice',
  );
  await authoring.deleteSlice({ actor, as, key: made.key, confirmKey: made.key });
  expect(await tracker.getSlice(made.key)).toBeNull();
});

test('a slice that has tasks is refused and left whole', async () => {
  const { tracker, authoring } = make();
  const key = 'CLAIM-3';
  expect((await tracker.listTasks(key)).tasks.length).toBeGreaterThan(0);
  expect(await code(authoring.deleteSlice({ actor, as, key, confirmKey: key }))).toBe('has_sub_tasks');
  expect(await tracker.getSlice(key)).not.toBeNull();
});

test('a new feature and a new slice never share a key', async () => {
  const { authoring } = make();
  const feature = await authoring.createFeature({ actor, as, title: 'One' });
  const slice = await authoring.createSlice({
    actor,
    as,
    featureKey: feature.key,
    title: 'Two',
    outcome: 'Three',
  });
  expect(slice.key).not.toBe(feature.key);
  const next = await authoring.createFeature({ actor, as, title: 'Four' });
  expect([feature.key, slice.key]).not.toContain(next.key);
});

test('a feature says the owning team its slices have, and none when they have none', async () => {
  const { tracker, authoring } = make();
  const feature = (await tracker.listFeatures()).features.find((f) => f.slices > 0)?.feature;
  const sibling = (await tracker.listSlices({})).slices.find(
    (s) => s.featureKey === feature?.key && s.owningTeam !== null,
  );
  expect((await tracker.getFeature(feature?.key as string))?.owningTeam).toBe(sibling?.owningTeam);
  const bare = await authoring.createFeature({ actor, as, title: 'No team yet' });
  expect(await tracker.getFeature(bare.key)).not.toHaveProperty('owningTeam');
});

test('a slice made here has a place in the order, after the others, so it can be moved', async () => {
  const { tracker, authoring } = make();
  const feature = (await tracker.listFeatures()).features.find((f) => f.slices > 0)?.feature;
  const made = await authoring.createSlice({
    actor,
    as,
    featureKey: feature?.key as string,
    title: 't',
    outcome: 'o',
  });
  const own = await tracker.getSlice(made.key);
  expect(own?.rank).toBeTruthy();
  const others = (await tracker.listSlices({})).slices.filter((s) => s.key !== made.key && s.rank !== null);
  expect(others.length).toBeGreaterThan(0);
  expect(others.every((s) => (s.rank as string) < (own?.rank as string))).toBe(true);
});
