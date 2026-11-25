import { expect, test } from 'vitest';
import { keepVerified, NoteNotKeptError, notesOnce, oneAtATime, readNotes } from './structured-note.js';

test('a write that reads back whole is kept at the first attempt', async () => {
  let note: string[] | null = null;
  const kept = await keepVerified<string[]>({
    read: async () => note,
    write: async (held) => {
      note = [...(held ?? []), 'mine'];
      return true;
    },
    holds: (back) => back?.includes('mine') === true,
  });
  expect(kept).toEqual(['mine']);
});

test('a write that another writer overwrote is merged and written again, and nothing is lost', async () => {
  let note: string[] = [];
  let writes = 0;
  const kept = await keepVerified<string[]>({
    read: async () => note,
    write: async (held) => {
      writes += 1;
      // The other writer read before this write and writes straight after it, once.
      note = writes === 1 ? ['theirs'] : [...(held ?? []), 'mine'];
      return true;
    },
    holds: (back) => back?.includes('mine') === true,
  });
  expect(kept).toEqual(['theirs', 'mine']);
  expect(writes).toBe(2);
});

test('a write overwritten after it read back whole is caught by the second look', async () => {
  let note: string[] = [];
  let writes = 0;
  const kept = await keepVerified<string[]>({
    read: async () => note,
    write: async (held) => {
      writes += 1;
      note = [...(held ?? []), 'mine'];
      return true;
    },
    holds: (back) => back?.includes('mine') === true,
    options: {
      settleMs: 50,
      sleep: async () => {
        if (writes === 1) note = ['theirs'];
      },
    },
  });
  expect(kept).toEqual(['theirs', 'mine']);
});

test('a write that never stays is an error that says so, never a silent loss', async () => {
  await expect(
    keepVerified<string[]>({
      read: async () => [],
      write: async () => true,
      holds: () => false,
      options: { attempts: 3 },
    }),
  ).rejects.toBeInstanceOf(NoteNotKeptError);
  expect(
    await keepVerified<string[]>({ read: async () => [], write: async () => false, holds: () => true }),
  ).toBeNull();
});

test('one writer at a time under one name, in the order asked, whatever fails', async () => {
  const order: string[] = [];
  const slow = (name: string, ms: number, fail = false) =>
    oneAtATime('CLAIM-1', async () => {
      order.push(`${name} starts`);
      await new Promise((resolve) => setTimeout(resolve, ms));
      order.push(`${name} ends`);
      if (fail) throw new Error('no');
    });
  await Promise.allSettled([slow('a', 20, true), slow('b', 1), slow('c', 1)]);
  expect(order).toEqual(['a starts', 'a ends', 'b starts', 'b ends', 'c starts', 'c ends']);
});

test('several notes of a slice are read in one reading where the tracker can, and once per request', async () => {
  let single = 0;
  let batch = 0;
  const reader = {
    getNote: async (_slice: string, marker: string) => {
      single += 1;
      return { text: marker, by: null };
    },
    getNotes: async (_slice: string, markers: readonly string[]) => {
      batch += 1;
      return Object.fromEntries(
        markers.map((marker) => [marker, marker === 'none' ? null : { text: marker, by: null }]),
      );
    },
  };
  expect(await readNotes(reader, 'CLAIM-1', ['a', 'none'])).toEqual({
    a: { text: 'a', by: null },
    none: null,
  });
  const once = notesOnce(reader, ['a', 'b', 'none']);
  expect((await once.getNote('CLAIM-1', 'a'))?.text).toBe('a');
  expect((await once.getNote('CLAIM-1', 'b'))?.text).toBe('b');
  expect(await once.getNote('CLAIM-1', 'none')).toBeNull();
  expect(batch).toBe(2);
  await once.getNote('CLAIM-2', 'a');
  expect(batch).toBe(3);
  // A marker it was not told of is asked for on its own.
  expect((await once.getNote('CLAIM-1', 'other'))?.text).toBe('other');
  expect(single).toBe(1);
  // A tracker with no way to read several is asked once per marker.
  const plain = { getNote: reader.getNote };
  await readNotes(plain, 'CLAIM-1', ['a', 'b']);
  expect(single).toBe(3);
});
