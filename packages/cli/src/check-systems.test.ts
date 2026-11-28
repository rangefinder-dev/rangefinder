import { fileURLToPath } from 'node:url';
import {
  compose,
  loadConfig,
  type RangefinderConfig,
  RangefinderConfigSchema,
} from '@rangefinder-dev/compose';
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
const MAP = {
  owner: 'The technical lead',
  lastChanged: '2026-11-20',
  environments: [
    { name: 'test', talksTo: 'stand-in', dataIdentifier: 'Prefix references with RF-TEST-' },
    { name: 'staging', talksTo: 'real', slotOwner: 'The billing team', alwaysAvailable: false },
  ],
};
const withMap = (over: Record<string, unknown> = {}) => {
  const base = loadConfig(DEMO);
  return RangefinderConfigSchema.parse({ ...base, systems: { environmentMap: MAP }, ...over });
};

test('with no environment map the check has no systems section', async () => {
  const base = loadConfig(DEMO);
  const report = await checkSetup(parts(RangefinderConfigSchema.parse({ ...base, systems: undefined })));
  expect(report.sections.map((section) => section.name)).not.toContain('systems');
});

test('with a map, the check shows it: its owner, when the file says it changed, each environment, and where it and the evidence environments do not line up', async () => {
  const base = loadConfig(DEMO);
  const report = await checkSetup(
    parts(
      withMap({
        modules: { ...base.modules, release: true },
        release: { environments: ['test', 'pre-production'] },
      }),
    ),
  );
  const section = report.sections.find((one) => one.name === 'systems');
  // Advice, never a failure: the map is the team's to keep.
  expect(section?.status).toBe('ok');
  expect(report.ok).toBe(true);
  expect(section?.lines).toEqual([
    'The environment map is kept by: The technical lead.',
    'The config file says the map was last changed on 2026-11-20. The map is part of the config file: Rangefinder keeps no history of it.',
    'test: a stand-in. Talks to: not said. Test data is marked: Prefix references with RF-TEST-. Slot owned by: not said. Available: not said. No date is given for when this stand-in was last checked against the real system.',
    'staging: the real system. Talks to: not said. Test data is marked: not said. Slot owned by: The billing team. Available: Not always available: it has to be booked.',
    'Evidence is reported against "pre-production", which is not on the environment map: its evidence says "stand-in or real: not known". Add it to systems.environmentMap.environments.',
    'The environment map names "staging", which is not one evidence is reported against (release.environments): no evidence will ever say it.',
    'A stand-in environment names no date it was last checked against the real system: test.',
  ]);
});

test('with proof and release off, the map is shown and its names are not compared with anything', async () => {
  const base = loadConfig(DEMO);
  const report = await checkSetup(parts(withMap({ modules: { ...base.modules, release: false } })));
  const said = report.sections.find((one) => one.name === 'systems')?.lines.join('\n') ?? '';
  expect(said).toMatch(/Proof and release is off \(modules\.release\), so no evidence names an environment/);
  expect(said).not.toMatch(/not on the environment map/);
});
