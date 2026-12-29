import { expect, test } from 'vitest';
import { AzureReposSourceControl } from './azure-repos-source-control.js';
import { AzureReposConfigSchema } from './config.js';

// Names that mean something to JavaScript itself, sent by a host that is not to be trusted.

const REPO = 'acme/web';
const config = AzureReposConfigSchema.parse({
  kind: 'azure-repos',
  baseUrl: 'https://devops.example/example-org',
  tokenEnv: 'T',
  repos: [REPO],
});

test('a directory entry whose kind is a name from Object.prototype is left out, not listed with a function for a kind', async () => {
  const value = [
    { path: '/src', gitObjectType: 'tree', isFolder: true },
    { path: '/src/a', gitObjectType: 'constructor' },
    { path: '/src/b', gitObjectType: 'toString' },
    { path: '/src/c', gitObjectType: '__proto__' },
    { path: '/src/ok', gitObjectType: 'blob' },
  ];
  const fetch = (async () =>
    new Response(JSON.stringify({ count: 5, value }), { status: 200 })) as typeof globalThis.fetch;
  const listed = await new AzureReposSourceControl(config, { token: 'x' }, { fetch }).listDirectory(
    REPO,
    'src',
    'main',
  );
  expect(listed).toEqual([{ name: 'ok', type: 'file' }]);
});

test('a row that is a deeper path than the folder asked for is not listed as in it', async () => {
  const value = [
    { path: '/src', gitObjectType: 'tree', isFolder: true },
    { path: '/src/deep/er', gitObjectType: 'blob' },
    { path: '/elsewhere/x', gitObjectType: 'blob' },
    { path: '/src/ok', gitObjectType: 'blob' },
  ];
  const fetch = (async () =>
    new Response(JSON.stringify({ count: 4, value }), { status: 200 })) as typeof globalThis.fetch;
  expect(
    await new AzureReposSourceControl(config, { token: 'x' }, { fetch }).listDirectory(REPO, 'src', 'main'),
  ).toEqual([{ name: 'ok', type: 'file' }]);
});
