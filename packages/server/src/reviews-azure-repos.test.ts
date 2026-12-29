import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { AzureReposSourceControl } from '../../adapter-azure-repos/src/azure-repos-source-control.js';
import { AzureReposConfigSchema } from '../../adapter-azure-repos/src/config.js';
import {
  azureSeed,
  BASE,
  fakeAzureRepos,
  TOKEN,
} from '../../adapter-azure-repos/src/test-support/fake-azure-repos.js';
import { createApp } from './app.js';
import { ReviewPageResponseSchema } from './reviews.js';

/**
 * The review page for an Azure Repos repository (project/repository, the number last), against the
 * stand-in for Azure DevOps, whose API shapes are from memory and unproved.
 */

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

function setup() {
  const azure = fakeAzureRepos(azureSeed());
  const base = loadConfig(DEMO);
  const deps: Deps = compose({ ...base, modules: { ...base.modules, review: true } });
  deps.sourceControl = new AzureReposSourceControl(
    AzureReposConfigSchema.parse({
      kind: 'azure-repos',
      baseUrl: BASE,
      tokenEnv: 'T',
      repos: ['insurer/claims-service', 'insurer/ios-app'],
    }),
    { token: TOKEN },
    { fetch: azure.fetch },
  );
  return { app: createApp(deps, { logError: () => undefined }), azure };
}

test('a pull request of a project/repository opens, and only reads', async () => {
  const { app, azure } = setup();
  const res = await app.request('/api/reviews/insurer/claims-service/42');
  expect(res.status).toBe(200);
  const body = ReviewPageResponseSchema.parse(await res.json());
  expect(body.pullRequest).toMatchObject({ repo: 'insurer/claims-service', number: 42 });
  expect(azure.calls.every((call) => call.method === 'GET')).toBe(true);
  expect(azure.forbidden).toEqual([]);
});

test('a repository not in the list, a deeper path, a number that is not one and a climbing path are plain 404s', async () => {
  const { app, azure } = setup();
  const before = azure.calls.length;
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
  expect(azure.calls.slice(before).every((call) => !call.path.includes('other'))).toBe(true);
});
