import { expect, test } from 'vitest';
import { GitHubConfigSchema } from './config.js';
import { GitHubSourceControl } from './github-source-control.js';

// What an admin may choose the repo list from: what the credential can see, of the listed owners.

const reply = (body: unknown, link = '') =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json', ...(link ? { link } : {}) },
  });

function make(pages: unknown[]) {
  const asked: string[] = [];
  let next = 0;
  const fetchPage = (async (url: string | URL | Request) => {
    asked.push(String(url));
    const page = pages[next] ?? [];
    next += 1;
    return reply(page, next < pages.length ? '<https://api.github.com/next>; rel="next"' : '');
  }) as typeof fetch;
  const config = GitHubConfigSchema.parse({
    kind: 'github',
    tokenEnv: 'GITHUB_TOKEN',
    repos: ['Acme/web'],
  });
  return { asked, source: new GitHubSourceControl(config, { token: 't' }, { fetch: fetchPage }) };
}

test('with a token: the repos it can reach, of the listed owners only, without archived or disabled ones', async () => {
  const { source, asked } = make([
    [
      { full_name: 'Acme/web' },
      { full_name: 'acme/api' },
      { full_name: 'acme/old', archived: true },
      { full_name: 'acme/off', disabled: true },
      { full_name: 'other/thing' },
      { full_name: 'not a repo' },
      { nope: 1 },
    ],
  ]);
  expect(await source.suggestRepos()).toEqual({ repos: ['acme/api', 'Acme/web'], cut: false });
  expect(asked).toHaveLength(1);
  expect(asked[0]).toContain(
    '/user/repos?affiliation=owner,organization_member,collaborator&per_page=100&page=1',
  );
});

test('it follows the pages, and says so when it stopped before the end', async () => {
  const many = Array.from({ length: 11 }, (_, page) => [{ full_name: `acme/r${page}` }]);
  const { source, asked } = make(many);
  const got = await source.suggestRepos();
  expect(asked).toHaveLength(10);
  expect(got.cut).toBe(true);
  expect(got.repos).toHaveLength(10);
});
