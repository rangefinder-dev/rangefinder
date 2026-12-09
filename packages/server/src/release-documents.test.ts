import { fileURLToPath } from 'node:url';
import { SAMPLE_TODAY } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { ReleasePackResponseSchema, type User } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

// The change log and the test summary are of a deployment (a fix version); release notes are of
// a release. Each has a hash of its own subject. Where a fix version still means a release, the
// combined pack is as it was, with nothing by subject.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_TYPE = { 'content-type': 'application/json' };

function setup(release: Record<string, unknown> = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true },
    release: { flagLevel: 'gradual', ...release },
  });
  const deps: Deps = compose(config, {}, { clock: { now: () => new Date(SAMPLE_TODAY) } });
  deps.identity = {
    identify: async (): Promise<User | null> => ({ id: 'ana', name: 'Ana Lima', email: 'ana@example.test' }),
  };
  const app = createApp(deps, { logError: () => undefined, releasePack: { keptMs: 0 } });
  const pack = async () =>
    ReleasePackResponseSchema.parse(await (await app.request('/api/releases/rel-2026-11')).json());
  const flag = (rung: string) =>
    app.request('/api/release-records/REL-1/flag', {
      method: 'POST',
      headers: JSON_TYPE,
      body: JSON.stringify({
        rung,
        audience: rung === 'group' ? '5% of policy holders' : null,
        note: '',
        rehearsed: rung === 'testers' ? null : true,
        rehearsalNote: rung === 'testers' ? '' : 'Rehearsed.',
        reason: 'The pilot date.',
        comment: 'Expectation is on the card.',
        gates: ['expectation-before-on'],
      }),
    });
  return { app, pack, flag };
}

test('a deployment has its own change log and test summary hashes, and a release its own notes, named for the release', async () => {
  const { pack } = setup();
  const page = await pack();
  const by = page.bySubject;
  expect(by?.deployment).toMatchObject({ id: 'rel-2026-11', name: '2026.11' });
  expect(by?.deployment.changeLogHash).toMatch(/^[0-9a-f]{64}$/);
  const release = by?.releases.find((one) => one.key === 'REL-1');
  expect(release?.name).toBe('Claims pilot');
  expect(release?.slices).toEqual(['CLAIM-1']);
  expect(release?.out).toBeNull();
  expect(release?.releaseNotes.startsWith('# Release notes: Claims pilot')).toBe(true);
  // Slices of the deployment that no release holds are named, not lost.
  expect(by?.inNoRelease).toContain('QUOTE-3');
  expect(by?.inNoRelease).not.toContain('CLAIM-1');
});

test('the release flag changes the notes and the hash of its release, and leaves the deployment documents as they were', async () => {
  const { pack, flag } = setup();
  const before = (await pack()).bySubject;
  const done = await flag('group');
  expect(done.status).toBe(200);
  const after = (await pack()).bySubject;
  const was = before?.releases.find((one) => one.key === 'REL-1');
  const now = after?.releases.find((one) => one.key === 'REL-1');
  expect(now?.out).toBe(true);
  expect(now?.hash).not.toBe(was?.hash);
  expect(after?.deployment.changeLogHash).toBe(before?.deployment.changeLogHash);
  expect(after?.deployment.testSummaryHash).toBe(before?.deployment.testSummaryHash);
});

test('where a fix version still means a release, the combined pack stands alone', async () => {
  const { pack } = setup({ deploymentMeaning: 'release' });
  const page = await pack();
  expect(page.bySubject).toBeUndefined();
  expect(page.documents.releaseNotes).toContain('# Release notes: 2026.11');
  expect(page.hash).toMatch(/^[0-9a-f]{64}$/);
});
