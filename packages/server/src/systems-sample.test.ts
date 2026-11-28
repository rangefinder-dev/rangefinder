import { fileURLToPath } from 'node:url';
import { compose, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  FeatureShapeResponseSchema,
  SliceProofResponseSchema,
  SystemsResponseSchema,
} from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

// The sample: an environment map with a stand-in and a real environment, evidence against each,
// one example proved only against a stand-in, a decision record with its one line, a link never checked.

const RELEASE = fileURLToPath(new URL('../../../config/demo.release.yaml', import.meta.url));
const SPECIFY = fileURLToPath(new URL('../../../config/demo.specify.yaml', import.meta.url));

test('the release demo has an environment map with a stand-in and real environments, evidence against each, and an example proved only against the stand-in', async () => {
  const app = createApp(compose(loadConfig(RELEASE), {}), { logError: () => undefined });
  const systems = SystemsResponseSchema.parse(await (await app.request('/api/systems')).json());
  expect(systems.environmentMap?.environments.map((one) => [one.name, one.talksTo])).toEqual([
    ['test', 'A stand-in'],
    ['pre-production', 'The real system'],
    ['production', 'The real system'],
  ]);
  // The names line up with the environments evidence is reported against; the stand-in names no check.
  expect(systems.environmentMap?.findings).toEqual([
    'A stand-in environment names no date it was last checked against the real system: test.',
  ]);
  const proof = async (key: string) =>
    SliceProofResponseSchema.parse(await (await app.request(`/api/slices/${key}/proof`)).json());
  const claim = await proof('CLAIM-1');
  expect(claim.stoodAgainst).toEqual({ test: 'stand-in', 'pre-production': 'real', production: 'real' });
  expect(claim.standInOnly).toEqual([]);
  expect(claim.grid[0]?.cells.map((cell) => cell.state)).toEqual(['passed', 'passed', 'passed']);
  // The discount's example passes in test alone, as it is worded now.
  const discount = await proof('QUOTE-4');
  expect(discount.standInOnly).toEqual([discount.grid[0]?.exampleId]);
});

test('the Specify demo has a decision record with the day it was decided and its one line, and links nobody has checked', async () => {
  const base = loadConfig(SPECIFY);
  const app = createApp(compose(RangefinderConfigSchema.parse(base), {}), { logError: () => undefined });
  const feature = FeatureShapeResponseSchema.parse(
    await (await app.request('/api/features/CLAIM/shape')).json(),
  );
  expect(feature.decisionRecords).toEqual([
    {
      url: 'https://wiki.example.com/claims/adr-7',
      label: 'ADR 7: every claim in the pilot is assessed by a person',
      decidedOn: expect.stringMatching(/^\d{4}-\d\d-\d\d$/),
      decision: 'Every claim in the pilot is assessed by a person before it is paid.',
    },
  ]);
  expect(feature.checks).toEqual({});
  const walk = (await (await app.request('/api/board')).json()) as {
    links?: { fresh: Array<{ key: string; checkedOn: string | null }> };
  };
  // Linked four days ago and never checked: listed as new links not yet checked.
  expect(walk.links?.fresh.some((line) => line.key === 'CLAIM' && line.checkedOn === null)).toBe(true);
});
