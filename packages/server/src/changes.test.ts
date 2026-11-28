import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { type ChangesResponse, ChangesResponseSchema, type FlagStep } from '@rangefinder-dev/core';
import { PortUnavailableError, type SourceControl } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { FreshAsks, freshRefusedNote, MAX_FRESH_A_MINUTE } from './changes.js';

// "What changed recently": the first question when something goes wrong.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = new Date('2026-11-23T12:00:00.000Z');
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();
const SHA = 'a'.repeat(40);

const pull = (number: number, over: Record<string, unknown> = {}) => ({
  repo: 'insurer/claims-service',
  number,
  title: `CLAIM-11 the claims table ${number}`,
  body: '',
  author: 'someone-who-merged',
  state: 'merged',
  draft: false,
  baseRef: 'main',
  headRef: 'claim-11',
  headSha: SHA,
  url: `https://github.example.com/insurer/claims-service/pull/${number}`,
  updatedAt: ago(2),
  mergedAt: ago(2),
  ...over,
});
const step = (rung: FlagStep['rung'], at: string): FlagStep => ({
  rung,
  audience: null,
  at,
  by: 'Priya Nair',
  note: 'Switched by Priya',
  rehearsed: null,
  rehearsalNote: '',
  advice: [],
  reason: null,
});

function setup(
  options: {
    modules?: Record<string, boolean>;
    pulls?: Array<ReturnType<typeof pull>> | 'none' | 'down';
    operate?: Record<string, unknown>;
    /** Release days, each a version marked released on that day. */
    releasedOn?: string[];
  } = {},
) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true, operate: true, ...options.modules },
    release: { flagLevel: 'gradual' },
    ...(options.operate ? { operate: options.operate } : {}),
  });
  const composed = compose(config, {});
  const asked: Array<{ repo: string; mentions: readonly string[] }> = [];
  /** How many times the tracker was told to forget what it holds, and the clock a test may move. */
  const forgot = { times: 0 };
  const clock = { ms: NOW.getTime() };
  const sourceControl =
    options.pulls === 'none'
      ? null
      : (Object.assign(Object.create(null) as object, composed.sourceControl, {
          findPullRequests: async (repo: string, query: { mentions: readonly string[] }) => {
            asked.push({ repo, mentions: query.mentions });
            if (options.pulls === 'down') throw new PortUnavailableError('source-control');
            if (repo !== 'insurer/claims-service') return { matches: [], truncated: false };
            return {
              matches: (options.pulls ?? [pull(17)]).map((pullRequest) => ({
                pullRequest,
                mentions: ['CLAIM-11'],
              })),
              truncated: false,
            };
          },
        }) as SourceControl);
  const stageHistory = async () => ({
    items: [
      {
        key: 'QUOTE-6',
        kind: 'slice',
        owningTeam: 'sales',
        transitions: [
          { stage: 'ready-for-release', at: ago(400) },
          { stage: 'released', at: ago(30) },
        ],
        partial: false,
      },
      {
        key: 'CLAIM-1',
        kind: 'slice',
        owningTeam: 'claims',
        // Where it stood when first seen is no move.
        transitions: [{ stage: 'released', at: ago(5) }],
        partial: false,
      },
    ],
    since: ago(168),
    notes: [],
    defectsRead: false,
  });
  const deps = {
    ...composed,
    tracker: new Proxy(composed.tracker, {
      get: (target, name) =>
        name === 'forget'
          ? () => {
              forgot.times += 1;
            }
          : name === 'stageHistory'
            ? stageHistory
            : (Reflect.get(target, name, target)?.bind?.(target) ?? Reflect.get(target, name, target)),
    }),
    sourceControl,
    clock: { now: () => new Date(clock.ms) },
    releases: {
      darkLabel: 'dark',
      listVersions: async () => ({
        versions: options.releasedOn
          ? options.releasedOn.map((day, n) => ({
              id: `rel-${n}`,
              name: `on ${day}`,
              released: true,
              releaseDate: day,
              description: '',
            }))
          : [
              { id: 'rel-1', name: '2026.11', released: true, releaseDate: '2026-11-22', description: '' },
              { id: 'rel-0', name: '2026.10', released: true, releaseDate: '2026-10-01', description: '' },
              { id: 'rel-2', name: '2026.12', released: false, releaseDate: '2026-11-23', description: '' },
            ],
        notes: [],
      }),
      listTickets: async () => null,
      darkAmong: async () => [],
    },
    flags: {
      read: async (key: string) => ({
        source: 'recorded',
        steps:
          key === 'CLAIM-1'
            ? [step('off', ago(500)), step('testers', ago(50)), step('everyone', ago(3))]
            : [],
      }),
    },
  } as unknown as Deps;
  const app = createApp(deps, { logError: () => undefined });
  const get = async (path: string) => {
    const res = await app.request(path);
    return { status: res.status, body: (await res.json()) as ChangesResponse & { error?: string } };
  };
  return { get, asked, forgot, clock };
}

test('lists, newest first, the merges to the main line, the releases, the flag steps and the moves to Released of the window, each with when, what, the slice in plain words and a link out', async () => {
  const { get } = setup();
  const said = await get('/api/changes?window=3d');
  expect(said.status).toBe(200);
  const changes = ChangesResponseSchema.parse(said.body);
  expect(changes.window).toBe('3d');
  expect(changes.since).toBe(ago(72));
  expect(changes.lines).toEqual([
    {
      at: ago(2),
      kind: 'merge',
      what: 'Merged to main in insurer/claims-service: pull request #17, "CLAIM-11 the claims table 17"',
      about:
        'CLAIM-11, a task of Claim for one item with a photo of the receipt (CLAIM-1), part of Make a claim',
      url: 'https://github.example.com/insurer/claims-service/pull/17',
    },
    {
      at: ago(3),
      kind: 'flag-step',
      what: 'Flag recorded as on for everyone',
      about: 'Claim for one item with a photo of the receipt (CLAIM-1), part of Make a claim',
      url: '/slices/CLAIM-1',
    },
    {
      at: ago(30),
      kind: 'released',
      what: 'Moved to Released',
      about: expect.stringMatching(/ \(QUOTE-6\)/),
      url: '/slices/QUOTE-6',
    },
    {
      at: '2026-11-22T00:00:00.000Z',
      dayOnly: true,
      day: '2026-11-22',
      kind: 'release',
      what: 'Release 2026.11 marked released in the tracker on 2026-11-22',
      about: null,
      url: '/releases/rel-1',
    },
    {
      at: ago(50),
      kind: 'flag-step',
      what: 'Flag recorded as on for testers',
      about: 'Claim for one item with a photo of the receipt (CLAIM-1), part of Make a claim',
      url: '/slices/CLAIM-1',
    },
  ]);
  expect(changes.notShown).toBe(0);
  expect(changes.cannotSee[0]).toMatch(/^Deployments: Rangefinder is told of none/);
});

test('no people are on the list: not who merged, not who recorded a step, and nothing they wrote in a note', async () => {
  const { get } = setup();
  const text = JSON.stringify((await get('/api/changes?window=7d')).body);
  for (const name of ['someone-who-merged', 'Priya', 'Demo User', 'Ana Lima'])
    expect(text).not.toContain(name);
});

test('the window is one of three; 24 hours when none is asked; anything else is refused', async () => {
  const { get } = setup();
  const day = (await get('/api/changes')).body;
  expect(day.window).toBe('24h');
  // A release has a day and no time: the day the window touches counts.
  expect(day.lines.map((line) => line.kind)).toEqual(['merge', 'flag-step', 'release']);
  expect((await get('/api/changes?window=7d')).body.lines.length).toBeGreaterThan(day.lines.length);
  expect((await get('/api/changes?window=30d')).status).toBe(400);
});

test('only merges to the main line, merged, and inside the window; the main line is what the config names', async () => {
  const pulls = [
    pull(1),
    pull(2, { state: 'open' }),
    pull(3, { state: 'closed' }),
    pull(4, { baseRef: 'release/1.2' }),
    pull(5, { updatedAt: ago(100), mergedAt: ago(100) }),
    pull(6, { baseRef: 'trunk' }),
  ];
  const merges = async (operate?: Record<string, unknown>) =>
    (await setup({ pulls, ...(operate ? { operate } : {}) }).get('/api/changes?window=3d')).body.lines
      .filter((line) => line.kind === 'merge')
      .map((line) => line.what.match(/#(\d+)/)?.[1]);
  expect(await merges()).toEqual(['1']);
  expect(await merges({ mainLine: ['trunk'] })).toEqual(['6']);
});

test('with source control not connected, or not answering, the other kinds still show and the page says merges are not listed', async () => {
  for (const pulls of ['none', 'down'] as const) {
    const { get } = setup({ pulls });
    const said = (await get('/api/changes?window=3d')).body;
    expect(said.lines.map((line) => line.kind)).toEqual(['flag-step', 'released', 'release', 'flag-step']);
    expect(said.notes).toContain(
      pulls === 'none'
        ? 'Source control is not connected here, so merges are not listed.'
        : 'Source control could not be reached, so merges are not listed.',
    );
  }
});

test("a team sees its own slices: their merges, flag steps and moves; releases are the project's and are listed for every team, saying so", async () => {
  const { get, asked } = setup();
  const sales = (await get('/api/changes?window=3d&team=sales')).body;
  expect(sales.team).toBe('sales');
  expect(sales.lines.map((line) => line.kind)).toEqual(['released', 'release']);
  expect(sales.notes).toContain(
    "Releases are the whole project's: they are listed whichever team is chosen.",
  );
  // Nothing of another team's was asked of source control for it.
  expect(asked.flatMap((one) => one.mentions).some((key) => key.startsWith('CLAIM-'))).toBe(false);
});

test('the route is there only with the module on', async () => {
  expect((await setup({ modules: { operate: false } }).get('/api/changes')).status).toBe(404);
});

test('the sample config to try Operate on loads, lists what changed in the sample data, and has a slice with health signals', async () => {
  const config = loadConfig(fileURLToPath(new URL('../../../config/demo.operate.yaml', import.meta.url)));
  expect(config.modules).toMatchObject({ operate: true, specify: true, release: true });
  const app = createApp(compose(config, {}), { logError: () => undefined });
  const changes = ChangesResponseSchema.parse(await (await app.request('/api/changes?window=7d')).json());
  expect(changes.cannotSee).toHaveLength(3);
  // The sample has flag steps and merges of the last days: something is listed, and nobody is named.
  expect(changes.lines.length).toBeGreaterThan(0);
  expect(JSON.stringify(changes)).not.toMatch(/Priya|Ana Lima|Demo User/);
  const health = (await (await app.request('/api/releases/rel-2026-11/health-signals')).json()) as {
    slices: unknown[];
  };
  expect(health.slices).toContainEqual({ key: 'CLAIM-1', state: 'written', count: 2 });
});

test('a merge is placed by when it was merged, not by when its pull request last changed: an old merge commented on today is not a fresh one', async () => {
  const pulls = [
    // Merged long ago, commented on two hours ago: outside the window.
    pull(1, { mergedAt: ago(400), updatedAt: ago(2) }),
    // Merged ten hours ago, touched an hour ago: listed at ten hours.
    pull(2, { mergedAt: ago(10), updatedAt: ago(1) }),
  ];
  const said = (await setup({ pulls }).get('/api/changes?window=3d')).body;
  const merges = said.lines.filter((line) => line.kind === 'merge');
  expect(merges.map((line) => [line.what.match(/#(\d+)/)?.[1], line.at])).toEqual([['2', ago(10)]]);
  expect(said.notes.join(' ')).not.toMatch(/last changed/);
});

test('where source control gives no merge time the line itself says so, is placed by when the pull request last changed, and the note counts such lines', async () => {
  const { mergedAt: _none, ...bare } = pull(3, { updatedAt: ago(4) });
  const said = (await setup({ pulls: [bare as never, pull(4)] }).get('/api/changes?window=3d')).body;
  const merges = said.lines.filter((line) => line.kind === 'merge');
  expect(merges.map((line) => line.what)).toEqual([
    'Merged to main in insurer/claims-service: pull request #4, "CLAIM-11 the claims table 4"',
    `Merged to main in insurer/claims-service at a time not known; last changed ${ago(4).slice(0, 10)} ${ago(4).slice(11, 16)} UTC: pull request #3, "CLAIM-11 the claims table 3"`,
  ]);
  expect(merges[1]?.at).toBe(ago(4));
  expect(said.notes).toContain(
    '1 merge is listed at the time its pull request last changed, and says so: source control gave no time for the merge itself.',
  );
});

test("a release's day is the site's local day, with no time: one marked released today on a site east of UTC, where it is already tomorrow, is listed, and so is one a day before the window on a site west of it", async () => {
  // It is 12:00 UTC on the 23rd, and the window is the last 24 hours (from 12:00 on the 22nd).
  const { get } = setup({
    releasedOn: ['2026-11-20', '2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25'],
  });
  const said = (await get('/api/changes?window=24h')).body;
  const releases = said.lines.filter((line) => line.kind === 'release');
  expect(releases.map((line) => line.what).sort()).toEqual([
    'Release on 2026-11-21 marked released in the tracker on 2026-11-21',
    'Release on 2026-11-22 marked released in the tracker on 2026-11-22',
    'Release on 2026-11-23 marked released in the tracker on 2026-11-23',
    'Release on 2026-11-24 marked released in the tracker on 2026-11-24',
  ]);
  // Shown as a date, never as a time: the line says its day, and is marked as a day only.
  expect(releases.every((line) => line.dayOnly === true)).toBe(true);
  expect(releases.map((line) => line.day).sort()).toEqual([
    '2026-11-21',
    '2026-11-22',
    '2026-11-23',
    '2026-11-24',
  ]);
  expect(said.notes).toContain(
    "A release has a day and no time, and the day is the tracker site's own: releases dated from a day before the window to a day after now are listed, so that none is missed in any time zone.",
  );
});

test('asking afresh drops what the tracker holds at most once a minute for one person: asked again sooner, the answer is from what is held and says so', async () => {
  const { get, forgot, clock } = setup();
  const SOONER =
    'You asked to read afresh less than a minute after the last time, so this answer is from what was already held. Try again in a minute.';
  const first = (await get('/api/changes?window=24h&fresh=1')).body;
  expect(forgot.times).toBe(1);
  expect(first.notes).not.toContain(SOONER);
  clock.ms += 30_000;
  const again = (await get('/api/changes?window=24h&fresh=1')).body;
  expect(forgot.times).toBe(1);
  expect(again.notes).toContain(SOONER);
  // Without asking afresh nothing is forgotten, and nothing is said of it.
  const plain = (await get('/api/changes?window=24h')).body;
  expect(forgot.times).toBe(1);
  expect(plain.notes).not.toContain(SOONER);
  clock.ms += 31_000;
  expect((await get('/api/changes?window=24h&fresh=1')).body.notes).not.toContain(SOONER);
  expect(forgot.times).toBe(2);
});

test('everyone together may have what the tracker holds dropped at most 6 times a minute: a crowd cannot exceed it, nor use the map forgetting people to ask again sooner', () => {
  const asks = new FreshAsks();
  expect(MAX_FRESH_A_MINUTE).toBe(6);
  let allowed = 0;
  // 600 different people in one minute: more than the map remembers.
  for (let n = 0; n < 600; n += 1) if (asks.allow(`person-${n}`, 1_000_000 + n * 50) === true) allowed += 1;
  expect(allowed).toBe(6);
  // The first person has been pushed out of the map by the crowd: still not allowed again within the minute.
  expect(asks.allow('person-0', 1_000_000 + 31_000)).toBe('everyone');
  // Refused for everyone's bound is not counted as that person's asking: once the minute has
  // passed for the crowd, a person who was refused may ask at once.
  expect(asks.allow('person-599', 1_000_000 + 61_000)).toBe(true);
  // And one person alone is still told it is their own minute.
  expect(asks.allow('person-599', 1_000_000 + 62_000)).toBe('person');
});

test('the answer says which bound refused afresh: the person’s own minute, or everyone’s with its number', () => {
  expect(freshRefusedNote('person')).toBe(
    'You asked to read afresh less than a minute after the last time, so this answer is from what was already held. Try again in a minute.',
  );
  expect(freshRefusedNote('everyone')).toBe(
    'What is held was read afresh 6 times in the last minute, which is the most allowed for everyone together, so this answer is from what was already held. Try again in a minute.',
  );
});
