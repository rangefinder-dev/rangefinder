import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { type GitHubDeploymentsConfig, GitHubDeploymentsConfigSchema } from './config.js';
import { GitHubDeployments } from './github-deployments.js';
import {
  ELSEWHERE,
  type FakeDeploymentsOptions,
  fakeGitHubDeployments,
  GITHUB_BASE,
  sampleDeployments,
  TOKEN,
} from './test-support/fake-deployments.js';

const NOW = new Date('2026-03-10T12:00:00.000Z');
const SINCE = new Date(NOW.getTime() - 7 * 24 * 3_600_000);

function make(
  options: FakeDeploymentsOptions = {},
  config: Partial<GitHubDeploymentsConfig> & { repos?: string[] } = {},
  seed = sampleDeployments(NOW),
  token = TOKEN,
) {
  const fake = fakeGitHubDeployments(seed, options);
  const parsed = GitHubDeploymentsConfigSchema.parse({
    kind: 'github',
    apiUrl: GITHUB_BASE,
    tokenEnv: 'DEPLOY_TOKEN',
    repos: ['example/service', 'example/worker'],
    ...config,
  });
  return { fake, adapter: new GitHubDeployments(parsed, token, { fetch: fake.fetch }) };
}

describe('GitHubDeployments facts', () => {
  test('reads every deployment in the window, newest first, with its environment, state and short sha', async () => {
    const { adapter, fake } = make();
    const { facts, notes } = await adapter.listFacts({ since: SINCE });
    expect(notes).toEqual([]);
    // 902 (ten days ago) is before the window.
    expect(facts.map((one) => `${one.repo}#${one.ref}@${one.environment}:${one.state}`)).toEqual([
      'example/service#v1.4.0@production:in-progress',
      'example/service#v1.3.1@production:failure',
      'example/worker#main@Production:success',
      'example/worker#main@Production:queued',
      'example/service#v1.3.0@production:inactive',
      'example/service#feature/x@staging:success',
    ]);
    const first = facts[0];
    expect(first?.sha).toBe('f00dfee');
    expect(facts.every((one) => one.production === (one.environment.toLowerCase() === 'production'))).toBe(
      true,
    );
    expect(fake.writes()).toEqual([]);
  });

  test('a link is kept only if it is https, and a deployment with no status is queued', async () => {
    const { adapter } = make();
    const { facts } = await adapter.listFacts({ since: SINCE });
    expect(facts.find((one) => one.ref === 'v1.3.1')?.url).toBe('https://ci.example/run/905');
    expect(facts.find((one) => one.ref === 'feature/x')?.url).toBeNull();
    expect(facts.find((one) => one.sha.startsWith('ddddddd'))?.state).toBe('queued');
  });

  test('the time of a success is the time of its success status, not of its creation', async () => {
    const { adapter } = make();
    const { facts } = await adapter.listFacts({ since: SINCE });
    const done = facts.find((one) => one.ref === 'feature/x');
    expect(done?.at).toBe(new Date(NOW.getTime() - 39.5 * 3_600_000).toISOString());
  });

  test('only GET requests are made, to the configured repositories, with the token as a bearer', async () => {
    const seen: Array<{ url: string; auth: string | null }> = [];
    const { fake } = make();
    const spy: typeof fetch = async (input, init) => {
      seen.push({ url: String(input), auth: new Headers(init?.headers).get('authorization') });
      return fake.fetch(input, init);
    };
    const config = GitHubDeploymentsConfigSchema.parse({
      kind: 'github',
      apiUrl: GITHUB_BASE,
      tokenEnv: 'X',
      repos: ['example/service'],
    });
    await new GitHubDeployments(config, TOKEN, { fetch: spy }).listFacts({ since: SINCE });
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.every((one) => one.url.startsWith(`${GITHUB_BASE}/repos/example/service/`))).toBe(true);
    expect(seen.every((one) => one.auth === `Bearer ${TOKEN}`)).toBe(true);
    expect(fake.writes()).toEqual([]);
  });

  test('a repository that is not listed is never asked about', async () => {
    const { adapter, fake } = make({}, { repos: ['example/service'] });
    await adapter.listFacts({ since: SINCE });
    expect(fake.requests.some((one) => one.path.includes('example/worker'))).toBe(false);
  });

  test('more deployments than the bound are cut, and it is said', async () => {
    const seed = sampleDeployments(NOW);
    const repo = seed.repos[0];
    if (!repo) throw new Error('no repo');
    for (let id = 1000; id < 1130; id += 1) {
      repo.deployments.push({
        id,
        ref: `r${id}`,
        sha: 'e'.repeat(40),
        environment: 'production',
        createdAt: new Date(NOW.getTime() - (id - 999) * 60_000).toISOString(),
        statuses: [{ state: 'success', at: new Date(NOW.getTime() - (id - 999) * 60_000).toISOString() }],
      });
    }
    const { adapter } = make({}, { repos: ['example/service'], maxPerRepo: 120 }, seed);
    const { facts, notes } = await adapter.listFacts({ since: SINCE });
    expect(facts).toHaveLength(120);
    expect(notes).toEqual([
      'Only the newest 120 deployments of example/service are read: older ones in the window are not here.',
    ]);
  });

  test('one repository the token may not read is said, and the rest are read', async () => {
    const seed = sampleDeployments(NOW);
    const worker = seed.repos[1];
    if (worker) worker.denied = true;
    const { adapter } = make({}, {}, seed);
    const { facts, notes } = await adapter.listFacts({ since: SINCE });
    expect(facts.every((one) => one.repo === 'example/service')).toBe(true);
    expect(notes).toEqual(['Deployments of example/worker were not read: this token may not read them.']);
  });

  test('when no repository can be read the source is unavailable, without the token in the words', async () => {
    const { adapter } = make({}, {}, sampleDeployments(NOW), 'wrong-token');
    const error = await adapter.listFacts({ since: SINCE }).catch((one: unknown) => one);
    expect(error).toBeInstanceOf(PortUnavailableError);
    expect(JSON.stringify([String((error as Error).cause), (error as Error).message])).not.toContain(
      'wrong-token',
    );
    expect((error as PortUnavailableError).port).toBe('deployments');
  });
});

describe('GitHubDeployments for the DORA measures', () => {
  test('production only: a failure is failed, a success (even later superseded) is not, and unfinished ones are left out and counted', async () => {
    const { adapter } = make();
    const list = await adapter.listDeployments({ since: SINCE });
    expect(list.deployments.map((one) => [one.id, one.failed])).toEqual([
      ['example/service#904', false],
      ['example/worker#77', false],
      ['example/service#905', true],
    ]);
    // What GitHub does not report stays unknown, so those measures stay n/a.
    for (const one of list.deployments) {
      expect(one.restoredAt).toBeNull();
      expect(one.rework).toBeNull();
      expect(one.changeStartedAt).toEqual([]);
    }
    expect(list.notes.join(' ')).toContain('read from GitHub deployments');
    expect(list.notes.join(' ')).toContain('2 deployments were not finished or not understood');
  });

  test('environment names are matched without regard to letter case, and others can be named', async () => {
    const { adapter } = make({}, { productionEnvironments: ['staging'] });
    const list = await adapter.listDeployments({ since: SINCE });
    expect(list.deployments.map((one) => one.id)).toEqual(['example/service#903']);
  });
});

describe('GitHubDeployments setup inspection', () => {
  test('says what each repository allows and which environments exist, and which production name is not seen', async () => {
    const { adapter } = make({}, { productionEnvironments: ['production', 'live'] });
    const found = await adapter.inspect();
    expect(found.repos).toEqual([
      {
        repo: 'example/service',
        reading: 'allowed',
        environments: ['production', 'staging'],
        hasDeployments: true,
      },
      { repo: 'example/worker', reading: 'allowed', environments: ['Production'], hasDeployments: true },
    ]);
    expect(found.productionNotSeen).toEqual(['live']);
  });

  test('a denied repository, a missing one, and environments that cannot be listed are each told apart', async () => {
    const seed = sampleDeployments(NOW);
    const [service, worker] = seed.repos;
    if (!service || !worker) throw new Error('seed');
    service.environments = null;
    worker.denied = true;
    seed.repos.push({ repo: 'example/gone', environments: [], deployments: [], missing: true });
    const { adapter } = make({}, { repos: ['example/service', 'example/worker', 'example/gone'] }, seed);
    const found = await adapter.inspect();
    expect(found.repos.map((one) => [one.repo, one.reading, one.environments])).toEqual([
      ['example/service', 'allowed', null],
      ['example/worker', 'denied', null],
      ['example/gone', 'missing', null],
    ]);
    // Nothing was listed, so no claim is made about production.
    expect(found.productionNotSeen).toEqual([]);
  });
});

describe('GitHubDeployments failures say what happened, and never the token or an address', () => {
  const cases: Array<[string, FakeDeploymentsOptions, RegExp]> = [
    ['a rate limit', { rateLimited: true }, /limiting how often this token may ask; retry after 20/],
    ['a redirect', { redirect: true }, /redirect, which is never followed/],
    ['a sign-in page', { html: true }, /web page instead of data/],
    ['a server fault', { failWith: 502 }, /answered 502/],
    ['a body of the wrong shape', { badShape: true }, /shape this adapter does not understand/],
    ['the network', { network: true }, /could not be reached/],
  ];
  for (const [name, options, words] of cases) {
    test(name, async () => {
      const { adapter } = make(options);
      const error = await adapter.listFacts({ since: SINCE }).catch((one: unknown) => one);
      expect(error).toBeInstanceOf(PortUnavailableError);
      const said = String((error as Error).cause);
      expect(said).toMatch(words);
      expect(said).not.toContain(TOKEN);
      expect(said).not.toContain(GITHUB_BASE);
      expect(said).not.toContain(ELSEWHERE);
    });
  }
});
