import { fileURLToPath } from 'node:url';
import type { InMemoryReleaseRecords } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { type ReleaseRecord, ReleaseRecordsResponseSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };
const NOW = new Date('2026-11-23T00:00:00.000Z');

function setup(options: { release?: Record<string, unknown>; release_on?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: options.release_on !== false },
    release: { flagLevel: 'gradual', ...options.release },
  });
  const deps: Deps = compose(config, {}, { clock: { now: () => NOW } });
  const app = createApp(deps, quiet);
  const get = async (path: string) => app.request(path);
  return { deps, app, get };
}

test('the releases, each with its slices and where each stands, from the release issues', async () => {
  const { get } = setup();
  const res = await get('/api/release-records');
  expect(res.status).toBe(200);
  const page = ReleaseRecordsResponseSchema.parse(await res.json());
  expect(page.deploymentMeaning).toBe('deployment');
  expect(page.typeSet).toBe(true);
  const pilot = page.releases.find((one) => one.name === 'Claims pilot');
  expect(pilot?.slices.map((slice) => slice.key)).toEqual(['CLAIM-1', 'CLAIM-2']);
  expect(pilot?.slices[0]).toMatchObject({ read: true, team: 'claims' });
  expect(pilot?.slices[0]?.title).toMatch(/Claim for one item/);
  // CLAIM-1 is deployed (past proved), CLAIM-2 is still being planned.
  expect(pilot?.proved).toBe(1);
  expect(page.drawn.from).toMatch(/release issues/);
  expect(page.said).toEqual([]);
});

test('one release is its own page, and one that is not there is not found', async () => {
  const { get } = setup();
  expect((await get('/api/release-records/REL-1')).status).toBe(200);
  expect((await get('/api/release-records/REL-99')).status).toBe(404);
  expect((await get('/api/release-records/not-a-key')).status).toBe(404);
});

test('with the release module off, none of it is there', async () => {
  const { get } = setup({ release_on: false });
  expect((await get('/api/release-records')).status).toBe(404);
  expect((await get('/api/release-records/REL-1')).status).toBe(404);
});

test('a release with no slices and a slice in two releases are each said plainly, and the slice is shown under both', async () => {
  const { deps, get } = setup();
  const seed = (deps.releaseRecords as InMemoryReleaseRecords & { _seed?: never }) ? null : null;
  void seed;
  const records = deps.releaseRecords as InMemoryReleaseRecords;
  const original = records.list.bind(records);
  const extra: ReleaseRecord[] = [
    {
      key: 'REL-2',
      name: 'Renewals',
      url: null,
      outcome: '',
      owner: null,
      neededBy: null,
      sliceKeys: ['CLAIM-2'],
      status: 'Open',
      done: false,
    },
    {
      key: 'REL-3',
      name: 'Empty',
      url: null,
      outcome: '',
      owner: null,
      neededBy: null,
      sliceKeys: [],
      status: 'Open',
      done: false,
    },
  ];
  records.list = async () => {
    const list = await original();
    return { ...list, releases: [...list.releases, ...extra] };
  };
  const page = ReleaseRecordsResponseSchema.parse(await (await get('/api/release-records')).json());
  expect(page.said.join('\n')).toMatch(
    /CLAIM-2 is in two releases, Claims pilot \(REL-1\) and Renewals \(REL-2\)/,
  );
  expect(page.said.join('\n')).toMatch(/The release Empty \(REL-3\) holds no slices/);
  const two = page.releases.find((one) => one.key === 'REL-2');
  expect(two?.slices.map((slice) => slice.key)).toEqual(['CLAIM-2']);
});

test('a slice a release names that is not among those read is shown as not read, never dropped', async () => {
  const { deps, get } = setup();
  const records = deps.releaseRecords as InMemoryReleaseRecords;
  const original = records.list.bind(records);
  records.list = async () => {
    const list = await original();
    return {
      ...list,
      releases: list.releases.map((one) => ({ ...one, sliceKeys: [...one.sliceKeys, 'CLAIM-9999'] })),
    };
  };
  const page = ReleaseRecordsResponseSchema.parse(await (await get('/api/release-records')).json());
  const line = page.releases[0]?.slices.find((slice) => slice.key === 'CLAIM-9999');
  expect(line).toMatchObject({ read: false, title: '', stage: null });
  expect(page.notes.join(' ')).toMatch(/1 slice linked to a release is not among the slices read/);
});

test('with no release issue type set, the page says so and shows no release', async () => {
  const { deps, get } = setup();
  const records = deps.releaseRecords as InMemoryReleaseRecords;
  records.list = async () => ({
    releases: [],
    notes: ['No release issue type is set (tracker.releases.issueType), so no release can be read.'],
  });
  const page = ReleaseRecordsResponseSchema.parse(await (await get('/api/release-records')).json());
  expect(page.releases).toEqual([]);
  expect(page.typeSet).toBe(false);
  expect(page.notes).toEqual([
    'No release issue type is set (tracker.releases.issueType), so no release can be read.',
  ]);
});

test('an outage of the tracker is said as one, and nothing is shown as if it were read', async () => {
  const { deps, get } = setup();
  (deps.releaseRecords as InMemoryReleaseRecords).failNextCall();
  const res = await get('/api/release-records');
  expect(res.status).toBe(502);
});
