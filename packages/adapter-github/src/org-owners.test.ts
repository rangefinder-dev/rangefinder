import { expect, test } from 'vitest';
import { GitHubConfigSchema } from './config.js';
import { GitHubSourceControl } from './github-source-control.js';

// Who GitHub says own each organisation the file lists: logins only, for a person to match up.

test('the owners of each listed organisation, once each; one that cannot be read, or a bad login, is left out', async () => {
  const asked: string[] = [];
  const fetchOwners = (async (url: string | URL | Request) => {
    const target = new URL(String(url));
    asked.push(`${target.pathname}${target.search}`);
    if (target.pathname === '/orgs/acme/members') {
      return new Response(JSON.stringify([{ login: 'octo' }, { login: 'bad login' }, { nope: 1 }]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  const config = GitHubConfigSchema.parse({
    kind: 'github',
    tokenEnv: 'GITHUB_TOKEN',
    repos: ['acme/web', 'acme/api', 'solo/thing'],
  });
  const source = new GitHubSourceControl(config, { token: 't' }, { fetch: fetchOwners });
  expect(await source.orgOwners()).toEqual([{ org: 'acme', logins: ['octo'] }]);
  expect(asked).toEqual([
    '/orgs/acme/members?role=admin&per_page=100',
    '/orgs/solo/members?role=admin&per_page=100',
  ]);
});
