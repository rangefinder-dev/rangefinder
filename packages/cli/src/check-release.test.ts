import { fileURLToPath } from 'node:url';
import {
  compose,
  loadConfig,
  type RangefinderConfig,
  RangefinderConfigSchema,
} from '@rangefinder-dev/compose';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { type CheckParts, checkSetup } from './check.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

function parts(config: RangefinderConfig): CheckParts {
  const deps = compose(config, {});
  return {
    config,
    configPath: 'config.yaml',
    tracker: () => deps,
    sourceControl: () => deps.sourceControl,
    agent: () => deps.agent,
    notifier: () => deps.notifier,
  };
}
const withRelease = (release: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => {
  const base = loadConfig(DEMO);
  return RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true },
    release,
    ...over,
  });
};

test('with the module off, the check has no release section and is otherwise as it was', async () => {
  const report = await checkSetup(parts(loadConfig(DEMO)));
  expect(report.sections.map((section) => section.name)).toEqual([
    'config',
    'tracker',
    'source-control',
    'agent',
    'notifier',
    'identity',
    'settings',
    'adoption',
  ]);
});

test('with the module on, the check says how proof and release are set up, and that the releases can be read', async () => {
  const report = await checkSetup(parts(withRelease({ flagLevel: 'gradual', darkLabel: 'shipped-dark' })));
  const section = report.sections.find((one) => one.name === 'release');
  expect(section?.status).toBe('ok');
  const said = section?.lines.join('\n') ?? '';
  expect(said).toMatch(/Flags are gradual: off, on for testers, on for a group, on for everyone/);
  expect(said).toMatch(/evidence counts as complete in production/);
  expect(said).toMatch(/Environments: test, pre-production, production/);
  expect(said).toMatch(/"shipped-dark"/);
  expect(said).toMatch(/recorded by a person/);
  expect(said).toMatch(/Releases can be read: 2 not yet released, 1 released lately/);
  expect(said).toMatch(/one local person/);
  expect(said).toMatch(/Evidence, flag steps and decisions can be kept/);
});

test('nobody able to decide, or nowhere to keep anything, is pointed out and is not a failure', async () => {
  const proxied = { ...withRelease(), identity: { kind: 'trusted-proxy' } } as unknown as RangefinderConfig;
  const report = await checkSetup(parts(proxied));
  const said = report.sections.find((one) => one.name === 'release')?.lines.join('\n') ?? '';
  expect(said).toMatch(/Nobody can record a release decision: release\.owners is empty/);

  const readOnly = parts(withRelease());
  const deps = readOnly.tracker();
  readOnly.tracker = () => ({ ...deps, trackerWriter: null });
  const off = await checkSetup(readOnly);
  expect(off.sections.find((one) => one.name === 'release')?.lines.join('\n')).toMatch(
    /Writing to the tracker is switched off: proof can be read/,
  );
  expect(off.ok).toBe(true);
});

test('releases that cannot be read are a problem, with what to do about it', async () => {
  const failing = parts(withRelease());
  const deps = failing.tracker() as ReturnType<typeof compose>;
  failing.tracker = () => ({
    ...deps,
    releases: {
      darkLabel: 'dark',
      listVersions: async () => {
        throw new PortUnavailableError('tracker', new Error('Jira answered 403'));
      },
      listTickets: async () => null,
      darkAmong: async () => [],
    },
  });
  const report = await checkSetup(failing);
  const section = report.sections.find((one) => one.name === 'release');
  expect(section?.status).toBe('problem');
  expect(section?.problems[0]?.message).toMatch(/releases could not be read: Jira answered 403/);
  expect(section?.problems[0]?.fix).toMatch(/docs\/jira-setup\.md/);
});
