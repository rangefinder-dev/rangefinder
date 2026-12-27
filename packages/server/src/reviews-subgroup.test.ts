import { fileURLToPath } from 'node:url';
import { sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { GitLabConfigSchema } from '../../adapter-gitlab/src/config.js';
import { GitLabSourceControl } from '../../adapter-gitlab/src/gitlab-source-control.js';
import { BASE, fakeGitLab, TOKEN } from '../../adapter-gitlab/src/test-support/fake-gitlab.js';
import { createApp } from './app.js';
import { ReviewPageResponseSchema } from './reviews.js';

/**
 * The review page for a GitLab project that sits in a subgroup (group/subgroup/project): the
 * address keeps the number last, so three parts are GitHub's owner/name and more are GitLab's.
 * Against the stand-in for GitLab, whose API shapes are from memory and unproved.
 */

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NESTED = 'insurer/mobile/ios-app';
const DEEP = 'insurer/mobile/apps/ios-app';

function setup() {
  const seed = sampleSourceControl();
  const ios = seed.repos.find((one) => one.repo === 'insurer/ios-app');
  if (!ios) throw new Error('no sample repo');
  seed.repos.push({ ...structuredClone(ios), repo: NESTED }, { ...structuredClone(ios), repo: DEEP });
  const gitlab = fakeGitLab(seed);
  const base = loadConfig(DEMO);
  const deps: Deps = compose({ ...base, modules: { ...base.modules, review: true } });
  deps.sourceControl = new GitLabSourceControl(
    GitLabConfigSchema.parse({
      kind: 'gitlab',
      baseUrl: BASE,
      tokenEnv: 'T',
      repos: ['insurer/claims-service', NESTED, DEEP],
    }),
    { token: TOKEN },
    { fetch: gitlab.fetch },
  );
  const app = createApp(deps, { logError: () => undefined });
  return { app, gitlab };
}

test('a merge request in a subgroup project opens, with the project named whole', async () => {
  const { app, gitlab } = setup();
  const res = await app.request(`/api/reviews/${NESTED}/17`);
  expect(res.status).toBe(200);
  const body = ReviewPageResponseSchema.parse(await res.json());
  expect(body.pullRequest).toMatchObject({ repo: NESTED, number: 17 });
  // The project went to GitLab as one encoded segment.
  expect(gitlab.calls.some((call) => call.path.includes('/projects/insurer%2Fmobile%2Fios-app/'))).toBe(true);
  expect(gitlab.calls.every((call) => call.method === 'GET')).toBe(true);
});

test('a deeper subgroup opens too, and the three-part address of the first project is unchanged', async () => {
  const { app } = setup();
  const deep = await app.request(`/api/reviews/${DEEP}/17`);
  expect(deep.status).toBe(200);
  expect(ReviewPageResponseSchema.parse(await deep.json()).pullRequest.repo).toBe(DEEP);
  const plain = await app.request('/api/reviews/insurer/claims-service/42');
  expect(plain.status).toBe(200);
  expect(ReviewPageResponseSchema.parse(await plain.json()).pullRequest.repo).toBe('insurer/claims-service');
});

test('a project not in the list, a number that is not one and a climbing path are plain 404s', async () => {
  const { app, gitlab } = setup();
  const before = gitlab.calls.length;
  for (const path of [
    '/api/reviews/insurer/mobile/other/17',
    `/api/reviews/${NESTED}/abc`,
    `/api/reviews/${NESTED}/0`,
    '/api/reviews/insurer/mobile/../ios-app/17',
    '/api/reviews/insurer/%2e%2e/mobile/ios-app/17',
    '/api/reviews/insurer/mobile/ios-app%2Fx/17',
    '/api/reviews/insurer//mobile/ios-app/17',
  ]) {
    const res = await app.request(path);
    expect([400, 404], path).toContain(res.status);
    expect(await res.text()).not.toMatch(/node_modules|\.ts:\d+|ZodError/);
  }
  // Nothing outside the list was ever requested.
  expect(gitlab.calls.slice(before).every((call) => !call.path.includes('other'))).toBe(true);
});

test('running a review and recording a decision work on a subgroup project, only by POST with JSON', async () => {
  const { app } = setup();
  const url = `/api/reviews/${NESTED}/17`;
  expect((await app.request(`${url}/run`, { method: 'GET' })).status).toBe(404);
  const noType = await app.request(`${url}/run`, { method: 'POST', body: '{}' });
  expect(noType.status).toBe(415);
  const ran = await app.request(`${url}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: false }),
  });
  expect(ran.status).toBe(200);
  const bad = await app.request(`${url}/decisions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"nonsense":true}',
  });
  expect(bad.status).toBe(400);
});
