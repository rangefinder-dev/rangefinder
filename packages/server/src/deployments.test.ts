import { fileURLToPath } from 'node:url';
import { SAMPLE_TODAY } from '@rangefinder-dev/adapter-memory';
import { compose, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { ChangesResponseSchema, DeploymentBoardResponseSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import {
  fakeGitHubDeployments,
  GITHUB_BASE,
  sampleDeployments,
  TOKEN,
} from '../../adapter-deployments/src/test-support/fake-deployments.js';
import { createApp } from './app.js';
import { checkSection, checkSectionNames } from './check.js';
import { checkParts, secretsOf } from './check-parts.js';

/**
 * Deployments read from GitHub (the stand-in, whose API shapes were written from memory) and where
 * they show: what changed, the deployment board, the DORA measures' words and the Setup check. Each
 * says what it was read from, none overrides what a person recorded without saying so, and nothing
 * is written.
 */

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = new Date(SAMPLE_TODAY);
const env = { DEPLOY_TOKEN: TOKEN };

function setup(
  over: { repos?: string[]; deployments?: boolean; fake?: Parameters<typeof fakeGitHubDeployments>[1] } = {},
) {
  const seed = sampleDeployments(NOW);
  // Refs that name the demo's fix version, so the deployment board can find them.
  const service = seed.repos[0];
  if (service) {
    for (const one of service.deployments) {
      if (one.ref === 'v1.3.1') one.ref = 'v2026.11';
    }
  }
  const fake = fakeGitHubDeployments(seed, over.fake);
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true, operate: true, reporting: true },
    release: { flagLevel: 'gradual' },
    ...(over.deployments === false
      ? {}
      : {
          deployments: {
            kind: 'github',
            apiUrl: GITHUB_BASE,
            tokenEnv: 'DEPLOY_TOKEN',
            repos: over.repos ?? ['example/service', 'example/worker'],
          },
        }),
  });
  const outbound = { fetch: fake.fetch, wrapAgent: <T>(agent: T) => agent };
  const deps = compose(config, env, { clock: { now: () => NOW }, outbound: outbound as never });
  const app = createApp(deps, { logError: () => undefined });
  return { fake, config, deps, app, outbound };
}

test('what changed lists production deployments as read, says where from, leaves other environments out and says so', async () => {
  const { app, fake } = setup();
  const res = await app.request('/api/changes?window=7d');
  expect(res.status).toBe(200);
  const changes = ChangesResponseSchema.parse(await res.json());
  const deployed = changes.lines.filter((line) => line.kind === 'deployment');
  expect(deployed.length).toBe(5);
  for (const line of deployed) {
    expect(line.what).toContain('read from GitHub deployments');
    expect(line.what).toMatch(/Deployment to (production|Production)/);
  }
  expect(deployed.some((line) => line.what.includes('failed'))).toBe(true);
  expect(deployed.some((line) => line.url === 'https://ci.example/run/905')).toBe(true);
  expect(changes.notes.join(' ')).toContain(
    '1 deployment to an environment not named as production is not listed',
  );
  expect(changes.notes.join(' ')).toContain('neither replaces the other');
  expect(changes.cannotSee[0]).toMatch(/^Deployments: only those reported by GitHub deployments/);
  // Nobody is named.
  expect(JSON.stringify(changes)).not.toContain('someone');
  expect(fake.writes()).toEqual([]);
});

test('without a deployments section nothing changes: no deployment lines, and the old words about what cannot be seen', async () => {
  const { app } = setup({ deployments: false });
  const changes = ChangesResponseSchema.parse(await (await app.request('/api/changes?window=7d')).json());
  expect(changes.lines.some((line) => line.kind === 'deployment')).toBe(false);
  expect(changes.cannotSee[0]).toMatch(/^Deployments: Rangefinder is told of none/);
});

test('a source that cannot be read costs its own lines only, and is said', async () => {
  const { app } = setup({ fake: { failWith: 502 } });
  const changes = ChangesResponseSchema.parse(await (await app.request('/api/changes?window=7d')).json());
  expect(changes.lines.some((line) => line.kind === 'deployment')).toBe(false);
  expect(changes.notes).toContain('GitHub deployments could not be read, so deployments are not listed.');
  expect(changes.cannotSee[0]).toMatch(/^Deployments: Rangefinder is told of none/);
});

test('the deployment board shows what was read for the fix version beside it, and moves nothing', async () => {
  const { app, fake } = setup();
  const without = setup({ deployments: false });
  const plain = DeploymentBoardResponseSchema.parse(
    await (await without.app.request('/api/deployment-board?version=rel-2026-11')).json(),
  );
  expect(plain.read).toBeUndefined();
  const page = DeploymentBoardResponseSchema.parse(
    await (await app.request('/api/deployment-board?version=rel-2026-11')).json(),
  );
  expect(page.read?.source).toBe('GitHub deployments');
  expect(page.read?.deployments.map((one) => [one.repo, one.environment, one.state])).toEqual([
    ['example/service', 'production', 'failure'],
  ]);
  expect(page.read?.words).toContain("The columns above are the tracker's and are not changed by this.");
  // The cards and columns are exactly what they are without a source.
  expect(page.cards).toEqual(plain.cards);
  expect(fake.writes()).toEqual([]);
});

function boardWith(stage: 'proved' | 'deployed', ref: string, index = 0) {
  const seed = sampleDeployments(NOW);
  const worker = seed.repos[1];
  const first = worker?.deployments[index];
  if (!first) throw new Error('seed');
  first.ref = ref;
  const fake = fakeGitHubDeployments(seed);
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true },
    release: { flagLevel: 'gradual' },
    deployments: { kind: 'github', apiUrl: GITHUB_BASE, tokenEnv: 'DEPLOY_TOKEN', repos: ['example/worker'] },
  });
  const deps = compose(config, env, {
    clock: { now: () => NOW },
    outbound: { fetch: fake.fetch, wrapAgent: (agent: unknown) => agent } as never,
  });
  const errors: string[] = [];
  const releases = deps.releases;
  if (!releases) throw new Error('no releases');
  const ticket = {
    key: 'CLAIM-9',
    kind: 'task' as const,
    title: 'A task',
    stage,
    url: null,
    parentKey: null,
    dark: false,
    priority: null,
    urgent: false,
  };
  const app = createApp(
    {
      ...deps,
      releases: new Proxy(releases, {
        get: (target, name) =>
          name === 'listTickets'
            ? async () => ({ tickets: [ticket], cut: false })
            : (Reflect.get(target, name, target)?.bind?.(target) ?? Reflect.get(target, name, target)),
      }),
    },
    { logError: (line: string) => errors.push(line) },
  );
  return async () => {
    const res = await app.request('/api/deployment-board?version=rel-2026-11');
    expect([res.status, errors]).toEqual([200, []]);
    return DeploymentBoardResponseSchema.parse(await res.json());
  };
}

test('where deployments are read as succeeded but no card is at Deployed in the tracker, the difference is said and nothing is moved', async () => {
  const page = await boardWith('proved', 'v2026.11')();
  expect(page.cards.map((card) => card.column)).not.toContain('deployed');
  expect(page.read?.deployments.map((one) => one.state)).toEqual(['success']);
  expect(page.read?.words).toContain(
    'It reports a successful deployment to production of 2026.11, while no card here is at Deployed in the tracker: the tickets may be behind, for a person to move.',
  );
});

test('where every card is at Deployed and nothing succeeded was read, that is said too; and no match is said as no match', async () => {
  const opposite = await boardWith('deployed', 'v2026.11', 1)();
  expect(opposite.cards.every((card) => card.column === 'deployed')).toBe(true);
  expect(opposite.read?.deployments.map((one) => one.state)).toEqual(['queued']);
  expect(opposite.read?.words).toContain(
    'The tracker has every card at Deployed, and it reports no successful deployment to production of 2026.11: it may have gone another way, or not been reported there.',
  );
  const none = await boardWith('deployed', 'unrelated')();
  expect(none.read?.deployments).toEqual([]);
  expect(none.read?.words).toContain('No deployment was found for 2026.11.');
});

test('the DORA source is the read deployments, and the report says fix versions are not counted as deployments', async () => {
  const { deps } = setup();
  expect(deps.deployments?.source).toBe('GitHub deployments');
  const list = await deps.deployments?.listDeployments({
    since: new Date(NOW.getTime() - 7 * 24 * 3_600_000),
  });
  expect(list?.deployments.length).toBe(3);
  expect(list?.notes.join(' ')).toContain('read from GitHub deployments');
});

test('the Setup check has a Deployments section only where the config has one, says what the token can read and which environments exist', async () => {
  expect(checkSectionNames(setup({ deployments: false }).config)).not.toContain('deployments');
  const { config, outbound, fake } = setup({ repos: ['example/service', 'example/worker', 'example/gone'] });
  expect(checkSectionNames(config)).toContain('deployments');
  const parts = checkParts(config, 'x.yaml', env, outbound as never);
  const section = await checkSection(parts, 'deployments');
  // example/gone is not in the seed: GitHub says there is no such repository.
  expect(section.status).toBe('problem');
  expect(section.problems.map((one) => one.message)).toEqual([
    'example/gone: GitHub says there is no such repository for this token.',
  ]);
  const text = section.lines.join('\n');
  expect(text).toContain('example/service: the token can read its deployments.');
  expect(text).toContain('Environments: production, staging.');
  expect(text).toContain('it created no deployment and no status in GitHub');
  expect(JSON.stringify(section)).not.toContain(TOKEN);
  expect(fake.writes()).toEqual([]);
});

test('a missing token fails with the name of the variable and never a value; and the token is among the secrets kept out of output', async () => {
  const { config, outbound } = setup();
  const parts = checkParts(config, 'x.yaml', {}, outbound as never);
  const section = await checkSection(parts, 'deployments');
  expect(section.status).toBe('problem');
  expect(section.problems[0]?.message).toContain('DEPLOY_TOKEN');
  expect(secretsOf(config, env)).toContain(TOKEN);
});
