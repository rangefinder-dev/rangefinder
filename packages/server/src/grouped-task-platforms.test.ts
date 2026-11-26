import { fileURLToPath } from 'node:url';
import { compose, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { BoardColumnsResponseSchema, SliceDetailResponseSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

/*
 * Reading: the tasks under every story of a slice shown from several are the slice's tasks, each
 * with its platform, on the slice's page and on the Team board. Any other slice is as it was.
 */

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

function setup(groupedSlice: boolean) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, boardSummary: true },
    tracker: { kind: 'memory', groupedSlice },
  });
  return createApp(compose(config, {}), { logError: () => undefined });
}

test('the slice’s page lists the tasks under each of its stories, with the platform and the story of each', async () => {
  const read = SliceDetailResponseSchema.parse(
    await (await setup(true).request('/api/slices/CLAIM-31')).json(),
  );
  expect(read.tasks.map((task) => [task.key, task.platform, task.under])).toEqual([
    ['CLAIM-30', 'ios', undefined],
    ['CLAIM-31', 'android', undefined],
    ['CLAIM-32', 'web', undefined],
    ['CLAIM-33', 'ios', 'CLAIM-30'],
    ['CLAIM-34', 'android', 'CLAIM-31'],
  ]);
});

test('the Team board’s card of the slice lists the same tasks, each with its platform; no other card’s task has one', async () => {
  const board = BoardColumnsResponseSchema.parse(
    await (await setup(true).request('/api/board/columns')).json(),
  );
  const card = board.cards.find((one) => one.key === 'CLAIM-30');
  expect(card?.tasks.map((task) => [task.key, task.platform])).toEqual([
    ['CLAIM-30', 'ios'],
    ['CLAIM-31', 'android'],
    ['CLAIM-32', 'web'],
    ['CLAIM-33', 'ios'],
    ['CLAIM-34', 'android'],
  ]);
  // The roll-up counts them all: three stories and the two tasks under them.
  expect(card?.progress.total).toBe(5);
  const others = board.cards.filter((one) => one.key !== 'CLAIM-30').flatMap((one) => one.tasks);
  expect(others.length).toBeGreaterThan(0);
  expect(others.every((task) => !('platform' in task))).toBe(true);
});

test('without a slice of stories the board and the pages answer exactly as before: no task says a platform', async () => {
  const app = setup(false);
  const raw = (await (await app.request('/api/board/columns')).json()) as {
    cards: Array<{ tasks: object[] }>;
  };
  expect(
    raw.cards.flatMap((card) => card.tasks).every((task) => !('platform' in task) && !('under' in task)),
  ).toBe(true);
  const slice = (await (await app.request('/api/slices/CLAIM-1')).json()) as { tasks: object[] };
  expect(slice.tasks.length).toBeGreaterThan(0);
  expect(slice.tasks.every((task) => !('platform' in task) && !('under' in task))).toBe(true);
});
