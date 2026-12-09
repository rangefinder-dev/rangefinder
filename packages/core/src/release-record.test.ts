import { expect, test } from 'vitest';
import {
  DEPLOYMENT_MEANINGS,
  DEPLOYMENT_WORDS,
  RELEASE_WORDS,
  type ReleaseRecord,
  ReleaseRecordSchema,
  readReleases,
} from './release-record.js';

const record = (over: Partial<ReleaseRecord> = {}): ReleaseRecord => ({
  key: 'REL-1',
  name: 'Claims pilot',
  url: null,
  outcome: 'Customers can photograph a receipt.',
  owner: 'Priya Nair',
  neededBy: '2027-03-01',
  sliceKeys: ['CLAIM-1', 'CLAIM-2'],
  status: 'In progress',
  done: false,
  ...over,
});

test('the words say what a deployment is and what a release is', () => {
  expect(DEPLOYMENT_WORDS).toMatch(/fix version/i);
  expect(RELEASE_WORDS).toMatch(/business decision/i);
  expect(RELEASE_WORDS).toMatch(/one release flag/i);
  expect(DEPLOYMENT_MEANINGS).toEqual(['deployment', 'release']);
});

test('a record is read strictly: an extra field is refused', () => {
  expect(ReleaseRecordSchema.safeParse(record()).success).toBe(true);
  expect(ReleaseRecordSchema.safeParse({ ...record(), who: 'x' }).success).toBe(false);
  expect(ReleaseRecordSchema.safeParse(record({ neededBy: '2027-02-30' })).success).toBe(false);
});

test('which release holds each slice', () => {
  const read = readReleases([record(), record({ key: 'REL-2', name: 'Renewals', sliceKeys: ['RENEW-1'] })]);
  expect(read.holding.get('CLAIM-1')).toEqual(['REL-1']);
  expect(read.holding.get('RENEW-1')).toEqual(['REL-2']);
  expect(read.said).toEqual([]);
});

test('a release with no slices is said plainly, by name and key', () => {
  const read = readReleases([record({ sliceKeys: [] })]);
  expect(read.empty).toEqual(['REL-1']);
  expect(read.said).toEqual([
    'The release Claims pilot (REL-1) holds no slices, so there is nothing behind its flag yet.',
  ]);
});

test('a slice in two releases is said plainly, and is held by both', () => {
  const read = readReleases([
    record(),
    record({ key: 'REL-2', name: 'Renewals', sliceKeys: ['CLAIM-2', 'RENEW-1'] }),
  ]);
  expect(read.holding.get('CLAIM-2')).toEqual(['REL-1', 'REL-2']);
  expect(read.inTwo).toEqual([{ sliceKey: 'CLAIM-2', releases: ['REL-1', 'REL-2'] }]);
  expect(read.said).toEqual([
    'CLAIM-2 is in two releases, Claims pilot (REL-1) and Renewals (REL-2). Which one it goes out with is for people to settle: its needed-by is taken from the earlier release and nothing says it is released from either flag alone.',
  ]);
});

test('three releases are named as a list, and the same slice twice in one release counts once', () => {
  const read = readReleases([
    record({ sliceKeys: ['CLAIM-1', 'CLAIM-1'] }),
    record({ key: 'REL-2', name: 'B', sliceKeys: ['CLAIM-1'] }),
    record({ key: 'REL-3', name: 'C', sliceKeys: ['CLAIM-1'] }),
  ]);
  expect(read.holding.get('CLAIM-1')).toEqual(['REL-1', 'REL-2', 'REL-3']);
  expect(read.said[0]).toMatch(/in 3 releases, Claims pilot \(REL-1\), B \(REL-2\) and C \(REL-3\)/);
});

test('a slice needed-by comes from its release; in two releases the earlier one binds', () => {
  const read = readReleases([
    record({ neededBy: '2027-03-01' }),
    record({ key: 'REL-2', name: 'Renewals', neededBy: '2027-02-01', sliceKeys: ['CLAIM-2'] }),
    record({ key: 'REL-3', name: 'Undated', neededBy: null, sliceKeys: ['CLAIM-3'] }),
  ]);
  expect(read.neededBy.get('CLAIM-1')).toEqual({
    release: 'REL-1',
    name: 'Claims pilot',
    date: '2027-03-01',
  });
  expect(read.neededBy.get('CLAIM-2')).toEqual({ release: 'REL-2', name: 'Renewals', date: '2027-02-01' });
  expect(read.neededBy.has('CLAIM-3')).toBe(false);
});
