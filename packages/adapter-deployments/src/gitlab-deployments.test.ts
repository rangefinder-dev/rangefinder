import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { GitLabDeploymentsConfigSchema } from './config.js';
import { GitLabDeployments } from './gitlab-deployments.js';
import {
  ELSEWHERE,
  type FakeDeploymentsOptions,
  fakeGitLabDeployments,
  GITLAB_BASE,
  sampleDeployments,
  TOKEN,
} from './test-support/fake-deployments.js';

const NOW = new Date('2026-03-10T12:00:00.000Z');
const SINCE = new Date(NOW.getTime() - 7 * 24 * 3_600_000);

function make(
  options: FakeDeploymentsOptions = {},
  config: Record<string, unknown> = {},
  seed = sampleDeployments(NOW),
  token = TOKEN,
) {
  const fake = fakeGitLabDeployments(seed, options);
  const parsed = GitLabDeploymentsConfigSchema.parse({
    kind: 'gitlab',
    baseUrl: GITLAB_BASE,
    tokenEnv: 'DEPLOY_TOKEN',
    repos: ['example/service', 'example/worker'],
    ...config,
  });
  return { fake, adapter: new GitLabDeployments(parsed, token, { fetch: fake.fetch }) };
}

describe('GitLabDeployments', () => {
  test('reads the deployments in the window with their environment and state, newest first, by GET only', async () => {
    const { adapter, fake } = make();
    const { facts, notes } = await adapter.listFacts({ since: SINCE });
    expect(notes).toEqual([]);
    expect(facts.map((one) => `${one.repo}#${one.ref}@${one.environment}:${one.state}`)).toEqual([
      'example/service#v1.4.0@production:in-progress',
      'example/service#v1.3.1@production:failure',
      'example/worker#main@Production:success',
      'example/worker#main@Production:queued',
      'example/service#v1.3.0@production:success',
      'example/service#feature/x@staging:success',
    ]);
    expect(fake.writes()).toEqual([]);
    // A project path with slashes is one encoded segment.
    expect(fake.requests.some((one) => one.path.includes('/projects/example%2Fservice/deployments?'))).toBe(
      true,
    );
  });

  test('for the DORA measures: production only, failed or not, and unfinished ones counted and left out', async () => {
    const { adapter } = make();
    const list = await adapter.listDeployments({ since: SINCE });
    expect(list.deployments.map((one) => [one.id, one.failed])).toEqual([
      ['example/service#904', false],
      ['example/worker#77', false],
      ['example/service#905', true],
    ]);
    expect(list.notes.join(' ')).toContain('read from GitLab deployments');
  });

  test('a project that is missing is said, and the others are read; none readable is unavailable', async () => {
    const seed = sampleDeployments(NOW);
    const worker = seed.repos[1];
    if (worker) worker.missing = true;
    const { adapter } = make({}, {}, seed);
    const { notes } = await adapter.listFacts({ since: SINCE });
    expect(notes).toEqual([
      'Deployments of example/worker were not read: GitLab says there is no such project for this token.',
    ]);
    const none = make({}, {}, sampleDeployments(NOW), 'wrong-token');
    const error = await none.adapter.listFacts({ since: SINCE }).catch((one: unknown) => one);
    expect(error).toBeInstanceOf(PortUnavailableError);
    expect(String((error as Error).cause)).not.toContain('wrong-token');
  });

  test('setup inspection lists environments and says which production name is not seen', async () => {
    const { adapter } = make({}, { productionEnvironments: ['live'] });
    const found = await adapter.inspect();
    expect(found.repos.map((one) => [one.repo, one.reading, one.environments])).toEqual([
      ['example/service', 'allowed', ['production', 'staging']],
      ['example/worker', 'allowed', ['Production']],
    ]);
    expect(found.productionNotSeen).toEqual(['live']);
  });

  const cases: Array<[string, FakeDeploymentsOptions, RegExp]> = [
    ['a rate limit', { rateLimited: true }, /limiting how often this token may ask; retry in 30 seconds/],
    ['a redirect', { redirect: true }, /redirect, which is never followed/],
    ['a sign-in page', { html: true }, /web page instead of data/],
    ['a server fault', { failWith: 500 }, /answered 500/],
    ['the network', { network: true }, /could not be reached/],
  ];
  for (const [name, options, words] of cases) {
    test(`${name} is said without the token or an address`, async () => {
      const { adapter } = make(options);
      const error = await adapter.listFacts({ since: SINCE }).catch((one: unknown) => one);
      const said = String((error as Error).cause);
      expect(said).toMatch(words);
      for (const secret of [TOKEN, GITLAB_BASE, ELSEWHERE]) expect(said).not.toContain(secret);
    });
  }
});
