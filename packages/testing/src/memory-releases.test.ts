import { InMemoryReleases, InMemoryTracker, sampleData } from '@rangefinder-dev/adapter-memory';
import { EvidenceNoteSchema, FlagRecordSchema } from '@rangefinder-dev/core';
import { readStructuredNote } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { releasesContract } from './releases-contract.js';

releasesContract('InMemoryReleases', async (seed, options) => {
  const tracker = new InMemoryTracker(seed);
  const releases = new InMemoryReleases(tracker, options);
  return { releases, failNext: () => releases.failNextCall(), requests: () => 0 };
});

test('the sample is as it always was unless the release sample is asked for', () => {
  const plain = sampleData();
  expect(plain.releases).toBeUndefined();
  expect(plain.notes).toBeUndefined();
  const withRelease = sampleData(undefined, { release: true });
  // Nothing is taken away: the same tickets, with the claims slice further along.
  expect(withRelease.slices.map((slice) => slice.key)).toEqual(plain.slices.map((slice) => slice.key));
  expect(withRelease.tasks.map((task) => task.key)).toEqual(plain.tasks.map((task) => task.key));
});

test("the release sample is the book's example: four tasks shipped dark, a flag widened in steps, one ticket needing attention", async () => {
  const seed = sampleData(undefined, { release: true });
  const tasks = seed.tasks.filter((task) => task.sliceKey === 'CLAIM-1');
  expect(tasks).toHaveLength(4);
  expect(tasks.every((task) => seed.releases?.dark.includes(task.key))).toBe(true);
  // On different schedules: not all four in the same release.
  const carrying = (key: string) =>
    Object.entries(seed.releases?.tickets ?? {})
      .filter(([, keys]) => keys.includes(key))
      .map(([id]) => id);
  expect(new Set(tasks.flatMap((task) => carrying(task.key))).size).toBeGreaterThan(1);

  const tracker = new InMemoryTracker(seed);
  const flag = FlagRecordSchema.parse(
    readStructuredNote((await tracker.getNote('CLAIM-1', 'flag'))?.text ?? ''),
  );
  expect(flag.steps.map((step) => step.rung)).toEqual(['off', 'testers', 'group']);
  expect(flag.steps.at(-1)?.audience).toMatch(/pilot/i);
  const production = EvidenceNoteSchema.parse(
    readStructuredNote((await tracker.getNote('CLAIM-1', 'proof:production'))?.text ?? ''),
  );
  expect(production.entries.every((entry) => entry.kind === 'person')).toBe(true);
  const preProduction = EvidenceNoteSchema.parse(
    readStructuredNote((await tracker.getNote('CLAIM-1', 'proof:pre-production'))?.text ?? ''),
  );
  expect(preProduction.entries.every((entry) => entry.kind === 'automated')).toBe(true);
  // And the two things that must never read as green: a failure after a pass, and a disagreement.
  const saved = (await tracker.getNotes('QUOTE-5', ['proof:pre-production', 'proof:production'])) ?? {};
  expect(saved['proof:pre-production']?.text).toMatch(/"passedAt"/);
  expect(saved['proof:production']?.text).toMatch(/"automated".*"person"/);
  expect(JSON.stringify(seed)).not.toMatch(/https?:\/\//);
});

test('a ticket of no kind Rangefinder reads is still listed, as other', async () => {
  const seed = sampleData(undefined, { release: true });
  const open = seed.releases?.versions.find((version) => !version.released);
  seed.releases?.tickets[open?.id ?? '']?.push('OPS-999');
  const releases = new InMemoryReleases(new InMemoryTracker(seed), { darkLabel: 'dark' });
  const list = await releases.listTickets(open?.id ?? '');
  expect(list?.tickets.find((ticket) => ticket.key === 'OPS-999')).toMatchObject({
    kind: 'other',
    stage: null,
  });
});
