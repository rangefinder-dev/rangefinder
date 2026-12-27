import { fileURLToPath } from 'node:url';
import { sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { BitbucketSourceControl } from '../../adapter-bitbucket/src/bitbucket-source-control.js';
import { BitbucketConfigSchema } from '../../adapter-bitbucket/src/config.js';
import { BASE, fakeBitbucket, TOKEN } from '../../adapter-bitbucket/src/test-support/fake-bitbucket.js';
import { createApp } from './app.js';
import { ReviewPageResponseSchema } from './reviews.js';

/**
 * The review page for a Bitbucket repository (workspace/repository, the number last), against the
 * stand-in for Bitbucket, whose API shapes are from memory and unproved.
 */

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

function setup() {
  const bitbucket = fakeBitbucket(sampleSourceControl());
  const base = loadConfig(DEMO);
  const deps: Deps = compose({ ...base, modules: { ...base.modules, review: true } });
  deps.sourceControl = new BitbucketSourceControl(
    BitbucketConfigSchema.parse({
      kind: 'bitbucket',
      baseUrl: BASE,
      tokenEnv: 'T',
      repos: ['insurer/claims-service', 'insurer/ios-app'],
    }),
    { token: TOKEN },
    { fetch: bitbucket.fetch },
  );
  return { app: createApp(deps, { logError: () => undefined }), bitbucket };
}

test('a pull request of a workspace/repository opens, and only reads', async () => {
  const { app, bitbucket } = setup();
  const res = await app.request('/api/reviews/insurer/claims-service/42');
  expect(res.status).toBe(200);
  const body = ReviewPageResponseSchema.parse(await res.json());
  expect(body.pullRequest).toMatchObject({ repo: 'insurer/claims-service', number: 42 });
  expect(bitbucket.calls.every((call) => call.method === 'GET')).toBe(true);
  expect(bitbucket.forbidden).toEqual([]);
});

test('a repository not in the list, a deeper path, a number that is not one and a climbing path are plain 404s', async () => {
  const { app, bitbucket } = setup();
  const before = bitbucket.calls.length;
  for (const path of [
    '/api/reviews/insurer/other/17',
    '/api/reviews/insurer/mobile/ios-app/17',
    '/api/reviews/insurer/claims-service/abc',
    '/api/reviews/insurer/claims-service/0',
    '/api/reviews/insurer/../claims-service/42',
    '/api/reviews/insurer/claims-service%2Fx/42',
  ]) {
    const res = await app.request(path);
    expect([400, 404], path).toContain(res.status);
    expect(await res.text()).not.toMatch(/node_modules|\.ts:\d+|ZodError/);
  }
  expect(bitbucket.calls.slice(before).every((call) => !call.path.includes('other'))).toBe(true);
});
