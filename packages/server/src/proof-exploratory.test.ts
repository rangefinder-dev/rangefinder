import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { SliceProofResponseSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';
import { EXPLORATORY_MARKER } from './proof-exploratory.js';

// The tester's exploratory time: a person's line on how long they explored the slice by hand. A note
// of its own kind on the slice's ticket, through the same writer as every other note.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_TYPE = { 'content-type': 'application/json' };
const PATH = '/api/slices/CLAIM-2/proof/exploratory';

function setup(options: { writes?: boolean; module?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, ...(options.module === false ? {} : { release: true }) },
    ...(options.module === false ? {} : { release: { flagLevel: 'gradual' } }),
  });
  const deps: Deps = compose(config, {});
  if (options.writes === false) deps.trackerWriter = null;
  const app = createApp(deps, { logError: () => undefined, releasePack: { keptMs: 0 } });
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) });
  const read = async (key = 'CLAIM-2') =>
    SliceProofResponseSchema.parse(await (await app.request(`/api/slices/${key}/proof`)).json());
  return { deps, app, post, read };
}

test('until somebody records it, the exploratory time is not said', async () => {
  const { read } = setup();
  const page = await read();
  expect(page.exploratory).toBeUndefined();
  expect(page.notes.join(' ')).not.toContain('exploratory');
});

test('a person records the time and a line: kept on the ticket in their name, shown on the page, and logged', async () => {
  const { post, read, deps } = setup();
  const res = await post(PATH, { minutes: 45, line: 'The late claim and the unreadable photo, on a phone.' });
  expect(res.status).toBe(200);
  const page = SliceProofResponseSchema.parse(await res.json());
  expect(page.exploratory).toMatchObject({
    minutes: 45,
    line: 'The late claim and the unreadable photo, on a phone.',
    by: 'Demo User',
  });
  expect((await read()).exploratory).toEqual(page.exploratory);
  const note = await deps.tracker.getNote('CLAIM-2', EXPLORATORY_MARKER);
  expect(note?.text).toContain('Exploratory time: 45 minutes.');
  expect(note?.text).toContain('The late claim and the unreadable photo, on a phone.');
  expect((await readGateLog(deps, 'CLAIM-2')).map((entry) => entry.what)).toContain(
    'Exploratory time recorded: 45 minutes',
  );
});

test('a later record takes the place of the earlier, which stays in the gate log', async () => {
  const { post, read, deps } = setup();
  await post(PATH, { minutes: 30, line: '' });
  await post(PATH, { minutes: 0, line: 'Nothing this time.' });
  expect((await read()).exploratory).toMatchObject({ minutes: 0, line: 'Nothing this time.' });
  const log = (await readGateLog(deps, 'CLAIM-2')).map((entry) => entry.what);
  expect(log).toContain('Exploratory time recorded: 30 minutes');
  expect(log).toContain('Exploratory time recorded: none');
});

test('a later record keeps the words of the earlier ones in the note, newest first, up to five, and the data is only the latest', async () => {
  const { post, deps } = setup();
  for (let n = 1; n <= 7; n += 1) await post(PATH, { minutes: n, line: `Round ${n}.` });
  const text = (await deps.tracker.getNote('CLAIM-2', EXPLORATORY_MARKER))?.text ?? '';
  const lines = text.split('\n');
  expect(lines[0]).toMatch(/^Exploratory time: 7 minutes\. Round 7\./);
  const earlier = lines.filter((line) => line.startsWith('Earlier: '));
  expect(earlier).toHaveLength(5);
  expect(earlier[0]).toMatch(/^Earlier: 6 minutes\. Round 6\./);
  expect(earlier[4]).toMatch(/^Earlier: 2 minutes\. Round 2\./);
  expect(JSON.parse(lines.at(-1) ?? '{}').minutes).toBe(7);
});

test('what a person may send is the minutes and a plain line, and never who or when', async () => {
  const { post } = setup();
  for (const bad of [
    { minutes: -1 },
    { minutes: 1.5 },
    { minutes: 6001 },
    { minutes: '45' },
    {},
    { minutes: 5, line: 'two\nlines' },
    { minutes: 5, line: 'x'.repeat(301) },
    { minutes: 5, by: 'Somebody Else' },
    { minutes: 5, at: '2020-01-01T00:00:00.000Z' },
  ]) {
    expect((await post(PATH, bad)).status, JSON.stringify(bad)).toBe(400);
  }
});

test('with writing off nothing is recorded and it says so; with the module off the routes are not there', async () => {
  const off = setup({ writes: false });
  const refused = await off.post(PATH, { minutes: 5, line: '' });
  expect([refused.status, (await refused.json()).error]).toEqual([409, 'writes_off']);
  expect((await off.read()).canWrite).toBe(false);
  const none = setup({ module: false });
  expect((await none.post(PATH, { minutes: 5, line: '' })).status).toBe(404);
});

test('a slice that does not exist is not found', async () => {
  const { post } = setup();
  expect((await post('/api/slices/NOPE-1/proof/exploratory', { minutes: 5 })).status).toBe(404);
});

test('a note that cannot be read, or was written by a newer version, is spared: never written over', async () => {
  for (const data of [
    { version: 99, minutes: 5, line: '', by: 'x', at: '2026-11-01T10:00:00.000Z', extra: true },
    { version: 1, minutes: 'a lot' },
  ]) {
    const { post, read, deps } = setup();
    await deps.trackerWriter?.upsertNote('CLAIM-2', {
      marker: EXPLORATORY_MARKER,
      text: `Edited by hand.\n${JSON.stringify(data)}`,
      actor: { id: 'x', name: 'Somebody', email: 'x@example.test' },
    });
    const before = (await deps.tracker.getNote('CLAIM-2', EXPLORATORY_MARKER))?.text;
    const page = await read();
    expect(page.exploratory).toBeUndefined();
    expect(page.notes.join(' ')).toContain('could not read');
    const res = await post(PATH, { minutes: 5, line: '' });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe('note_unreadable');
    expect((await deps.tracker.getNote('CLAIM-2', EXPLORATORY_MARKER))?.text).toBe(before);
  }
});

test('the stored data is the record and a version, and nothing else', async () => {
  const { post, deps } = setup();
  await post(PATH, { minutes: 45, line: 'x' });
  const data = JSON.parse(
    (await deps.tracker.getNote('CLAIM-2', EXPLORATORY_MARKER))?.text.split('\n').at(-1) ?? '{}',
  );
  expect(Object.keys(data).sort()).toEqual(['at', 'by', 'line', 'minutes', 'sliceKey', 'version']);
  expect(data.sliceKey).toBe('CLAIM-2');
});
