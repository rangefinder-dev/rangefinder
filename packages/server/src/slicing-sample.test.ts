import { fileURLToPath } from 'node:url';
import { compose, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  FeatureSlicingResponseSchema,
  ROADMAP_NEEDED_BY_NOTE,
  RoadmapResponseSchema,
  SliceCardResponseSchema,
  SliceCardsResponseSchema,
} from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

const config = (name: string) => fileURLToPath(new URL(`../../../config/${name}`, import.meta.url));

function open(name: string) {
  const app = createApp(compose(RangefinderConfigSchema.parse(loadConfig(config(name))), {}), {
    logError: () => undefined,
  });
  const get = async (path: string) => (await app.request(path)).json();
  return { get };
}

test('the sample data, to try slicing on (config/demo.reporting.yaml): slice cards, a needed-by point earlier than the forecast, a rough count sized in weeks, and a fund note', async () => {
  const { get } = open('demo.reporting.yaml');
  const roadmap = RoadmapResponseSchema.parse(await get('/api/roadmap'));
  expect(roadmap.neededByNote).toBeNull();
  const late = roadmap.now.slices.find((slice) => slice.neededBySaid?.startsWith('late: '));
  expect(late?.neededBy?.name).toBe('Pilot start');
  expect(late?.neededBySaid).toMatch(/^late: needed by .+ for Pilot start; likely by .+$/);
  // One that is needed well after it is likely: nothing is said of it.
  const fine = roadmap.now.slices.find((slice) => slice.neededBy?.name === 'Public launch');
  expect(fine).toBeDefined();
  expect(fine?.neededBySaid).toBeUndefined();

  const rough = roadmap.later.features.find((feature) => feature.rough !== undefined);
  expect(rough).toMatchObject({ title: 'Pay monthly', slices: 0, rough: { low: 4, high: 6 } });
  // Every team together has no one rate: weeks are on a team's own roadmap, at that team's rate.
  expect(rough?.weeks).toBeUndefined();
  const claims = RoadmapResponseSchema.parse(await get('/api/roadmap?team=claims'));
  const sized = claims.later.features.find((feature) => feature.title === 'Pay monthly');
  expect(sized?.weeksTeam).toBe('claims');
  expect(sized?.weeks?.low).toBeGreaterThan(0);

  const card = SliceCardResponseSchema.parse(await get(`/api/slices/${late?.key}/card`));
  expect(card.card).toMatchObject({ tier: 'must-have', size: 'medium' });
  expect(card.card?.tierWhy).not.toBeUndefined();
  expect(card.neededBySaid).toBe(late?.neededBySaid);

  // A slice marked too big, with what was deferred and where it went.
  const cards = SliceCardsResponseSchema.parse(await get('/api/slice-cards?keys=END-1,END-2'));
  expect(cards.cards['END-1']).toMatchObject({ size: 'too-big', tier: 'nice-to-have' });
  expect(cards.cards['END-1']?.deferred?.[0]?.to).toBe('END-2');

  const funded = roadmap.later.features.find((feature) => feature.title === 'Cancel a policy');
  const page = FeatureSlicingResponseSchema.parse(await get(`/api/features/${funded?.key}/slicing`));
  expect(page.fund?.range).toBe('6 to 10 weeks of one team');
  expect(page.fund?.assumptions.length).toBeGreaterThan(0);
  expect(page.fund?.stopConditions.length).toBeGreaterThan(0);
  expect(page.slices.map((slice) => slice.key)).toContain('END-1');
});

test('with the plain sample (config/demo.yaml) none of it is there: the roadmap is as it was', async () => {
  const { get } = open('demo.yaml');
  const roadmap = RoadmapResponseSchema.parse(await get('/api/roadmap'));
  expect(roadmap.neededByNote).toBe(ROADMAP_NEEDED_BY_NOTE);
  expect(roadmap.later.features.every((feature) => feature.rough === undefined)).toBe(true);
});
