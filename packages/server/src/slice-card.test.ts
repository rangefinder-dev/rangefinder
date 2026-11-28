import { fileURLToPath } from 'node:url';
import type { InMemoryTrackerWriter } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { SliceCardResponseSchema, SliceCardsResponseSchema, type User } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';
import { SLICE_CARD_MARKER } from './slicing.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_TYPE = { 'content-type': 'application/json' };
const NOW = new Date('2026-11-28T09:00:00.000Z');
const CARD = '/api/slices/CLAIM-2/card';
const FULL = {
  tier: 'must-have',
  tierWhy: 'The pilot cannot start without it.',
  neededBy: { name: 'Pilot start', date: '2027-03-01' },
  size: 'too-big',
  deferred: [{ what: 'Photos over 10 MB', to: 'CLAIM-9' }],
};

export function setup(options: { writes?: boolean; config?: Record<string, unknown> } = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({ ...base, ...(options.config ?? {}) });
  const deps: Deps = compose(config, {});
  let now = NOW;
  deps.clock = { now: () => now };
  if (options.writes === false) deps.trackerWriter = null;
  deps.identity = {
    identify: async ({ headers }): Promise<User | null> => {
      const who = headers['x-test-user'] ?? 'ana';
      return { id: who, name: who === 'ana' ? 'Ana Lima' : `Person ${who}`, email: `${who}@example.test` };
    },
  };
  const app = createApp(deps, { logError: () => undefined, reporting: { keptMs: 0 } });
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(path, { method: 'POST', headers: { ...JSON_TYPE, ...headers }, body: JSON.stringify(body) });
  const card = async (key = 'CLAIM-2') =>
    SliceCardResponseSchema.parse(await (await app.request(`/api/slices/${key}/card`)).json());
  const notes = (key: string, marker: string) =>
    ((deps.trackerWriter as InMemoryTrackerWriter | null)?.notes(key) ?? []).filter(
      (note) => note.marker === marker,
    );
  return { deps, app, post, card, notes, at: (when: string) => (now = new Date(when)) };
}

test('a slice with no card says so, and nothing is made up for it', async () => {
  const { card } = setup();
  expect(await card('CLAIM-5')).toMatchObject({ card: null, canWrite: true, neededBySaid: null });
  const { app } = setup();
  expect((await app.request('/api/slices/NOPE-1/card')).status).toBe(404);
});

test("the slice card is one person's act: a note of its own kind that reads on the ticket, named from their sign-in, with a line in the gate log", async () => {
  const { post, card, notes, deps } = setup();
  const res = await post(CARD, FULL);
  expect(res.status).toBe(200);
  const page = SliceCardResponseSchema.parse(await res.json());
  expect(page.card).toMatchObject({ ...FULL, by: 'Ana Lima', at: NOW.toISOString() });
  expect(await card()).toEqual(page);
  const [note] = notes('CLAIM-2', SLICE_CARD_MARKER);
  expect(note?.text.split('\n').slice(0, 3)).toEqual([
    'Slice card for CLAIM-2: must have (The pilot cannot start without it.). Needed by 2027-03-01 for Pilot start. Size: too big.',
    '- Deferred: Photos over 10 MB. Went to: CLAIM-9.',
    'Written by Ana Lima on 2026-11-28.',
  ]);
  expect((await readGateLog(deps, 'CLAIM-2'))[0]).toMatchObject({
    by: 'Ana Lima',
    what: 'Slice card written: must have, needed by 2027-03-01 for Pilot start, too big, 1 deferred',
  });
});

test('a must-have with no why is kept and never refused; a why that cannot be seen is refused; a date outside 2000 to 2100 is refused in plain words', async () => {
  const { post } = setup();
  const kept = await post(CARD, { tier: 'must-have' });
  expect(kept.status).toBe(200);
  expect(SliceCardResponseSchema.parse(await kept.json()).card).toMatchObject({ tier: 'must-have' });
  expect((await post(CARD, { tier: 'must-have', tierWhy: '​' })).status).toBe(400);
  const dated = await post(CARD, { neededBy: { name: 'Pilot start', date: '2101-01-01' } });
  expect(dated.status).toBe(400);
  expect(((await dated.json()) as { reason: string }).reason).toBe(
    'The needed-by date must be a real date between the years 2000 and 2100, written YYYY-MM-DD.',
  );
});

test('writing another never deletes: the last five earlier versions are kept, newest first, and the one let go is said', async () => {
  const { post, card, at } = setup();
  let last: Response | null = null;
  for (let n = 1; n <= 7; n += 1) {
    at(`2026-11-2${n}T09:00:00.000Z`);
    last = await post(CARD, { tier: 'fast-follow', tierWhy: `Version ${n}` });
    expect(last.status).toBe(200);
  }
  expect((await card()).card?.earlier.map((one) => one.tierWhy)).toEqual([
    'Version 6',
    'Version 5',
    'Version 4',
    'Version 3',
    'Version 2',
  ]);
  expect(SliceCardResponseSchema.parse(await last?.json()).notices).toContain(
    'The earliest of the earlier versions is no longer kept.',
  );
});

test('a note that is damaged, or written by a newer version, is said to be so, shown as nothing and never written over', async () => {
  for (const text of [
    'Somebody typed over this.',
    `A newer one.\nRangefinder keeps this.\n${JSON.stringify({ version: 2, sliceKey: 'CLAIM-2', tier: 'must-have', by: 'x', at: NOW.toISOString(), more: 1 })}`,
  ]) {
    const { post, card, notes, deps } = setup();
    await deps.trackerWriter?.upsertNote('CLAIM-2', {
      marker: SLICE_CARD_MARKER,
      text,
      actor: { id: 'x', name: 'X', email: 'x@example.test' },
    });
    const before = notes('CLAIM-2', SLICE_CARD_MARKER)[0]?.text;
    const page = await card();
    expect(page.card).toBeNull();
    expect(page.notices[0]).toContain('Rangefinder could not read');
    const res = await post(CARD, FULL);
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('note_unreadable');
    expect(notes('CLAIM-2', SLICE_CARD_MARKER)[0]?.text).toBe(before);
  }
});

test('with writing to the tracker off the card is read and cannot be kept; a write from another site, or not JSON, is refused', async () => {
  const off = setup({ writes: false });
  expect((await off.card()).canWrite).toBe(false);
  const refused = await off.post(CARD, FULL);
  expect(refused.status).toBe(409);
  expect(((await refused.json()) as { error: string }).error).toBe('writes_off');
  const { post, app, notes } = setup();
  expect((await post(CARD, FULL, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  const form = await app.request(CARD, { method: 'POST', body: 'tier=must-have' });
  expect(form.status).toBe(415);
  expect(notes('CLAIM-2', SLICE_CARD_MARKER)).toEqual([]);
});

test('a board asks for its slices’ cards and position whys together: only what is kept, at most 30 read and the rest counted', async () => {
  const { post, app } = setup();
  await post(CARD, FULL);
  const res = await app.request('/api/slice-cards?keys=CLAIM-2,CLAIM-3,CLAIM-5');
  expect(res.status).toBe(200);
  const answer = SliceCardsResponseSchema.parse(await res.json());
  expect(answer.cards).toEqual({ 'CLAIM-2': FULL });
  // The sample's position why, from the same reading; and nobody is named beside a card.
  expect(Object.keys(answer.whys)).toEqual(['CLAIM-3']);
  expect(JSON.stringify(answer.cards)).not.toContain('Ana');
  expect(answer.notRead).toBe(0);
  const many = Array.from({ length: 40 }, (_, n) => `CLAIM-${n + 1}`).join(',');
  const cut = SliceCardsResponseSchema.parse(
    await (await app.request(`/api/slice-cards?keys=${many}`)).json(),
  );
  expect(cut.notRead).toBe(10);
  expect((await app.request('/api/slice-cards?keys=')).status).toBe(400);
  expect((await app.request('/api/slice-cards?keys=not a key')).status).toBe(400);
});

test('a slice’s page reads the why of its position and its card in one request; asked plainly, the why answers as it always did', async () => {
  const { post, app } = setup();
  await post(CARD, FULL);
  const plain = (await (await app.request('/api/slices/CLAIM-2/position-why')).json()) as object;
  expect(Object.keys(plain).sort()).toEqual(['below', 'canWrite', 'notices', 'positionWhy']);
  const both = (await (await app.request('/api/slices/CLAIM-2/position-why?with=card')).json()) as {
    card: unknown;
  };
  expect(SliceCardResponseSchema.parse(both.card).card).toMatchObject(FULL);
  expect((await app.request('/api/slices/NOPE-1/position-why?with=card')).status).toBe(404);
});
