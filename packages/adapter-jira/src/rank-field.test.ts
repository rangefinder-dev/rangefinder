import { compareRank } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import {
  bestRank,
  FIELDS_TIMEOUT_MS,
  fieldsTimeout,
  isLexoRank,
  listFields,
  pickRankField,
  RANK_RETRY_MS,
  RankFinder,
} from './rank-field.js';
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

  test('an answer that is no list is a failed look: it is asked again after a while, not held for good', async () => {
    let asked = 0;
    let body: unknown = { message: 'try later' };
    const clock = { now: 0 };
    const rank = finder(
      null,
      async () => {
        asked += 1;
        return body;
      },
      clock,
    );
    const odd = { field: null, why: 'Jira listed its fields in a shape this adapter does not understand' };
    expect(await rank.find()).toEqual(odd);
    body = DEFAULT_FIELD_LIST;
    clock.now += RANK_RETRY_MS - 1;
    expect(await rank.find()).toEqual(odd);
    expect(asked).toBe(1);
    clock.now += 1;
    expect(await rank.find()).toEqual({ field: RANK_FIELD });
    expect(asked).toBe(2);
  });

  test('several rank fields is an answer, and is held like none', async () => {
    let asked = 0;
    const clock = { now: 0 };
    const rank = finder(
      null,
      async () => {
        asked += 1;
        return [rankFieldEntry('customfield_1'), rankFieldEntry('customfield_2')];
      },
      clock,
    );
    await rank.find();
    clock.now += 10 * RANK_RETRY_MS;
    expect(await rank.find()).toMatchObject({ field: null, why: expect.stringMatching(/2 rank fields/) });
    expect(asked).toBe(1);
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

describe('listFields', () => {
  const site = (fetch: typeof globalThis.fetch, timeoutMs = 15_000) => ({
    fetch,
    baseUrl: 'https://example.atlassian.net',
    authorization: 'Basic abc',
    timeoutMs,
  });
  const causeOf = async (asked: Promise<unknown>): Promise<string> => {
    const error = await asked.then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(PortUnavailableError);
    return ((error as PortUnavailableError).cause as Error).message;
  };

  test('one GET of the fields list, by the house rules, and the answer as it came', async () => {
    const seen: Array<{ url: string; init: RequestInit | undefined }> = [];
    const fetch = (async (url: string, init?: RequestInit) => {
      seen.push({ url, init });
      return new Response(JSON.stringify([{ id: 'summary' }]), { status: 200 });
    }) as typeof globalThis.fetch;
    expect(await listFields(site(fetch))).toEqual([{ id: 'summary' }]);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.url).toBe('https://example.atlassian.net/rest/api/3/field');
    expect(seen[0]?.init).toMatchObject({
      method: 'GET',
      redirect: 'error',
      headers: { Authorization: 'Basic abc', Accept: 'application/json' },
    });
    expect(seen[0]?.init?.signal).toBeInstanceOf(AbortSignal);
  });

  test.each([400, 401, 403, 500])('a %s says its status and none of what Jira wrote', async (status) => {
    const fetch = (async () =>
      new Response(JSON.stringify({ errorMessages: ['a secret detail'] }), {
        status,
      })) as typeof globalThis.fetch;
    expect(await causeOf(listFields(site(fetch)))).toMatch(new RegExp(`^Jira answered ${status}(,|$)`));
  });

  test('it has a shorter timeout of its own, or the configured one when that is shorter still', () => {
    expect(FIELDS_TIMEOUT_MS).toBe(5000);
    expect(fieldsTimeout(15_000)).toBe(5000);
    expect(fieldsTimeout(5000)).toBe(5000);
    expect(fieldsTimeout(1200)).toBe(1200);
  });

  test('a site that does not answer is given up on at that timeout', async () => {
    const fetch = ((_url: string, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
      })) as typeof globalThis.fetch;
    const started = Date.now();
    expect(await causeOf(listFields(site(fetch, 30)))).toBe(
      'Jira could not be reached: the request timed out',
    );
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

test('only the LexoRank shape is a rank: a bucket of 0 to 2, a bar, base 36 in lower case, a colon, a sub-rank or none', () => {
  for (const rank of ['0|i0007b:', '1|hzzzzz:', '2|000000:', '0|i0007b:i', '0|i0007b:0v3', '0|a:']) {
    expect(isLexoRank(rank)).toBe(true);
  }
  for (const odd of [
    '3|i0007b:',
    '0|i0007b',
    '0|I0007B:',
    '0|:',
    '|i0007b:',
    '0|i0007b:Z',
    '0|i00 07b:',
    ' 0|i0007b:',
    '0|i0007b:\n',
    '00|i0007b:',
    'a',
    'High',
    '10019',
    '',
  ]) {
    expect(isLexoRank(odd)).toBe(false);
  }
});

describe('one answer, read with the field taken at its start', () => {
  const F = 'customfield_5';
  const take = async (configured: string | null = F, fields: unknown = []) => {
    const finder = new RankFinder(
      configured,
      async () => fields,
      () => 0,
    );
    return { finder, reading: await finder.take() };
  };
  const line = (why: string, tail = ' Slices are shown without an order of priority.') => ({
    code: 'rank_unavailable' as const,
    message: `The tracker's rank is not available: ${why}.${tail}`,
  });
  const REBALANCING = line('Jira is rebalancing its ranks, so the board is in key order for now', '');

  test('it reads the field it was given, and no other, whatever is found later', async () => {
    let fields: unknown = [];
    const clock = { now: 0 };
    const finder = new RankFinder(
      null,
      async () => {
        if (fields === null) throw new PortUnavailableError('tracker', new Error('Jira answered 500'));
        return fields;
      },
      () => clock.now,
    );
    fields = null;
    const before = await finder.take();
    fields = DEFAULT_FIELD_LIST;
    clock.now += RANK_RETRY_MS;
    const after = await finder.take();
    expect(before.field).toBeNull();
    expect(after.field).toBe(RANK_FIELD);
    // The answer that began without a field stays without one: never half ranked under a "not available" line.
    expect(before.of({ [RANK_FIELD]: '0|i0007b:' })).toBeNull();
    expect(after.of({ [RANK_FIELD]: '0|i0007b:' })).toBe('0|i0007b:');
    const said = before.settle({ slices: [{ rank: '0|i0007b:' }, { rank: null }], problems: [] });
    expect(said.slices).toEqual([{ rank: null }, { rank: null }]);
    expect(said.problems).toEqual([line('the list of fields could not be read (Jira answered 500)')]);
  });

  test('a value that is not of the LexoRank shape is no rank for that issue', async () => {
    const { reading } = await take();
    expect(reading.of({ [F]: '0|i0007b:' })).toBe('0|i0007b:');
    expect(reading.of({ [F]: '0|i0007b:i' })).toBe('0|i0007b:i');
    for (const odd of ['High', '7', 7, { value: '0|a:' }, '0|A:', 'x'.repeat(300), '0|a:\n0|b:', null]) {
      expect(reading.of({ [F]: odd })).toBeNull();
    }
    expect(reading.of({})).toBeNull();
    const list = { slices: [{ rank: '0|i0007b:' }, { rank: null }], problems: [] };
    expect(reading.settle(list)).toBe(list);
  });

  test('ranks in more than one bucket: Jira is rebalancing, so every rank is dropped and one line says so', async () => {
    const { reading, finder } = await take();
    const slices = [{ rank: reading.of({ [F]: '0|i0007b:' }) }, { rank: reading.of({ [F]: '1|hzzzzz:' }) }];
    expect(slices.map((slice) => slice.rank)).toEqual(['0|i0007b:', '1|hzzzzz:']);
    const said = reading.settle({ slices, problems: [{ code: 'too_many_slices' as const, message: 'x' }] });
    expect(said.slices).toEqual([{ rank: null }, { rank: null }]);
    expect(said.problems).toEqual([{ code: 'too_many_slices', message: 'x' }, REBALANCING]);
    expect(await finder.source()).toEqual({
      from: null,
      why: 'Jira is rebalancing its ranks, so the board is in key order for now',
      settable: false,
    });
  });

  test('a sub-rank, and sub-ranks of differing lengths, compare as text and are kept', async () => {
    const { reading } = await take();
    const ranks = ['0|i0007b:i', '0|i0007b:', '0|i0007c:', '0|i0007b:hzz', '0|i0007a:zzzz'].map((rank) =>
      reading.of({ [F]: rank }),
    );
    const list = { slices: ranks.map((rank) => ({ rank })), problems: [] };
    expect(reading.settle(list)).toBe(list);
    expect([...ranks].sort((a, b) => compareRank(a, b))).toEqual([
      '0|i0007a:zzzz',
      '0|i0007b:',
      '0|i0007b:hzz',
      '0|i0007b:i',
      '0|i0007c:',
    ]);
  });

  test('ranks whose rank part differs in length cannot be compared as text: every rank is dropped, with the reason', async () => {
    const { reading, finder } = await take();
    // As text "0|i1:" comes before "0|i:", and as a number it comes after: neither order can be stood behind.
    const slices = [{ rank: reading.of({ [F]: '0|i:' }) }, { rank: reading.of({ [F]: '0|i1:' }) }];
    const said = reading.settle({ slices, problems: [] });
    expect(said.slices).toEqual([{ rank: null }, { rank: null }]);
    expect(said.problems).toEqual([
      line(
        `the ranks in the field ${F} are not all of one length, so they cannot be compared as text and the board is in key order`,
        '',
      ),
    ]);
    expect(await finder.source()).toMatchObject({ from: null, settable: false });
  });

  test('values on the slices and none of them a rank: the field does not hold ranks, and the setting is named', async () => {
    const { reading, finder } = await take();
    const slices = [
      { rank: reading.of({ [F]: 'High' }) },
      { rank: reading.of({ [F]: 3 }) },
      { rank: reading.of({}) },
    ];
    const said = reading.settle({ slices, problems: [] });
    expect(said.problems).toEqual([
      line(
        `the field ${F} does not hold ranks (what it holds does not look like one): tracker.rankField must name the field Jira Software ranks its boards in`,
      ),
    ]);
    expect(await finder.source()).toMatchObject({
      from: null,
      why: expect.stringContaining('tracker.rankField'),
    });
  });

  test('a field that is empty on every slice is said as before, and an empty list says nothing', async () => {
    const { reading, finder } = await take();
    const said = reading.settle({
      slices: [{ rank: reading.of({}) }, { rank: reading.of({ [F]: null }) }],
      problems: [],
    });
    expect(said.problems).toEqual([line(`none of the 2 slices read holds a rank in the field ${F}`)]);
    expect((await finder.take()).settle({ slices: [{ rank: null }], problems: [] }).problems).toEqual([
      line(`the 1 slice read holds no rank in the field ${F}`),
    ]);
    const empty = { slices: [], problems: [] };
    expect((await finder.take()).settle(empty)).toBe(empty);
    // What a check is told is about the list read last.
    expect(await finder.source()).toEqual({ from: F });
  });

  test('no field: one line that says why, and that is what a check is told', async () => {
    const { reading, finder } = await take(null);
    const list = { slices: [{ rank: null }], problems: [{ code: 'too_many_slices' as const, message: 'x' }] };
    const why = 'Jira lists no rank field on this site (rank is kept by Jira Software boards)';
    expect(reading.settle(list).problems).toEqual([{ code: 'too_many_slices', message: 'x' }, line(why)]);
    expect(await finder.source()).toEqual({ from: null, why });
  });

  describe('several stories shown as one slice', () => {
    const member = (rank: unknown, released: boolean) => ({ fields: { [F]: rank }, released });

    test('one not yet released takes the best rank among its stories that are not released', async () => {
      const { reading } = await take();
      expect(
        reading.best([member('0|i00001:', true), member('0|i00005:', false), member('0|i00003:', false)]),
      ).toBe('0|i00003:');
      // A released story's rank is where it stood when it went out, and says nothing of what is left.
      expect(reading.best([member('0|i00001:', true), member(null, false)])).toBeNull();
    });

    test('one that is released whole takes the best rank among them all', async () => {
      const { reading } = await take();
      expect(reading.best([member('0|i00004:', true), member('0|i00002:', true)])).toBe('0|i00002:');
    });

    test('its stories in two buckets are rebalancing too, the released ones counted', async () => {
      const { reading } = await take();
      const rank = reading.best([member('1|i00001:', true), member('0|i00005:', false)]);
      expect(reading.settle({ slices: [{ rank }], problems: [] })).toEqual({
        slices: [{ rank: null }],
        problems: [REBALANCING],
      });
    });
  });

  describe('one slice opened by its key', () => {
    test('keeps its rank when it agrees with the list read last, or when none has been read', async () => {
      const { reading, finder } = await take();
      expect(reading.settleOne({ rank: reading.of({ [F]: '0|i0007b:' }) })).toEqual({ rank: '0|i0007b:' });
      const list = await finder.take();
      list.settle({ slices: [{ rank: list.of({ [F]: '0|i0007a:' }) }], problems: [] });
      const one = await finder.take();
      expect(one.settleOne({ rank: one.of({ [F]: '0|i0007b:' }) })).toEqual({ rank: '0|i0007b:' });
      expect(one.settleOne(null)).toBeNull();
    });

    test('has no rank while the list read last had none to give, or when it is in another bucket than that list', async () => {
      const { finder } = await take();
      const mixed = await finder.take();
      mixed.settle({
        slices: [{ rank: mixed.of({ [F]: '0|i0007a:' }) }, { rank: mixed.of({ [F]: '1|i0007a:' }) }],
        problems: [],
      });
      const one = await finder.take();
      expect(one.settleOne({ rank: one.of({ [F]: '0|i0007b:' }) })).toEqual({ rank: null });

      const whole = await finder.take();
      whole.settle({ slices: [{ rank: whole.of({ [F]: '0|i0007a:' }) }], problems: [] });
      const moved = await finder.take();
      expect(moved.settleOne({ rank: moved.of({ [F]: '1|i0007b:' }) })).toEqual({ rank: null });
      const same = await finder.take();
      expect(same.settleOne({ rank: same.of({ [F]: '0|i0007b:' }) })).toEqual({ rank: '0|i0007b:' });
    });

    test('opening one slice does not change what the list said', async () => {
      const { finder } = await take();
      const list = await finder.take();
      list.settle({ slices: [{ rank: list.of({ [F]: '0|i0007a:' }) }], problems: [] });
      const one = await finder.take();
      one.settleOne({ rank: one.of({ [F]: '1|i0007b:' }) });
      expect(await finder.source()).toEqual({ from: F });
    });
  });
});
