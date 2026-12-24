import { expect, test } from 'vitest';
import { GitHubConfigSchema } from './config.js';
import { GitHubSourceControl } from './github-source-control.js';

// What the main line could be filled in from: each listed repo's default branch.

test('each repo gives its default branch; one that cannot be read, or names a bad branch, is left out', async () => {
  const fetchRepo = (async (url: string | URL | Request) => {
    const path = new URL(String(url)).pathname;
    const body: Record<string, unknown> = {
      '/repos/acme/web': { default_branch: 'trunk' },
      '/repos/acme/api': { default_branch: 'main' },
      '/repos/acme/odd': { default_branch: '../evil' },
    };
    if (!(path in body)) return new Response('{}', { status: 404 });
    return new Response(JSON.stringify(body[path]), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as typeof fetch;
  const config = GitHubConfigSchema.parse({
    kind: 'github',
    tokenEnv: 'GITHUB_TOKEN',
    repos: ['acme/web', 'acme/api', 'acme/odd', 'acme/gone'],
  });
  const source = new GitHubSourceControl(config, { token: 't' }, { fetch: fetchRepo });
  expect(await source.defaultBranches()).toEqual([
    { repo: 'acme/web', branch: 'trunk' },
    { repo: 'acme/api', branch: 'main' },
  ]);
});
