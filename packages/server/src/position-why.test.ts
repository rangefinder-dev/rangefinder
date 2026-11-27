import { fileURLToPath } from 'node:url';
import type { InMemoryTrackerWriter } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import {
  compareRank,
  PositionWhyResponseSchema,
  PositionWhysResponseSchema,
  type Slice,
  type User,
} from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';
import { POSITION_WHY_MARKER, readPositionWhys } from './position-why.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_HEADERS = { 'content-type': 'application/json' };
const WHY = 'The regulator audit is in March, and this slice is what it will look at first.';

function setup(options: { writes?: boolean } = {}) {
  const deps: Deps = compose(loadConfig(DEMO));
  if (options.writes === false) deps.trackerWriter = null;
  deps.identity = {
    identify: async ({ headers }): Promise<User | null> => {
      const who = headers['x-test-user'] ?? 'ana';
      return { id: who, name: who === 'ana' ? 'Ana Lima' : `Person ${who}`, email: `${who}@example.test` };
    },
  };
  // The order the tracker gives can be changed under the test: a rank for a key, set here.
  const ranks = new Map<string, string>();
  const inner = deps.tracker;
  const reranked = (slice: Slice): Slice => ({ ...slice, rank: ranks.get(slice.key) ?? slice.rank });
  deps.tracker = new Proxy(inner, {
    get(target, property) {
      if (property === 'listSlices') {
        return async (query: Parameters<typeof inner.listSlices>[0]) => {
          const list = await target.listSlices(query);
          return { ...list, slices: list.slices.map(reranked) };
        };
      }
      if (property === 'getSlice') {
        return async (key: string) => {
          const slice = await target.getSlice(key);
          return slice ? reranked(slice) : slice;
        };
      }
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const app = createApp(deps, { logError: () => undefined });
  const path = (key: string) => `/api/slices/${key}/position-why`;
  const read = async (key = 'CLAIM-2') => {
    const res = await app.request(path(key));
    return PositionWhyResponseSchema.parse(await res.json());
  };
  const post = (key: string, body: unknown, headers: Record<string, string> = JSON_HEADERS) =>
    app.request(path(key), { method: 'POST', headers, body: JSON.stringify(body) });
  const notes = (key = 'CLAIM-2') =>
    ((deps.trackerWriter as InMemoryTrackerWriter | null)?.notes(key) ?? []).filter(
      (note) => note.marker === POSITION_WHY_MARKER,
    );
  /** The slice just below `key` in the tracker's order, among its own team's slices in flight. */
  const below = async (key: string) => {
    const all = (await deps.tracker.listSlices({})).slices;
    const own = all.find((slice) => slice.key === key);
    const ordered = all
      .filter((slice) => slice.rank !== null && slice.owningTeam === own?.owningTeam)
      .sort((a, b) => compareRank(a.rank, b.rank) || (a.key < b.key ? -1 : 1));
    return ordered[ordered.findIndex((slice) => slice.key === key) + 1]?.key ?? null;
  };
  return { deps, app, read, post, notes, below, ranks };
}

test('a slice with no why for its position says so, and says whether one can be kept', async () => {
  const { read } = setup();
  expect(await read()).toEqual({ canWrite: true, positionWhy: null, below: 'CLAIM-20', notices: [] });
  expect((await setup({ writes: false }).read()).canWrite).toBe(false);
});

test('a signed-in person writes why a slice is where it is: a note on the slice a person can read, with the slice just below it then, and a line in the gate log', async () => {
  const { deps, read, post, notes, below } = setup();
  const under = await below('CLAIM-2');
  expect(under).toBe('CLAIM-20');
  const res = await post('CLAIM-2', { why: `  ${WHY}  ` });
  expect(res.status).toBe(200);
  const page = PositionWhyResponseSchema.parse(await res.json());
  expect(page.positionWhy).toMatchObject({ why: WHY, by: 'Ana Lima', above: under, orderChanged: false });
  expect(page.positionWhy?.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  expect(await read()).toEqual(page);
  // One note of its own kind, written through the same writer as every other note, for the person.
  const kept = notes();
  expect(kept).toHaveLength(1);
  const lines = (kept[0]?.text ?? '').split('\n');
  expect(lines[0]).toBe(`Why CLAIM-2 is ahead of what follows: ${WHY}`);
  expect(JSON.parse(lines.at(-1) ?? '')).toEqual({
    version: 1,
    sliceKey: 'CLAIM-2',
    why: WHY,
    by: 'Ana Lima',
    at: page.positionWhy?.at,
    above: under,
  });
  expect(kept[0]?.attribution).toContain('Ana Lima');
  expect((await readGateLog(deps, 'CLAIM-2')).map((entry) => [entry.by, entry.what])).toContainEqual([
    'Ana Lima',
    `Why this position: "${WHY.slice(0, 80)}" (written when ahead of ${under})`,
  ]);
});

test('it is never changed by anything but a person writing another: when the order changes the note stays, and the page says what it was ahead of then', async () => {
  const { read, post, notes, ranks } = setup();
  await post('CLAIM-2', { why: WHY });
  const text = notes()[0]?.text;
  // CLAIM-20 is moved above CLAIM-2: CLAIM-2 is no longer ahead of it.
  ranks.set('CLAIM-20', '0|i00001:');
  const page = await read();
  expect(page.positionWhy).toMatchObject({ why: WHY, above: 'CLAIM-20', orderChanged: true });
  expect(page.below).not.toBe('CLAIM-20');
  expect(notes()[0]?.text).toBe(text);
  // A person writes another: it replaces the note in place, with the neighbour of that moment.
  const again = await post('CLAIM-2', { why: 'Another reason.' }, { ...JSON_HEADERS, 'x-test-user': 'ben' });
  const now = PositionWhyResponseSchema.parse(await again.json());
  expect(now.positionWhy).toMatchObject({
    why: 'Another reason.',
    by: 'Person ben',
    above: page.below,
    orderChanged: false,
  });
  expect(notes()).toHaveLength(1);
});

test('a slice with nothing below it, or with no place in the order, records that nothing was below', async () => {
  const { post, ranks, deps } = setup();
  const all = (await deps.tracker.listSlices({})).slices;
  ranks.set('CLAIM-2', '0|zzzzzz:');
  const last = PositionWhyResponseSchema.parse(await (await post('CLAIM-2', { why: WHY })).json());
  expect(last.positionWhy?.above).toBeNull();
  expect(last.positionWhy?.orderChanged).toBe(false);
  expect(last.below).toBeNull();
  expect(all.length).toBeGreaterThan(3);
});

test('what cannot be done is refused with nothing written', async () => {
  const { post, notes, app } = setup();
  expect((await post('CLAIM-2', { why: '   ' })).status).toBe(400);
  expect((await post('CLAIM-2', { why: 'x'.repeat(241) })).status).toBe(400);
  expect((await post('CLAIM-2', { why: 'two\nlines' })).status).toBe(400);
  expect((await post('CLAIM-2', { why: WHY, above: 'CLAIM-1' })).status).toBe(400);
  expect((await post('CLAIM-2', { why: WHY }, { 'content-type': 'text/plain' })).status).toBe(415);
  const cross = await post('CLAIM-2', { why: WHY }, { ...JSON_HEADERS, 'sec-fetch-site': 'cross-site' });
  expect([cross.status, (await cross.json()).error]).toEqual([403, 'cross_site']);
  const missing = await post('NOPE-1', { why: WHY });
  expect([missing.status, (await missing.json()).error]).toEqual([404, 'slice_not_found']);
  expect((await app.request('/api/slices/NOPE-1/position-why')).status).toBe(404);
  expect(notes()).toEqual([]);
  const off = setup({ writes: false });
  const refused = await off.post('CLAIM-2', { why: WHY });
  expect([refused.status, (await refused.json()).error]).toEqual([409, 'writes_off']);
});

test('a note of this kind that cannot be read is said, shows nothing, and is never written over', async () => {
  const { deps, read, post, notes } = setup();
  const damaged = 'Typed over by hand.\n{"version":7,"why":"from a newer version"}';
  await deps.trackerWriter?.upsertNote('CLAIM-2', {
    marker: POSITION_WHY_MARKER,
    text: damaged,
    actor: { id: 'x', name: 'X', email: 'x@example.test' },
  });
  const page = await read();
  expect(page.positionWhy).toBeNull();
  expect(page.notices).toEqual([
    'There is a note on the ticket saying why this slice is where it is that Rangefinder could not read: it was written by a newer version, or it is damaged. It is left as it is, and nothing is written over it.',
  ]);
  const refused = await post('CLAIM-2', { why: WHY });
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({ error: 'note_unreadable' });
  expect(notes().map((note) => note.text)).toEqual([damaged]);
});

test('the whys of several slices are read together, for a board and for the roadmap: only those asked for, only so many, and nothing for a slice with none', async () => {
  const { deps, app, post, ranks } = setup();
  await post('CLAIM-2', { why: WHY });
  await post('CLAIM-1', { why: 'It is nearly out.' });
  const res = await app.request('/api/position-whys?keys=CLAIM-1,CLAIM-2,CLAIM-4,NOPE-1');
  expect(res.status).toBe(200);
  const body = PositionWhysResponseSchema.parse(await res.json());
  expect(Object.keys(body.whys).sort()).toEqual(['CLAIM-1', 'CLAIM-2']);
  expect(body.whys['CLAIM-2']).toMatchObject({
    why: WHY,
    by: 'Ana Lima',
    above: 'CLAIM-20',
    orderChanged: false,
  });
  expect(body.notRead).toBe(0);
  ranks.set('CLAIM-20', '0|i00001:');
  const moved = PositionWhysResponseSchema.parse(
    await (await app.request('/api/position-whys?keys=CLAIM-2')).json(),
  );
  expect(moved.whys['CLAIM-2']?.orderChanged).toBe(true);
  // At most 30 are read for one request; the rest are counted, not read.
  const many = Array.from({ length: 34 }, (_, i) => `CLAIM-${i + 1}`).join(',');
  const capped = PositionWhysResponseSchema.parse(
    await (await app.request(`/api/position-whys?keys=${many}`)).json(),
  );
  expect(capped.notRead).toBe(4);
  // A key that is not one is refused, not read.
  expect((await app.request('/api/position-whys?keys=CLAIM-1,../etc')).status).toBe(400);
  expect((await app.request('/api/position-whys')).status).toBe(400);
  // What the roadmap fills its optional "why" from: the words by slice key, and nothing else.
  expect(await readPositionWhys(deps, ['CLAIM-1', 'CLAIM-2', 'CLAIM-4'])).toEqual(
    new Map([
      ['CLAIM-1', 'It is nearly out.'],
      ['CLAIM-2', WHY],
    ]),
  );
});

test('the sample data has one slice with a why for its position, written when it was ahead of the slice that is still just below it', async () => {
  const { read, app } = setup();
  const page = await read('CLAIM-3');
  expect(page.positionWhy).toMatchObject({
    why: 'The status screen is what the pilot group asked for first, and the photo slice cannot be shown without it.',
    by: 'Priya Nair',
    above: 'CLAIM-1',
    orderChanged: false,
  });
  expect(page.below).toBe('CLAIM-1');
  const all = PositionWhysResponseSchema.parse(
    await (await app.request('/api/position-whys?keys=CLAIM-1,CLAIM-2,CLAIM-3,CLAIM-4,CLAIM-5')).json(),
  );
  expect(Object.keys(all.whys)).toEqual(['CLAIM-3']);
});

test('writing another keeps the earlier ones in the same note: the last five, each with its words, who, when and what it was ahead of', async () => {
  const { read, post, notes } = setup();
  for (let i = 1; i <= 7; i += 1) {
    const res = await post(
      'CLAIM-2',
      { why: `Reason ${i}.` },
      { ...JSON_HEADERS, 'x-test-user': i % 2 ? 'ana' : 'ben' },
    );
    expect(res.status).toBe(200);
  }
  const page = await read();
  expect(page.positionWhy?.why).toBe('Reason 7.');
  // Newest first; the two oldest have gone, and only because there is room for five.
  expect(page.positionWhy?.earlier.map((one) => [one.why, one.by, one.above])).toEqual([
    ['Reason 6.', 'Person ben', 'CLAIM-20'],
    ['Reason 5.', 'Ana Lima', 'CLAIM-20'],
    ['Reason 4.', 'Person ben', 'CLAIM-20'],
    ['Reason 3.', 'Ana Lima', 'CLAIM-20'],
    ['Reason 2.', 'Person ben', 'CLAIM-20'],
  ]);
  for (const one of page.positionWhy?.earlier ?? []) expect(one.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  // One note still, and what it holds for Rangefinder is the current why and the earlier ones.
  expect(notes()).toHaveLength(1);
  const data = JSON.parse((notes()[0]?.text ?? '').split('\n').at(-1) ?? '');
  expect(data.why).toBe('Reason 7.');
  expect(data.earlier).toHaveLength(5);
});

test('a note written before earlier whys were kept still reads, and the next why keeps it as the first earlier one', async () => {
  const { deps, read, post } = setup();
  await deps.trackerWriter?.upsertNote('CLAIM-2', {
    marker: POSITION_WHY_MARKER,
    text: `Why CLAIM-2 is ahead of what follows: The first.\nKept by Rangefinder. It reads the next line, so please leave it as it is.\n${JSON.stringify(
      {
        version: 1,
        sliceKey: 'CLAIM-2',
        why: 'The first.',
        by: 'Old Hand',
        at: '2026-11-20T09:00:00.000Z',
        above: 'CLAIM-20',
      },
    )}`,
    actor: { id: 'x', name: 'X', email: 'x@example.test' },
  });
  const before = await read();
  expect(before.positionWhy).toMatchObject({ why: 'The first.', by: 'Old Hand', earlier: [] });
  expect(before.notices).toEqual([]);
  await post('CLAIM-2', { why: 'The second.' });
  expect((await read()).positionWhy?.earlier).toEqual([
    { why: 'The first.', by: 'Old Hand', at: '2026-11-20T09:00:00.000Z', above: 'CLAIM-20' },
  ]);
});

test('the seventh why says that the earliest of the earlier reasons is no longer kept; the sixth, which drops nothing, says nothing', async () => {
  const { post } = setup();
  const said: string[][] = [];
  for (let i = 1; i <= 7; i += 1) {
    const res = await post('CLAIM-2', { why: `Reason ${i}.` });
    said.push(PositionWhyResponseSchema.parse(await res.json()).notices);
  }
  expect(said.slice(0, 6)).toEqual([[], [], [], [], [], []]);
  expect(said[6]).toEqual(['The earliest of the earlier reasons is no longer kept.']);
});

test('the earlier whys are in the part of the note people read on the ticket, newest first, under the current one', async () => {
  const { post, notes } = setup();
  for (let i = 1; i <= 3; i += 1) {
    await post('CLAIM-2', { why: `Reason ${i}.` }, { ...JSON_HEADERS, 'x-test-user': i % 2 ? 'ana' : 'ben' });
  }
  const lines = (notes()[0]?.text ?? '').split('\n');
  expect(lines[0]).toBe('Why CLAIM-2 is ahead of what follows: Reason 3.');
  expect(lines[1]).toBe('Earlier reasons, newest first:');
  expect(lines[2]).toMatch(/^- \d{4}-\d{2}-\d{2}: Reason 2\. \(Person ben, when ahead of CLAIM-20\)$/);
  expect(lines[3]).toMatch(/^- \d{4}-\d{2}-\d{2}: Reason 1\. \(Ana Lima, when ahead of CLAIM-20\)$/);
  // The line Rangefinder reads is still the last one, and still reads.
  expect(JSON.parse(lines.at(-1) ?? '').earlier).toHaveLength(2);
  expect(lines).toHaveLength(6);
});
