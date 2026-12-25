import { PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { GitHubConfigSchema } from './config.js';
import { GitHubSourceControl } from './github-source-control.js';

// What the GitHub suggestions do when GitHub answers with something it should not: the wrong
// types, far too much, names that mean something to JavaScript, and an error that could carry the token.

const TOKEN = 'ghp_MARKERtoken0123456789abcdefghijklmnop';
const config = GitHubConfigSchema.parse({
  kind: 'github',
  tokenEnv: 'GITHUB_TOKEN',
  repos: ['acme/web', 'acme/api'],
});
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
const source = (reply: (path: string) => Response | Promise<Response>) =>
  new GitHubSourceControl(
    config,
    { token: TOKEN },
    {
      fetch: (async (url: string | URL | Request) => {
        const target = new URL(String(url));
        return reply(`${target.pathname}${target.search}`);
      }) as typeof fetch,
    },
  );

test('repos: null, numbers, strings and nested lists in the list are skipped, not fatal', async () => {
  const got = await source(() =>
    json([null, 5, 'acme/x', [], { full_name: null }, { full_name: ['acme/y'] }, { full_name: 'acme/ok' }]),
  ).suggestRepos();
  expect(got).toEqual({ repos: ['acme/ok'], cut: false });
});

test('repos: an answer that is not a list gives none', async () => {
  for (const body of [null, 'x', 5, {}, { repositories: 'no' }]) {
    expect(await source(() => json(JSON.stringify(body))).suggestRepos()).toEqual({ repos: [], cut: false });
  }
});

test('repos: no more than 500 are kept, and the answer says it was cut', async () => {
  const page = (from: number) =>
    Array.from({ length: 100 }, (_, n) => ({ full_name: `acme/r${String(from + n).padStart(5, '0')}` }));
  let at = 0;
  const got = await source(() => {
    const body = page(at * 100);
    at += 1;
    return json(body, 200, { link: '<https://api.github.com/next>; rel="next"' });
  }).suggestRepos();
  expect(got.repos.length).toBeLessThanOrEqual(500);
  expect(got.cut).toBe(true);
});

test('repos: an enormous answer is refused before it is read in full', async () => {
  let pulled = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(1_000_000).fill(32));
      if (pulled > 100_000) controller.close();
    },
  });
  await expect(source(() => new Response(body, { status: 200 })).suggestRepos()).rejects.toBeInstanceOf(
    PortUnavailableError,
  );
  expect(pulled).toBeLessThan(40);
});

test('org owners: a list holding things that are not people is read without failing', async () => {
  const got = await source(() =>
    json([
      null,
      5,
      'octo',
      [],
      { login: 'octo' },
      { login: { x: 1 } },
      { login: 'a'.repeat(5000) },
      { login: '__proto__' },
    ]),
  ).orgOwners();
  expect(got).toEqual([{ org: 'acme', logins: ['octo'] }]);
});

test('org owners: a huge list is cut', async () => {
  const many = Array.from({ length: 50_000 }, (_, n) => ({ login: `u${n}` }));
  const [one] = await source(() => json(many)).orgOwners();
  expect(one?.logins.length).toBeLessThanOrEqual(100);
});

test('default branches: a branch that is not a plain ref, or is not text, is left out', async () => {
  const branches: Record<string, unknown> = {
    '/repos/acme/web': { default_branch: '../../etc' },
    '/repos/acme/api': { default_branch: 'main' },
  };
  expect(await source((path) => json(branches[path] ?? {})).defaultBranches()).toEqual([
    { repo: 'acme/api', branch: 'main' },
  ]);
  for (const value of [null, 5, ['main'], { a: 1 }, 'x'.repeat(10_000), 'a b', '-rf', 'a..b']) {
    expect(await source(() => json({ default_branch: value })).defaultBranches()).toEqual([]);
  }
  expect(await source(() => json(JSON.stringify(null))).defaultBranches()).toEqual([]);
});

test('a refusal from GitHub never carries the token, whatever the answer or the failure says', async () => {
  const echo = `Bearer ${TOKEN} ${TOKEN}`;
  const replies: Array<() => Response | Promise<Response>> = [
    () => json({ message: echo }, 422),
    () => json({ message: echo }, 500),
    () => json(echo, 403),
    () => {
      throw new Error(`connect failed ${echo}`);
    },
  ];
  for (const reply of replies) {
    const calls = [
      (s: GitHubSourceControl) => s.suggestRepos(),
      (s: GitHubSourceControl) => s.orgOwners(),
      (s: GitHubSourceControl) => s.defaultBranches(),
    ];
    for (const call of calls) {
      const error = await call(source(reply)).then(
        () => null,
        (one: unknown) => one,
      );
      if (error === null) continue;
      const shown = [String(error), (error as Error).message, String((error as Error).cause)].join('\n');
      expect(shown).not.toContain(TOKEN);
    }
  }
});
