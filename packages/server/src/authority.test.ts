import { fileURLToPath } from 'node:url';
import type { InMemoryTrackerWriter } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, fixedLive, loadConfig } from '@rangefinder-dev/compose';
import { type SliceAuthority, SliceAuthoritySchema, type User } from '@rangefinder-dev/core';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_HEADERS = { 'content-type': 'application/json' };
// CLAIM-20 is committed in the sample data; CLAIM-1 is in build.
const COMMITTED = 'CLAIM-20';
const act = {
  ownerSettles: 'Wording of messages and the order of screens.',
  goesUp: 'Anything that changes a payout rule.',
  decider: 'Raj Patel',
};

function setup(options: { on?: boolean; writes?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const deps: Deps = compose({
    ...base,
    ...(options.on ? { specify: { ...base.specify, authorityAtCommitment: true } } : {}),
  } as never);
  if (options.writes === false) deps.trackerWriter = null;
  deps.identity = {
    identify: async (): Promise<User | null> => ({ id: 'ana', name: 'Ana Lima', email: 'ana@example.test' }),
  };
  const app = createApp(deps, { live: fixedLive(deps) });
  const read = async (key = COMMITTED): Promise<SliceAuthority> =>
    SliceAuthoritySchema.parse(await (await app.request(`/api/slices/${key}/authority`)).json());
  const write = (body: unknown, key = COMMITTED, headers: Record<string, string> = JSON_HEADERS) =>
    app.request(`/api/slices/${key}/authority`, { method: 'POST', headers, body: JSON.stringify(body) });
  const notes = (key = COMMITTED) => (deps.trackerWriter as InMemoryTrackerWriter).notes(key);
  return { deps, app, read, write, notes };
}

describe('authority at commitment', () => {
  it('a person records it as a note of its own kind, readable on the ticket, and the page shows it', async () => {
    const { read, write, notes, deps } = setup();
    expect((await read()).note).toBeNull();
    const res = await write(act);
    expect(res.status).toBe(200);
    const shown = SliceAuthoritySchema.parse(await res.json());
    expect(shown.note).toMatchObject({ ...act, by: 'Ana Lima', sliceKey: COMMITTED });
    const held = notes().filter((note) => note.marker === 'authority');
    expect(held).toHaveLength(1);
    expect(held[0]?.text.split('\n')[0]).toContain('Raj Patel');
    expect(held[0]?.text).toContain('Kept by Rangefinder');
    expect((await readGateLog(deps, COMMITTED)).map((entry) => entry.what).join('\n')).toContain(
      'Authority:',
    );
  });

  it('recording again keeps the earlier version; saying the same again is refused as changing nothing', async () => {
    const { read, write } = setup();
    await write(act);
    const second = await write({ ...act, decider: 'Mei Tan' });
    expect(second.status).toBe(200);
    expect((await read()).note).toMatchObject({ decider: 'Mei Tan', earlier: [{ decider: 'Raj Patel' }] });
    const same = await write({ ...act, decider: 'Mei Tan' });
    expect(same.status).toBe(400);
  });

  it('refuses a part that cannot be seen, and writes nothing', async () => {
    const { write, notes } = setup();
    expect((await write({ ...act, decider: '​' })).status).toBe(400);
    expect(notes().filter((note) => note.marker === 'authority')).toEqual([]);
  });

  it('with writing off, it is refused and the page says it cannot be kept', async () => {
    const { write, read } = setup({ writes: false });
    expect((await write(act)).status).toBe(409);
    expect((await read()).canWrite).toBe(false);
  });

  it('a note written by a newer version, or damaged, is never written over, and the page says so', async () => {
    const { deps, read, write } = setup();
    const writer = deps.trackerWriter as InMemoryTrackerWriter;
    const newer = { version: 2, sliceKey: COMMITTED, decider: 'x' };
    await writer.upsertNote(COMMITTED, {
      marker: 'authority',
      text: `Authority.\n<!-- rangefinder:authority -->\n${JSON.stringify(newer)}`,
      actor: { id: 'u', name: 'Newer Version', email: 'n@example.test' },
    });
    const before = writer.notes(COMMITTED).filter((note) => note.marker === 'authority');
    const shown = await read();
    expect(shown.note).toBeNull();
    expect(shown.notices.join(' ')).toContain('could not read');
    const res = await write(act);
    const after = writer.notes(COMMITTED).filter((note) => note.marker === 'authority');
    // Refused, and whatever was there is still there, byte for byte.
    expect(res.status).toBe(409);
    expect(after.map((note) => note.text)).toEqual(before.map((note) => note.text));
  });

  it('a note recorded for another slice is not this slice’s', async () => {
    const { deps, read } = setup();
    const writer = deps.trackerWriter as InMemoryTrackerWriter;
    const note = { version: 1, sliceKey: 'CLAIM-1', ...act, by: 'Someone', at: '2026-12-01T09:00:00.000Z' };
    await writer.upsertNote(COMMITTED, {
      marker: 'authority',
      text: `Authority.\n<!-- rangefinder:authority -->\n${JSON.stringify(note)}`,
      actor: { id: 'u', name: 'Someone', email: 's@example.test' },
    });
    const shown = await read();
    expect(shown.note).toBeNull();
  });

  describe('the advice', () => {
    it('is off unless specify.authorityAtCommitment is true', async () => {
      const { read } = setup();
      expect((await read()).advice).toEqual([]);
    });

    it('where it is on, a committed slice with none is pointed out, one with a note is not, and neither is a slice not yet committed', async () => {
      const { read, write } = setup({ on: true });
      expect((await read()).advice).toHaveLength(1);
      await write(act);
      expect((await read()).advice).toEqual([]);
      // ADDON-1 is sliced, not committed: nothing is said of it.
      expect((await read('ADDON-1')).advice).toEqual([]);
    });
  });
});
