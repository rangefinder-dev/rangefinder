import { fileURLToPath } from 'node:url';
import { BoardSummaryConfigSchema } from '@rangefinder-dev/board-summary';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { DEFAULT_SLICE_NAME_FORM, type SliceList, UpstreamResponseSchema } from '@rangefinder-dev/core';
import type { Tracker } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { BoardResponseSchema } from './board.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

function setup(board: Record<string, unknown> = {}, retitle: Record<string, string> = {}) {
  const base = loadConfig(DEMO);
  const { suggestedLimits: _worked, ...file } = base.board;
  const config = RangefinderConfigSchema.parse({ ...base, board: { ...file, ...board } });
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

test('the form is a setting of the board in the file: the book’s by default, null for no advice, and one that is no template is refused', () => {
  expect(BoardSummaryConfigSchema.parse({}).sliceNameForm).toBe(DEFAULT_SLICE_NAME_FORM);
  expect(BoardSummaryConfigSchema.parse({ sliceNameForm: null }).sliceNameForm).toBeNull();
  expect(BoardSummaryConfigSchema.parse({ sliceNameForm: '{feature} / {outcome}' }).sliceNameForm).toBe(
    '{feature} / {outcome}',
  );
  expect(BoardSummaryConfigSchema.safeParse({ sliceNameForm: '{feature}{outcome}' }).success).toBe(false);
  expect(BoardSummaryConfigSchema.safeParse({ sliceNameForm: '' }).success).toBe(false);
});

test('a config that still sets board.sliceNamePattern is refused when it is read, in plain words that name the new setting and the template to use', () => {
  for (const pattern of ['^.+, slice [0-9]+: .+$', '^(\\w+ ?)+, slice [0-9]+: .+$', null]) {
    const read = BoardSummaryConfigSchema.safeParse({ sliceNamePattern: pattern });
    expect(read.success).toBe(false);
    const issue = read.error?.issues.find((one) => one.path.join('.') === 'sliceNamePattern');
    expect(issue?.message).toBe(
      'is no longer a setting: a pattern could take so long on one title that the server stopped answering. Set board.sliceNameForm to a template instead, such as "{feature}, slice {n}: {outcome}" (the default), or to null for no advice',
    );
  }
  // And the whole config says so with the setting's full name.
  const base = loadConfig(DEMO);
  const { suggestedLimits: _worked, ...board } = base.board;
  const whole = RangefinderConfigSchema.safeParse({ ...base, board: { ...board, sliceNamePattern: '.' } });
  expect(whole.success).toBe(false);
  expect(whole.error?.issues.map((one) => one.path.join('.'))).toContain('board.sliceNamePattern');
});

test('a pattern that hung the server cannot be configured, and the Upstream board answers at once for the title it hung on', async () => {
  const from = performance.now();
  const board = await setup({}, { 'CLAIM-2': 'Claim for one item with a photo of a receipt' }).upstream();
  expect(performance.now() - from).toBeLessThan(2000);
  expect(board.cards.find((card) => card.key === 'CLAIM-2')?.nameOff).toBe(true);
});

test('the Upstream board counts the slices not named in the form and marks each, for a filter; it is advice and one count, not a line on every card', async () => {
  const { upstream } = setup({}, { 'CLAIM-2': 'Make a claim, slice 2: claim with a photo' });
  const board = await upstream();
  // A slice not yet committed may be on its feature's card: it is counted all the same.
  const every = [...board.cards, ...board.features.flatMap((feature) => feature.slices)];
  const open = every.filter(
    (card) => card.kind === undefined && card.stage !== 'released' && card.stage !== 'closed',
  );
  expect(every.find((card) => card.key === 'CLAIM-2')?.nameOff).toBeUndefined();
  const off = every.filter((card) => card.nameOff === true);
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
  const all = await setup({ sliceNameForm: '{outcome}' }).upstream();
  expect(all.names).toBeUndefined();
  expect(all.cards.some((card) => card.nameOff)).toBe(false);
  const off = await setup({ sliceNameForm: null }).upstream();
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
  expect((await setup({ sliceNameForm: null }).walk()).names).toBeUndefined();
});
