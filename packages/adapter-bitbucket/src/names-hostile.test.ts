import { expect, test } from 'vitest';
import { BitbucketSourceControl } from './bitbucket-source-control.js';
import { BitbucketConfigSchema } from './config.js';

// Names that mean something to JavaScript itself, sent by a host that is not to be trusted.

const REPO = 'acme/web';
const config = BitbucketConfigSchema.parse({ kind: 'bitbucket', tokenEnv: 'T', repos: [REPO] });

test('a directory entry whose kind is a name from Object.prototype is left out, not listed with a function for a kind', async () => {
  const values = [
    { path: 'src/a', type: 'constructor' },
    { path: 'src/b', type: 'toString' },
    { path: 'src/c', type: '__proto__' },
    { path: 'src/ok', type: 'commit_file' },
  ];
  const fetch = (async () =>
    new Response(JSON.stringify({ values, pagelen: 100 }), { status: 200 })) as typeof globalThis.fetch;
  const listed = await new BitbucketSourceControl(config, { token: 'x' }, { fetch }).listDirectory(
    REPO,
    'src',
    'main',
  );
  expect(listed).toEqual([{ name: 'ok', type: 'file' }]);
});
