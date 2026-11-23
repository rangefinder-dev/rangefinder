import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { bestRank, pickRankField, RANK_RETRY_MS, RankFinder, withRankProblem } from './rank-field.js';
import { DEFAULT_FIELD_LIST, RANK_FIELD, rankFieldEntry } from './test-support/fake-jira.js';

describe('pickRankField', () => {
  test('the one field of the LexoRank type is the rank field', () => {
    expect(pickRankField(DEFAULT_FIELD_LIST)).toEqual({ field: RANK_FIELD });
  });

  test('with none, it says so', () => {
    expect(pickRankField([{ id: 'summary', schema: { type: 'string' } }])).toEqual({
      field: null,
      why: 'Jira lists no rank field on this site (rank is kept by Jira Software boards)',
    });
    expect(pickRankField([])).toMatchObject({ field: null });
  });

  test('with several, it names them and picks none', () => {
    const found = pickRankField([rankFieldEntry('customfield_10019'), rankFieldEntry('customfield_10500')]);
    expect(found).toEqual({
      field: null,
      why: 'Jira lists 2 rank fields (customfield_10019, customfield_10500) and does not say which one the boards use',
    });
  });

  test('the same field listed twice is one field', () => {
    expect(pickRankField([rankFieldEntry(), rankFieldEntry()])).toEqual({ field: RANK_FIELD });
  });

  test('entries in odd shapes, and ids that are not a custom field id, are passed over', () => {
    const odd = [
      null,
      7,
      'customfield_1',
      [],
      { id: 7, schema: { custom: 'com.pyxis.greenhopper.jira:gh-lexo-rank' } },
      { id: 'rank"; DROP', schema: { custom: 'com.pyxis.greenhopper.jira:gh-lexo-rank' } },
      { id: 'customfield_1', schema: 'com.pyxis.greenhopper.jira:gh-lexo-rank' },
      { id: 'customfield_2', schema: { custom: 7 } },
      rankFieldEntry(),
    ];
    expect(pickRankField(odd)).toEqual({ field: RANK_FIELD });
  });

  test('an answer that is no list is not understood, and none of it is quoted', () => {
    for (const body of [null, 'secret words', { values: [rankFieldEntry()] }]) {
      const found = pickRankField(body);
      expect(found).toEqual({
        field: null,
        why: 'Jira listed its fields in a shape this adapter does not understand',
      });
    }
  });

  test('many rank fields are counted, and only a few named', () => {
    const many = Array.from({ length: 40 }, (_, i) => rankFieldEntry(`customfield_${20_000 + i}`));
    const found = pickRankField(many);
    expect(found.field).toBeNull();
    expect((found as { why: string }).why).toMatch(
      /^Jira lists 40 rank fields \(customfield_20000, .*and 35 more\)/,
    );
  });
});

describe('RankFinder', () => {
  const finder = (configured: string | null, list: () => Promise<unknown>, clock = { now: 0 }) =>
    new RankFinder(configured, list, () => clock.now);

  test('a field named in the config is used without asking', async () => {
    let asked = 0;
    const rank = finder('customfield_77', async () => {
      asked += 1;
      return [];
    });
    expect(rank.field).toBe('customfield_77');
    expect(await rank.find()).toEqual({ field: 'customfield_77' });
    expect(asked).toBe(0);
  });

  test('it asks once, however often and however close together it is asked', async () => {
    let asked = 0;
    const rank = finder(null, async () => {
      asked += 1;
      return DEFAULT_FIELD_LIST;
    });
    expect(rank.field).toBeNull();
    const all = await Promise.all([rank.find(), rank.find(), rank.find()]);
    expect(all).toEqual([{ field: RANK_FIELD }, { field: RANK_FIELD }, { field: RANK_FIELD }]);
    await rank.find();
    expect(asked).toBe(1);
    expect(rank.field).toBe(RANK_FIELD);
  });

  test('"there is none" is an answer too, and is held', async () => {
    let asked = 0;
    const clock = { now: 0 };
    const rank = finder(
      null,
      async () => {
        asked += 1;
        return [];
      },
      clock,
    );
    await rank.find();
    clock.now += 10 * RANK_RETRY_MS;
    expect(await rank.find()).toMatchObject({ field: null, why: expect.stringMatching(/no rank field/) });
    expect(asked).toBe(1);
  });

  test('a failed request never throws, gives the short cause, and is tried again only after a while', async () => {
    let asked = 0;
    let fail = true;
    const clock = { now: 1000 };
    const rank = finder(
      null,
      async () => {
        asked += 1;
        if (fail) throw new PortUnavailableError('tracker', new Error('Jira answered 403'));
        return DEFAULT_FIELD_LIST;
      },
      clock,
    );
    const failed = { field: null, why: 'the list of fields could not be read (Jira answered 403)' };
    expect(await rank.find()).toEqual(failed);
    expect(await rank.find()).toEqual(failed);
    expect(asked).toBe(1);
    fail = false;
    clock.now += RANK_RETRY_MS - 1;
    expect(await rank.find()).toEqual(failed);
    expect(asked).toBe(1);
    clock.now += 1;
    expect(await rank.find()).toEqual({ field: RANK_FIELD });
    expect(asked).toBe(2);
  });

  test('an error that is not an outage is not quoted', async () => {
    const rank = finder(null, async () => {
      throw new Error('something with a secret in it');
    });
    expect(await rank.find()).toEqual({ field: null, why: 'the list of fields could not be read' });
  });
});

test('bestRank is the smallest token, and none when there is none', () => {
  expect(bestRank(['0|c:', null, '0|a:', '0|b:'])).toBe('0|a:');
  expect(bestRank([null, null])).toBeNull();
  expect(bestRank([])).toBeNull();
});

describe('withRankProblem', () => {
  const slice = (rank: string | null) => ({ rank });
  test('with ranks read, the list is as it was', () => {
    const list = { slices: [slice('a'), slice(null)], problems: [] };
    expect(withRankProblem(list, { field: RANK_FIELD })).toBe(list);
  });

  test('no field: one line that says why', () => {
    const list = { slices: [slice(null)], problems: [{ code: 'too_many_slices' as const, message: 'x' }] };
    const said = withRankProblem(list, { field: null, why: 'Jira lists no rank field on this site' });
    expect(said.slices).toBe(list.slices);
    expect(said.problems).toEqual([
      { code: 'too_many_slices', message: 'x' },
      {
        code: 'rank_unavailable',
        message:
          "The tracker's rank is not available: Jira lists no rank field on this site. Slices are shown without an order of priority.",
      },
    ]);
  });

  test('a field that holds a rank on no slice is said too, and an empty list says nothing', () => {
    const said = withRankProblem(
      { slices: [slice(null), slice(null)], problems: [] },
      { field: 'customfield_5' },
    );
    expect(said.problems).toEqual([
      {
        code: 'rank_unavailable',
        message:
          "The tracker's rank is not available: none of the 2 slices read holds a rank in the field customfield_5. Slices are shown without an order of priority.",
      },
    ]);
    const empty = { slices: [], problems: [] };
    expect(withRankProblem(empty, { field: 'customfield_5' })).toBe(empty);
  });
});
