import { fileURLToPath } from 'node:url';
import { SAMPLE_TODAY } from '@rangefinder-dev/adapter-memory';
import { compose, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { DeploymentBoardResponseSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

// The deployment board: what goes out in ONE deployment, as tasks and defects.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

function setup(release: Record<string, unknown> = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true },
    release: { flagLevel: 'gradual', ...release },
  });
  const deps = compose(config, {}, { clock: { now: () => new Date(SAMPLE_TODAY) } });
  const app = createApp(deps, { logError: () => undefined });
  const board = async (query = '') =>
    DeploymentBoardResponseSchema.parse(await (await app.request(`/api/deployment-board${query}`)).json());
  return { app, board, deps };
}

test('the board is one deployment (a fix version), as tasks and defects, never slices; and says what it is grouped by', async () => {
  const { board } = setup();
  const page = await board('?version=rel-2026-11');
  expect(page.version?.name).toBe('2026.11');
  expect(page.cards.every((card) => card.kind === 'task' || card.kind === 'defect')).toBe(true);
  expect(page.cards.some((card) => card.key === 'CLAIM-1')).toBe(false);
  expect(page.groupedBy).toBe('fix-version');
  expect(page.groupedWords).toMatch(/^Grouped by fix version/);
  expect(page.groupedWords).toMatch(/tracker\.deployment/);
});

test('every card has a column or is counted, a row, and the marker named by the setting', async () => {
  const { board } = setup({ deploymentMarker: 'unreleased' });
  const page = await board('?version=rel-2026-11');
  expect(page.markerLabel).toBe('unreleased');
  const darkOnes = page.cards.filter((card) => card.marker === 'dark');
  expect(darkOnes.length).toBeGreaterThan(0);
  for (const card of page.cards) expect(card.row).toBeDefined();
  expect(page.cards.length + page.notOnBoard).toBeGreaterThan(0);
});

test('can go is advice made from the top two rows and the columns, and nothing is stopped', async () => {
  const { board } = setup();
  const page = await board('?version=rel-2026-11');
  expect(typeof page.canGo).toBe('boolean');
  expect(page.canGoWords).toMatch(/advice|nothing is stopped/);
});

test('the version defaults to the first one not yet released, and an unknown version is not found', async () => {
  const { board, app } = setup();
  expect((await board()).version?.released).toBe(false);
  expect((await app.request('/api/deployment-board?version=nope-1')).status).toBe(404);
});

test('the board is the release module’s: with it off there is none', async () => {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({ ...base, modules: { ...base.modules, release: false } });
  const app = createApp(compose(config, {}), { logError: () => undefined });
  expect((await app.request('/api/deployment-board')).status).toBe(404);
});
