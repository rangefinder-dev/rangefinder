import { fileURLToPath } from 'node:url';
import { SAMPLE_TODAY, storeOf } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  ReleaseRecordsResponseSchema,
  RoadmapResponseSchema,
  SliceCardNoteSchema,
  SliceCardResponseSchema,
  SliceCardsResponseSchema,
  sliceCardNoteLines,
  type User,
} from '@rangefinder-dev/core';
import { structuredNoteText } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { SLICE_CARD_MARKER } from './slicing.js';

// A slice takes its needed-by point from its release. The sample's release, Claims pilot (REL-1),
// is needed by 15 December and holds CLAIM-1 and CLAIM-2.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_TYPE = { 'content-type': 'application/json' };
const NOW = new Date(SAMPLE_TODAY);

function setup(release: Record<string, unknown> = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true, reporting: true },
    release: { flagLevel: 'gradual', ...release },
  });
  const deps: Deps = compose(config, {}, { clock: { now: () => NOW } });
  deps.identity = {
    identify: async (): Promise<User | null> => ({ id: 'ana', name: 'Ana Lima', email: 'ana@example.test' }),
  };
  const app = createApp(deps, { logError: () => undefined, reporting: { keptMs: 0 } });
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) });
  const card = async (key: string) =>
    SliceCardResponseSchema.parse(await (await app.request(`/api/slices/${key}/card`)).json());
  // A card written before a slice's needed-by was worked out from its release: it can no longer be
  // written through the page, so it is put on the ticket as the old page would have.
  const legacy = async (key: string, neededBy: { name: string; date: string }) => {
    const note = SliceCardNoteSchema.parse({
      version: 1,
      sliceKey: key,
      neededBy,
      by: 'Ana Lima',
      at: '2026-11-01T09:00:00.000Z',
    });
    const words = sliceCardNoteLines(note);
    await deps.trackerWriter?.upsertNote(key, {
      marker: SLICE_CARD_MARKER,
      text: structuredNoteText(words.summary, note, words.more),
      actor: { id: 'ana', name: 'Ana Lima', email: 'ana@example.test' },
    });
    deps.tracker.forgetNotes?.();
  };
  return { deps, app, post, card, legacy };
}

test('the slice card says where its needed-by comes from: its release', async () => {
  const { card } = setup();
  expect(await card('CLAIM-1')).toMatchObject({
    neededByRelease: { release: 'REL-1', name: 'Claims pilot', date: '2026-12-15' },
    neededByException: null,
  });
});

test('a card needed-by earlier than its release is shown as an exception, advice only; the release date is held against the forecast', async () => {
  const { legacy, card } = setup();
  await legacy('CLAIM-2', { name: 'Pilot start', date: '2026-12-01' });
  const page = await card('CLAIM-2');
  expect(page.card?.neededBy).toEqual({ name: 'Pilot start', date: '2026-12-01' });
  expect(page.neededByException).toMatch(
    /^Earlier than its release: the slice card says needed by 2026-12-01/,
  );
  expect(page.neededByRelease?.date).toBe('2026-12-15');
  // Whatever is said of the date is said of the release's, not the card's.
  expect(page.neededBySaid ?? '').not.toMatch(/1 Dec/);
});

test('a card needed-by that is not earlier than its release is no exception', async () => {
  const { legacy, card } = setup();
  await legacy('CLAIM-2', { name: 'Pilot start', date: '2027-02-01' });
  expect((await card('CLAIM-2')).neededByException).toBeNull();
});

test('a slice in no release keeps the card it always had, and says nothing of a release', async () => {
  const { legacy, card } = setup();
  await legacy('CLAIM-5', { name: 'Audit', date: '2027-02-01' });
  expect(await card('CLAIM-5')).toMatchObject({ neededByRelease: null, neededByException: null });
});

test('on a site where a fix version still means a release, nothing is taken from release issues', async () => {
  const { legacy, card } = setup({ deploymentMeaning: 'release' });
  await legacy('CLAIM-2', { name: 'Pilot start', date: '2026-12-01' });
  expect(await card('CLAIM-2')).toMatchObject({ neededByRelease: null, neededByException: null });
});

test('the roadmap shows a slice with its release needed-by though its card has none, and the boards say where it stands against it', async () => {
  const { app } = setup();
  const roadmap = RoadmapResponseSchema.parse(await (await app.request('/api/roadmap')).json());
  const slice = [...roadmap.now.slices, ...roadmap.next.slices].find((one) => one.key === 'CLAIM-1');
  expect(slice?.neededBy).toEqual({ name: 'Claims pilot', date: '2026-12-15', source: 'release' });
  expect(roadmap.now.releases?.[0]).toMatchObject({
    key: 'REL-1',
    name: 'Claims pilot',
    neededBy: '2026-12-15',
  });
  const cards = SliceCardsResponseSchema.parse(
    await (await app.request('/api/slice-cards?keys=CLAIM-1,CLAIM-2')).json(),
  );
  expect(cards.neededByRelease?.['CLAIM-1']).toEqual({
    release: 'REL-1',
    name: 'Claims pilot',
    date: '2026-12-15',
  });
});

test('the release page carries its forecast, from the pooled rate of the teams that own its slices', async () => {
  const { app } = setup();
  const page = ReleaseRecordsResponseSchema.parse(await (await app.request('/api/release-records')).json());
  const pilot = page.releases.find((one) => one.key === 'REL-1');
  expect(pilot?.forecast?.remaining).toBe(1);
  expect(pilot?.forecast?.whose).toEqual(['claims']);
  expect(pilot?.forecast?.words).toMatch(
    /^(Forecast from the pooled weekly proved rate of the claims team|No forecast: )/,
  );
});

test('without Reporting the release page says the forecast comes from it, and shows no date', async () => {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true },
    release: { flagLevel: 'gradual' },
  });
  const deps = compose(config, {}, { clock: { now: () => NOW } });
  const app = createApp(deps, { logError: () => undefined });
  const page = ReleaseRecordsResponseSchema.parse(await (await app.request('/api/release-records')).json());
  expect(page.releases[0]?.forecast?.words).toBe(
    'No forecast: it comes from Reporting, which is switched off here.',
  );
  expect(page.releases[0]?.forecast?.range).toBeNull();
});

test('the roadmap line of a release holding slices of two teams counts the slices of every team, and says how many it did not read', async () => {
  const { app, deps } = setup();
  const seed = storeOf(deps.tracker)?.seed;
  const held = seed?.releaseRecords?.find((one) => one.key === 'REL-1');
  if (!held) throw new Error('the sample has REL-1');
  // QUOTE-3 is a slice of the sales team; NOPE-9 is linked and not among the slices read.
  held.sliceKeys = ['CLAIM-1', 'CLAIM-2', 'QUOTE-3', 'NOPE-9'];
  const roadmap = RoadmapResponseSchema.parse(await (await app.request('/api/roadmap?team=claims')).json());
  const line = roadmap.now.releases?.find((one) => one.key === 'REL-1');
  expect(line?.total).toBe(3);
  expect(line?.notCounted).toBe(1);
});
