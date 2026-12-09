import { fileURLToPath } from 'node:url';
import {
  InMemoryReleases,
  InMemoryTracker,
  InMemoryTrackerWriter,
  sampleData,
} from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { makeExample, ReleasePackResponseSchema } from '@rangefinder-dev/core';
import { keepDecision, readDecisions } from '@rangefinder-dev/release';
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
    stage: 'planning',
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

/** A release of `count` slices, each shown from two stories, both of which carry it. */
function many(count: number) {
  const seed = sampleData(undefined, { release: true });
  const stories: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const [lead, other] = [`CLAIM-${200 + i * 2}`, `CLAIM-${201 + i * 2}`];
    seed.slices.push({
      key: lead,
      title: `Work ${i}`,
      featureKey: 'CLAIM',
      stage: 'ready',
      intent: '',
      intentBlocks: [],
      examples: [makeExample(`${lead}-E1`, 'a', 'b', 'c')],
      owningTeam: 'claims',
      updatedAt: '2026-11-20T02:00:00.000Z',
      blockers: [],
      url: null,
      rank: null,
      grouped: { from: [lead, other] },
    });
    const story = { sliceKey: lead, blockers: [], url: null, stage: 'ready' as const, repo: null };
    seed.tasks.push(
      { ...story, key: lead, title: `[iOS] Work ${i}` },
      { ...story, key: other, title: `[And] Work ${i}` },
    );
    stories.push(lead, other);
  }
  if (!seed.releases) throw new Error('no releases in the sample');
  seed.releases.tickets['rel-2026-12'] = stories;
  const tracker = new InMemoryTracker(seed);
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true },
    release: { flagLevel: 'gradual' },
  });
  const composed = compose(config, {});
  const asked: string[] = [];
  const counting = new Proxy(tracker, {
    get(target, property) {
      if (property === 'getSlice') {
        return (key: string) => {
          asked.push(key);
          return target.getSlice(key);
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const deps: Deps = {
    ...composed,
    tracker: counting,
    trackerWriter: new InMemoryTrackerWriter(tracker),
    releases: new InMemoryReleases(tracker, { darkLabel: 'dark' }),
  };
  const app = createApp(deps, { logError: () => undefined, releasePack: { keptMs: 0 } });
  const pack = async () => ReleasePackResponseSchema.parse(await (await app.request(RELEASE)).json());
  return { pack, asked, tracker };
}

test('stories are folded into slices first, and the bound of thirty is on slices: sixteen slices of two stories are all read, each once', async () => {
  const { pack, asked } = many(16);
  const page = await pack();
  expect(page.items).toHaveLength(16);
  expect(page.items.every((item) => item.stories?.length === 2)).toBe(true);
  expect(page.notes.join(' ')).not.toMatch(/Only 30 slices/);
  // Every one was read in full (its proof is known to be absent, not unread), and each slice once.
  expect(page.items.every((item) => item.proved !== null)).toBe(true);
  expect(asked).toHaveLength(16);
  expect(new Set(asked).size).toBe(16);
  expect(page.canDecide).toBe(true);
});

test('past thirty slices the rest are said to be unread, by slices and not by story tickets', async () => {
  const { pack, asked } = many(31);
  const page = await pack();
  expect(page.items).toHaveLength(31);
  expect(asked).toHaveLength(30);
  expect(page.notes.join(' ')).toMatch(/Only 30 slices of a release are read in full: 1 more/);
});

test('a story in the release that no slice can be read for is said, with why, and left out: the rest is decided, and the count says which was not and why', async () => {
  const { pack, post, deps } = setup((made) => {
    const tracker = made.tracker;
    const inner = tracker.slicesOf?.bind(tracker);
    // As a tracker whose reading of the stories does not hold CLAIM-31, and that no note names.
    tracker.slicesOf = async (tickets) =>
      (await (inner?.(tickets) ?? Promise.resolve(tickets.map((ticket) => ticket.key)))).map((slice, at) =>
        tickets[at]?.key === 'CLAIM-31' ? null : slice,
      );
  });
  const page = await pack();
  const keys = page.items.map((item) => item.key);
  expect(keys.filter((key) => key === 'CLAIM-30')).toHaveLength(1);
  expect(keys.filter((key) => key === 'CLAIM-31')).toHaveLength(1);
  const apart = page.items.find((item) => item.key === 'CLAIM-31');
  expect(apart?.group).toBe('attention');
  expect(apart?.reason).toMatch(
    /CLAIM-31 is not among the stories that are read .*nothing kept on it can be read, and nothing can be kept on it/,
  );
  expect(page.leftOut?.map((one) => one.key)).toEqual(['CLAIM-31']);
  expect(page.canDecide).toBe(true);
  const done = await post(`${RELEASE}/decision`, { decision: 'release', reason: 'x', packHash: page.hash });
  expect(done.status).toBe(200);
  const after = ReleasePackResponseSchema.parse(await done.json());
  expect(after.leftOut?.map((one) => one.key)).toEqual(['CLAIM-31']);
  expect(after.decisions[0]).toMatchObject({ current: true });
  expect(after.decisions[0]?.slices).toBe(after.decisions[0]?.of);
  expect((await readDecisions(deps.tracker, 'CLAIM-30')).decisions).toHaveLength(1);
});

test('whether a slice is merged goes by its stories that are in the release, not by the ones that are not', async () => {
  const { pack } = setup((made) => {
    const sourceControl = made.sourceControl;
    if (!sourceControl) throw new Error('no source control');
    sourceControl.findPullRequests = async (repo, query) => ({
      truncated: false,
      matches: (query.mentions ?? []).includes('CLAIM-32')
        ? [
            {
              mentions: ['CLAIM-32'],
              pullRequest: {
                repo,
                number: 7,
                title: 'Web',
                state: 'open',
                mergeCommitSha: null,
              } as never,
            },
          ]
        : [],
    });
  });
  const item = (await pack()).items.find((one) => one.key === 'CLAIM-30');
  // CLAIM-32 is not in the release: its open pull request says nothing of what the release holds.
  expect(item?.merged.state).not.toBe('open');
});

test('decisions that were let go to keep a slice’s note within its bound are said on the release, with the bound', async () => {
  const { pack, deps } = setup();
  const writer = deps.trackerWriter;
  if (!writer) throw new Error('no writer');
  const actor = { id: 'u', name: 'Ana Lima', email: 'ana@example.test' };
  const page = await pack();
  for (let i = 0; i < 22; i += 1) {
    await keepDecision(
      { tracker: deps.tracker, writer },
      'CLAIM-30',
      {
        release: `2026.${i}`,
        versionId: `rel-old-${i}`,
        decision: 'release',
        reason: 'Go.',
        by: 'Ana Lima',
        email: 'ana@example.test',
        at: `2026-10-${String(i + 1).padStart(2, '0')}T10:00:00.000Z`,
        // Each on a pack of its own: only a decision on the pack in hand is never let go.
        packHash: i.toString(16).padStart(2, '0').repeat(32),
        tickets: ['CLAIM-30'],
      },
      actor,
    );
  }
  expect(page.notes.join(' ')).not.toMatch(/no longer kept/);
  expect((await pack()).notes).toContain(
    'CLAIM-30: 2 older release decisions are no longer kept on this slice. Its note holds the newest 20, and every decision on the pack in hand.',
  );
});
