import { InMemoryReleaseRecords, InMemoryTracker, sampleData } from '@rangefinder-dev/adapter-memory';
import type { ReleaseRecord } from '@rangefinder-dev/core';
import { releaseRecordsContract } from './release-records-contract.js';

const base = sampleData(undefined, { release: true });
const extra = (key: string, name: string, sliceKeys: string[]): ReleaseRecord => ({
  key,
  name,
  url: null,
  outcome: '',
  owner: null,
  neededBy: null,
  sliceKeys,
  status: 'Open',
  done: false,
});
// Out of key order, and REL-10 after REL-2 only when numbers are compared as numbers.
const seed = {
  ...base,
  releaseRecords: [
    extra('REL-10', 'Ten', []),
    ...(base.releaseRecords ?? []),
    extra('REL-2', 'Two', ['QUOTE-3']),
  ],
};

releaseRecordsContract(
  'InMemoryReleaseRecords',
  async (given) => {
    const tracker = new InMemoryTracker(given);
    const records = new InMemoryReleaseRecords(tracker);
    return { records, failNext: () => records.failNextCall(), requests: () => records.reads };
  },
  seed,
);
