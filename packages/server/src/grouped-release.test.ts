import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { ReleasePackResponseSchema } from '@rangefinder-dev/core';
import { readDecisions } from '@rangefinder-dev/release';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

/*
 * A release whose tickets include stories of a slice shown from several stories: the stories are
 * folded into their slice. The sample's CLAIM-30 is such a slice, from CLAIM-30, CLAIM-31 and
 * CLAIM-32; release 2026.12 carries CLAIM-30 and CLAIM-31, and CLAIM-31 carries the dark label.
 */

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_TYPE = { 'content-type': 'application/json' };
const RELEASE = '/api/releases/rel-2026-12';

function setup(change: (deps: Deps) => void = () => undefined) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true },
    release: { flagLevel: 'gradual' },
    tracker: { kind: 'memory', groupedSlice: true },
  });
  const deps: Deps = compose(config, {});
  change(deps);
  const app = createApp(deps, { logError: () => undefined, releasePack: { keptMs: 0 } });
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) });
  const pack = async () => ReleasePackResponseSchema.parse(await (await app.request(RELEASE)).json());
  return { deps, app, post, pack };
}

test('the stories of one slice are one item, in one group, under the slice’s key, with each story listed', async () => {
  const { pack } = setup();
  const page = await pack();
  const keys = page.items.map((item) => item.key);
  expect(keys.filter((key) => key === 'CLAIM-30')).toHaveLength(1);
  expect(keys).not.toContain('CLAIM-31');
  const item = page.items.find((one) => one.key === 'CLAIM-30');
  expect(item).toMatchObject({
    kind: 'slice',
    title: 'See a claim change status as it happens',
    stage: 'ready',
    sliceKey: null,
  });
  expect(item?.stories).toEqual([
    {
      key: 'CLAIM-30',
      title: '[iOS] See a claim change status as it happens',
      url: null,
      inRelease: true,
      dark: false,
    },
    {
      key: 'CLAIM-31',
      title: '[And] See a claim change status as it happens',
      url: null,
      inRelease: true,
      dark: true,
    },
    {
      key: 'CLAIM-32',
      title: '[Web] See a claim change status as it happens',
      url: null,
      inRelease: false,
      dark: null,
    },
  ]);
  // The tickets of the release are still every ticket: a decision rests on all of them.
  expect(page.tickets).toEqual(expect.arrayContaining(['CLAIM-30', 'CLAIM-31']));
  // No line says such slices are listed story by story any more.
  expect(page.notes.join(' ')).not.toMatch(/story by story|Nothing can be recorded/i);
});

test('only some stories carry the release, and the dark label is on some only: both are said, and the slice is not dark', async () => {
  const { pack } = setup();
  const item = (await pack()).items.find((one) => one.key === 'CLAIM-30');
  expect(item?.dark).toBe(false);
  expect(item?.group).toBe('attention');
  expect(item?.reason).toContain(
    'Of its 3 stories, CLAIM-30 and CLAIM-31 carry this release; CLAIM-32 does not.',
  );
  expect(item?.reason).toContain(
    'CLAIM-31 carries the dark label and CLAIM-30 does not: the slice is counted as dark only when every one of its stories in the release is.',
  );
});

test('a slice is dark when every one of its stories in the release is', async () => {
  const { pack, post } = setup((deps) => {
    const releases = deps.releases;
    if (!releases) throw new Error('no releases');
    const inner = releases.listTickets.bind(releases);
    releases.listTickets = async (id) => {
      const list = await inner(id);
      for (const ticket of list?.tickets ?? []) if (ticket.key === 'CLAIM-30') ticket.dark = true;
      return list;
    };
  });
  // Recorded as off: with a gradual flag, dark and a recorded state that is not on for customers.
  await post('/api/slices/CLAIM-30/proof/flag', {
    rung: 'off',
    audience: null,
    note: 'Merged dark.',
    rehearsed: null,
    rehearsalNote: '',
    reason: null,
  });
  const item = (await pack()).items.find((one) => one.key === 'CLAIM-30');
  expect(item?.dark).toBe(true);
  expect(item?.group).toBe('dark');
  expect(item?.reason).not.toMatch(/does not: the slice is counted as dark only/);
});

test('evidence, the flag and the decision are the slice’s: read once, and a decision is written once, on the story it is shown under', async () => {
  const { deps, pack, post } = setup();
  await post('/api/slices/CLAIM-31/proof/evidence', {
    exampleId: 'CLAIM-30-E1',
    environment: 'production',
    result: 'passed',
    flag: 'on',
    note: '',
  });
  const page = await pack();
  const item = page.items.find((one) => one.key === 'CLAIM-30');
  expect(item?.proved?.state).not.toBe('n/a');
  const writes: string[] = [];
  const writer = deps.trackerWriter;
  if (!writer) throw new Error('no writer');
  const inner = writer.upsertNote.bind(writer);
  writer.upsertNote = async (key, input) => {
    if (input.marker === 'release-decision') writes.push(key);
    return inner(key, input);
  };
  const res = await post(`${RELEASE}/decision`, {
    decision: 'do-not-release',
    reason: 'Android is not proved.',
    packHash: page.hash,
  });
  expect(res.status).toBe(200);
  // QUOTE-5 is the other slice of the release; CLAIM-30 once, and never CLAIM-31.
  expect(writes.sort()).toEqual(['CLAIM-30', 'QUOTE-5']);
  expect((await readDecisions(deps.tracker, 'CLAIM-31')).decisions).toHaveLength(1);
  const after = ReleasePackResponseSchema.parse(await res.json());
  expect(after.decisions[0]).toMatchObject({ slices: 2, of: 2, current: true });
});

test('a release with no such slice is exactly what it was', async () => {
  const { app } = setup();
  const page = ReleasePackResponseSchema.parse(await (await app.request('/api/releases/rel-2026-11')).json());
  expect(page.items.every((item) => item.stories === undefined)).toBe(true);
  expect(page.items.map((item) => item.key)).toEqual(
    expect.arrayContaining(['CLAIM-1', 'CLAIM-6', 'QUOTE-3', 'QUOTE-4']),
  );
});
