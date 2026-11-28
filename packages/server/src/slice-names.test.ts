import { fileURLToPath } from 'node:url';
import { BoardSummaryConfigSchema } from '@rangefinder-dev/board-summary';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { DEFAULT_SLICE_NAME_PATTERN, type SliceList, UpstreamResponseSchema } from '@rangefinder-dev/core';
import type { Tracker } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { BoardResponseSchema } from './board.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

function setup(board: Record<string, unknown> = {}, retitle: Record<string, string> = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({ ...base, board: { ...base.board, ...board } });
  let deps: Deps = compose(config, {});
  const inner = deps.tracker;
  const tracker = new Proxy(inner, {
    get(target, name) {
      if (name === 'listSlices') {
        return async (query: Parameters<Tracker['listSlices']>[0]): Promise<SliceList> => {
          const list = await target.listSlices(query);
          return {
            ...list,
            slices: list.slices.map((slice) =>
              retitle[slice.key] ? { ...slice, title: retitle[slice.key] as string } : slice,
            ),
          };
        };
      }
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  deps = { ...deps, tracker };
  const app = createApp(deps, { logError: () => undefined });
  const upstream = async (query = '') =>
    UpstreamResponseSchema.parse(await (await app.request(`/api/upstream${query}`)).json());
  const walk = async (query = '') =>
    BoardResponseSchema.parse(await (await app.request(`/api/board${query}`)).json());
  return { upstream, walk };
}

test('the pattern is a setting of the board in the file: the book’s form by default, null for no advice, and one that is no pattern is refused', () => {
  expect(BoardSummaryConfigSchema.parse({}).sliceNamePattern).toBe(DEFAULT_SLICE_NAME_PATTERN);
  expect(BoardSummaryConfigSchema.parse({ sliceNamePattern: null }).sliceNamePattern).toBeNull();
  expect(BoardSummaryConfigSchema.parse({ sliceNamePattern: '^[A-Z]+ / .+$' }).sliceNamePattern).toBe(
    '^[A-Z]+ / .+$',
  );
  expect(BoardSummaryConfigSchema.safeParse({ sliceNamePattern: '^(unclosed' }).success).toBe(false);
  expect(BoardSummaryConfigSchema.safeParse({ sliceNamePattern: '' }).success).toBe(false);
});

test('the Upstream board counts the slices not named in the form and marks each, for a filter; it is advice and one count, not a line on every card', async () => {
  const { upstream } = setup({}, { 'CLAIM-2': 'Make a claim, slice 2: claim with a photo' });
  const board = await upstream();
  const open = board.cards.filter(
    (card) => card.kind === undefined && card.stage !== 'released' && card.stage !== 'closed',
  );
  expect(board.cards.find((card) => card.key === 'CLAIM-2')?.nameOff).toBeUndefined();
  const off = board.cards.filter((card) => card.nameOff === true);
  expect(off.length).toBe(open.length - 1);
  // What has gone out is not held to the form, and neither is a spike or enabling work.
  expect(off.every((card) => card.kind === undefined && !['released', 'closed'].includes(card.stage))).toBe(
    true,
  );
  expect(board.names).toMatchObject({ form: 'Feature, slice N: outcome', count: off.length });
  expect(board.names?.slices.length).toBeLessThanOrEqual(10);
  expect(board.names?.more).toBe(Math.max(0, off.length - 10));
});

test('with every slice named in the form nothing is said; with the pattern null nothing is counted', async () => {
  const all = await setup({ sliceNamePattern: '.' }).upstream();
  expect(all.names).toBeUndefined();
  expect(all.cards.some((card) => card.nameOff)).toBe(false);
  const off = await setup({ sliceNamePattern: null }).upstream();
  expect(off.names).toBeUndefined();
  expect(off.cards.some((card) => card.nameOff)).toBe(false);
});

test('Walk the board says the same, for the team shown: how many, the first ten, and the rest counted', async () => {
  const { walk, upstream } = setup();
  const said = (await walk('?team=claims')).names;
  const board = await upstream('?team=claims');
  expect(said?.count).toBe(board.names?.count);
  expect(said?.form).toBe('Feature, slice N: outcome');
  expect(said?.slices.length).toBeLessThanOrEqual(10);
  expect((await setup({ sliceNamePattern: null }).walk()).names).toBeUndefined();
});
