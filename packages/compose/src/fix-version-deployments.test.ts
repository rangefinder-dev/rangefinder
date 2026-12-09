import { fileURLToPath } from 'node:url';
import { InMemoryReleases, InMemoryTracker, sampleData } from '@rangefinder-dev/adapter-memory';
import { expect, test } from 'vitest';
import { compose } from './compose.js';
import { loadConfig, RangefinderConfigSchema } from './config.js';
import { DEPLOYMENT_IS, FixVersionDeployments } from './fix-version-deployments.js';

const releasesOf = () =>
  new InMemoryReleases(new InMemoryTracker(sampleData(undefined, { release: true })), { darkLabel: 'dark' });
const SINCE = new Date('2026-06-01T00:00:00.000Z');

test('each released fix version is a deployment, at its release date, and an unreleased one is not', async () => {
  const read = await new FixVersionDeployments(releasesOf()).listDeployments({ since: SINCE });
  const ids = read.deployments.map((one) => one.id);
  expect(ids).toContain('rel-2026-10');
  expect(ids).not.toContain('rel-2026-11');
  const october = read.deployments.find((one) => one.id === 'rel-2026-10');
  expect(october?.at.slice(0, 10)).toBe('2026-11-02');
  // Nothing the version cannot say is said for it.
  expect(october).toMatchObject({ failed: null, restoredAt: null, rework: null, changeStartedAt: [] });
  expect(read.deployments.map((one) => one.at)).toEqual([...read.deployments.map((one) => one.at)].sort());
});

test('those before the window are left out, and the words say plainly what a deployment is here', async () => {
  const read = await new FixVersionDeployments(releasesOf()).listDeployments({
    since: new Date('2026-11-01T00:00:00.000Z'),
  });
  expect(read.deployments.map((one) => one.id)).toEqual(['rel-2026-10']);
  expect(read.notes).toContain(DEPLOYMENT_IS);
  expect(DEPLOYMENT_IS).toMatch(/^A deployment here is a fix version the tracker marks released/);
});

test('a site that reads a fix version as a deployment has them as the source of deployments; one that reads it as a release has none', () => {
  const demo = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
  const base = loadConfig(demo);
  const make = (release: Record<string, unknown>) =>
    compose(
      RangefinderConfigSchema.parse({ ...base, modules: { ...base.modules, release: true }, release }),
      {},
    );
  expect(make({}).deployments).toBeInstanceOf(FixVersionDeployments);
  expect(make({ deploymentMeaning: 'release' }).deployments ?? null).toBeNull();
});
