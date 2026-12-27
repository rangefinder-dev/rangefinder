import { expect, test } from 'vitest';
import { GitLabConfigSchema } from './config.js';
import { GitLabSourceControl } from './gitlab-source-control.js';

// Names that mean something to JavaScript itself, sent by a host that is not to be trusted.

const REPO = 'acme/web';
const config = GitLabConfigSchema.parse({ kind: 'gitlab', tokenEnv: 'T', repos: [REPO] });

test('a directory entry whose kind is a name from Object.prototype is left out, not listed with a function for a kind', async () => {
  const entries = [
    { name: 'a', type: 'constructor', mode: '0' },
    { name: 'b', type: 'toString', mode: '0' },
    { name: 'c', type: '__proto__', mode: '0' },
    { name: 'd', type: 'hasOwnProperty', mode: '0' },
    { name: 'ok', type: 'blob', mode: '100644' },
  ];
  const fetch = (async () =>
    new Response(JSON.stringify(entries), { status: 200 })) as typeof globalThis.fetch;
  const listed = await new GitLabSourceControl(config, { token: 'x' }, { fetch }).listDirectory(
    REPO,
    '',
    'main',
  );
  expect(listed).toEqual([{ name: 'ok', type: 'file' }]);
});
