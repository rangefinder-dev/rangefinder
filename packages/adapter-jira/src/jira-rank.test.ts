import { sampleData } from '@rangefinder-dev/adapter-memory';
import { compareRank } from '@rangefinder-dev/core';
import { describe, expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraTracker } from './jira-tracker.js';
import {
  type FakeJiraOptions,
  fakeJira,
  type JiraIssue,
  RANK_FIELD,
  rankFieldEntry,
  STAGE_TO_STATUS,
  singleProjectSeed,
  TEAM_FIELD,
} from './test-support/fake-jira.js';

const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
);
const config = (overrides: Record<string, unknown> = {}) =>
  JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap,
    owningTeamField: TEAM_FIELD,
    ...overrides,
  });
const credentials = { email: 'bot@example.com', token: 'tok-secret' };
const seed = () => singleProjectSeed(sampleData());
/** The sample's today, so that its released slices are recent. */
const NOW = Date.parse('2026-11-23T00:00:00.000Z');

function make(options: FakeJiraOptions = {}, overrides: Record<string, unknown> = {}, given = seed()) {
  const clock = { now: NOW };
  const jira = fakeJira(given, { now: () => clock.now, ...options });
  /** What a test puts here is run on each request before Jira answers it. */
  const hooks: { before: ((path: string) => Promise<void>) | null } = { before: null };
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    await hooks.before?.(new URL(String(input)).pathname);
    return jira.fetch(input, init);
  }) as typeof globalThis.fetch;
  const tracker = new JiraTracker(config(overrides), credentials, { fetch, now: () => clock.now });
  const fieldLists = () => jira.calls.filter((call) => call.path === '/rest/api/3/field');
  const searches = () => jira.calls.filter((call) => call.path === '/rest/api/3/search/jql');
  return { jira, tracker, fieldLists, searches, clock, hooks };
}
const ranksOf = (list: { slices: Array<{ key: string; rank: string | null }> }) =>
  Object.fromEntries(list.slices.map((slice) => [slice.key, slice.rank]));
const seededRanks = (keep: (stage: string) => boolean) =>
  Object.fromEntries(
    seed()
      .slices.filter((slice) => keep(slice.stage))
      .map((slice) => [slice.key, slice.rank]),
  );
const rankProblems = (list: { problems: Array<{ code: string; message: string }> }) =>
  list.problems.filter((problem) => problem.code === 'rank_unavailable');
const story = (key: string, summary: string, status: string, extra: Record<string, unknown> = {}) => ({
  key,
  fields: {
    summary,
    issuetype: { name: 'Story' },
    status: { name: status },
    updated: '2026-11-20T10:00:00.000+1100',
    labels: [],
    description: null,
    ...extra,
  },
});

describe('the setting', () => {
  test('tracker.rankField is optional, and must look like a custom field id', () => {
    expect(config().rankField).toBeNull();
    expect(config({ rankField: 'customfield_10019' }).rankField).toBe('customfield_10019');
    for (const bad of [
      'rank',
      'customfield_',
      'customfield_10019 ',
      'Customfield_1',
      'customfield_1,summary',
      '',
    ]) {
      expect(() => config({ rankField: bad })).toThrow(/customfield_10019/);
    }
  });
});

describe('finding the rank field', () => {
  test('it is looked for once, in the fields list, before the first list of slices', async () => {
    const { jira, tracker, fieldLists } = make();
    const list = await tracker.listSlices({});
    expect(jira.calls[0]).toMatchObject({ method: 'GET', path: '/rest/api/3/field' });
    // The house rules for a request: the credentials, and JSON asked for.
    expect(jira.calls[0]?.headers.authorization).toMatch(/^Basic /);
    expect(jira.calls[0]?.headers.accept).toBe('application/json');
    expect(ranksOf(list)).toEqual(seededRanks((stage) => stage !== 'released' && stage !== 'closed'));
    expect(list.slices.every((slice) => slice.rank !== null)).toBe(true);
    expect(rankProblems(list)).toEqual([]);

    await tracker.listSlices({});
    await tracker.listSlices({ released: { withinDays: 30 } });
    await tracker.getSlice(list.slices[0]?.key ?? '');
    await tracker.listTeams();
    expect(fieldLists()).toHaveLength(1);
  });

  test('it costs exactly one request more than naming the field, and none when it is named', async () => {
    const found = make();
    const named = make({}, { rankField: RANK_FIELD });
    for (const { tracker } of [found, named]) {
      await tracker.listSlices({ released: { withinDays: 30 } });
      await tracker.listSlices({ owningTeam: 'claims' });
    }
    expect(named.fieldLists()).toHaveLength(0);
    expect(found.fieldLists()).toHaveLength(1);
    expect(found.jira.calls).toHaveLength(named.jira.calls.length + 1);
    // And every other request is the same, in the same order.
    expect(found.jira.calls.slice(1).map((call) => call.body)).toEqual(
      named.jira.calls.map((call) => call.body),
    );
  });

  test('one slice asked for by key finds the field too, and carries its rank', async () => {
    const { tracker, fieldLists, jira } = make();
    const wanted = seed().slices.find((slice) => slice.stage === 'in-build');
    const slice = await tracker.getSlice(wanted?.key ?? '');
    expect(slice?.rank).toBe(wanted?.rank);
    expect(fieldLists()).toHaveLength(1);
    expect(jira.calls.at(-1)?.path).toContain(RANK_FIELD);
  });

  test('lists asked for together share the one look', async () => {
    const { tracker, fieldLists } = make();
    await Promise.all([tracker.listSlices({}), tracker.listSlices({}), tracker.listTeams()]);
    expect(fieldLists()).toHaveLength(1);
  });
});

describe('reading rank', () => {
  test('the field is asked for in the search for work in flight and in the one for released work', async () => {
    const { tracker, searches } = make({}, { rankField: 'customfield_555' });
    await tracker.listSlices({ released: { withinDays: 30 } });
    const jqls = searches().map((call) => String(call.body.jql));
    expect(jqls.some((jql) => jql.includes('status NOT IN'))).toBe(true);
    expect(jqls.some((jql) => jql.includes('updated >='))).toBe(true);
    for (const call of searches()) expect(call.body.fields).toContain('customfield_555');
  });

  test('released slices carry their rank too', async () => {
    const { tracker } = make();
    const list = await tracker.listSlices({ released: { withinDays: 30 } });
    expect(list.slices.some((slice) => slice.stage === 'released')).toBe(true);
    expect(ranksOf(list)).toEqual(seededRanks(() => true));
  });

  test('reading rank changes neither the queries nor their order nor the slices listed', async () => {
    const withRank = make({ pageSize: 3 }, { rankField: RANK_FIELD, maxSlices: 4 });
    const without = make({ pageSize: 3, fieldList: [] }, { maxSlices: 4 });
    const query = { released: { withinDays: 30 } };
    const ranked = await withRank.tracker.listSlices(query);
    const unranked = await without.tracker.listSlices(query);
    expect(withRank.searches().map((call) => call.body.jql)).toEqual(
      without.searches().map((call) => call.body.jql),
    );
    expect(ranked.slices.map((slice) => ({ ...slice, rank: null }))).toEqual(unranked.slices);
    expect(ranked.problems).toEqual(unranked.problems.filter((p) => p.code !== 'rank_unavailable'));
    // The list is still in key order, whatever the ranks say.
    const keys = ranked.slices.map((slice) => slice.key);
    expect(keys).toEqual([...keys].sort((a, b) => a.localeCompare(b, 'en', { numeric: true })));
  });

  test('a value that is not a rank is no rank, for that slice alone', async () => {
    const odd: JiraIssue[] = [
      story('CLAIM-900', 'A number', 'In Dev', { [RANK_FIELD]: 7 }),
      story('CLAIM-901', 'An object', 'In Dev', { [RANK_FIELD]: { value: '0|a:' } }),
      story('CLAIM-902', 'Far too long', 'In Dev', { [RANK_FIELD]: 'x'.repeat(300) }),
      story('CLAIM-903', 'Two lines', 'In Dev', { [RANK_FIELD]: '0|a:\n0|b:' }),
      story('CLAIM-904', 'Nothing', 'In Dev', { [RANK_FIELD]: null }),
      story('CLAIM-905', 'Not there', 'In Dev'),
      story('CLAIM-907', 'Words', 'In Dev', { [RANK_FIELD]: 'High' }),
      story('CLAIM-908', 'A bucket Jira has none of', 'In Dev', { [RANK_FIELD]: '3|i0007b:' }),
      story('CLAIM-909', 'Upper case', 'In Dev', { [RANK_FIELD]: '0|I0007B:' }),
      story('CLAIM-906', 'A rank', 'In Dev', { [RANK_FIELD]: '0|zzzzzz:' }),
    ];
    const { tracker } = make({ extraIssues: odd });
    const list = await tracker.listSlices({});
    const ranks = ranksOf(list);
    for (const key of [
      'CLAIM-900',
      'CLAIM-901',
      'CLAIM-902',
      'CLAIM-903',
      'CLAIM-904',
      'CLAIM-905',
      'CLAIM-907',
      'CLAIM-908',
      'CLAIM-909',
    ]) {
      expect(ranks[key]).toBeNull();
    }
    expect(ranks['CLAIM-906']).toBe('0|zzzzzz:');
    expect(rankProblems(list)).toEqual([]);
  });
});

describe('when rank cannot be had', () => {
  const unranked = async (options: FakeJiraOptions, overrides: Record<string, unknown> = {}) => {
    const made = make(options, overrides);
    const list = await made.tracker.listSlices({ released: { withinDays: 30 } });
    return { ...made, list };
  };

  test('no rank field on the site: every rank is null, one line says why, and nothing else changes', async () => {
    const { list, searches } = await unranked({ fieldList: [{ id: 'summary', schema: { type: 'string' } }] });
    const usual = await make({}, { rankField: RANK_FIELD }).tracker.listSlices({
      released: { withinDays: 30 },
    });
    expect(list.slices).toEqual(usual.slices.map((slice) => ({ ...slice, rank: null })));
    expect(list.problems).toEqual([
      ...usual.problems,
      {
        code: 'rank_unavailable',
        message:
          "The tracker's rank is not available: Jira lists no rank field on this site (rank is kept by Jira Software boards). Slices are shown without an order of priority.",
      },
    ]);
    for (const call of searches()) expect(call.body.fields).not.toContain(RANK_FIELD);
  });

  test('several rank fields: none is picked', async () => {
    const { list, searches } = await unranked({
      fieldList: [rankFieldEntry('customfield_10019'), rankFieldEntry('customfield_10500', 'Rank (old)')],
    });
    expect(list.slices.every((slice) => slice.rank === null)).toBe(true);
    expect(rankProblems(list)).toHaveLength(1);
    expect(rankProblems(list)[0]?.message).toContain(
      'Jira lists 2 rank fields (customfield_10019, customfield_10500)',
    );
    for (const call of searches()) {
      expect(call.body.fields).not.toContain('customfield_10019');
      expect(call.body.fields).not.toContain('customfield_10500');
    }
  });

  test.each([
    // A 400 is the one answer whose own words the adapter repeats elsewhere. Never here.
    [400, 'the list of fields could not be read (Jira answered 400)'],
    [403, 'the list of fields could not be read (Jira answered 403)'],
    [
      500,
      'the list of fields could not be read (Jira answered 500, a fault at the service, not a setting here)',
    ],
    [
      'network' as const,
      'the list of fields could not be read (Jira could not be reached: the request failed)',
    ],
  ])('the fields list failing (%s) never fails the list of slices', async (failure, why) => {
    const made = make();
    made.jira.failNext(failure);
    const list = await made.tracker.listSlices({});
    expect(list.slices.length).toBeGreaterThan(0);
    expect(list.slices.every((slice) => slice.rank === null)).toBe(true);
    expect(rankProblems(list)).toEqual([
      {
        code: 'rank_unavailable',
        message: `The tracker's rank is not available: ${why}. Slices are shown without an order of priority.`,
      },
    ]);
    // Nothing of what Jira said in its failure is repeated.
    expect(JSON.stringify(list.problems)).not.toContain('secret');
    // Asked again straight away, the site is not asked for its fields again.
    await made.tracker.listSlices({});
    expect(made.fieldLists()).toHaveLength(1);
  });

  test('an answer that is no list of fields is the same, and is asked for again after a minute', async () => {
    const { list, tracker, fieldLists, clock } = await unranked({ fieldList: { message: 'a secret thing' } });
    expect(list.slices.length).toBeGreaterThan(0);
    expect(rankProblems(list)[0]?.message).toContain('in a shape this adapter does not understand');
    expect(JSON.stringify(list.problems)).not.toContain('secret');
    await tracker.listSlices({});
    expect(fieldLists()).toHaveLength(1);
    clock.now += 60_000;
    await tracker.listSlices({});
    expect(fieldLists()).toHaveLength(2);
  });

  test('"no rank field" is held for good: the site is not asked again however long it runs', async () => {
    const { tracker, fieldLists, clock } = await unranked({ fieldList: [] });
    clock.now += 3_600_000;
    await tracker.listSlices({});
    expect(fieldLists()).toHaveLength(1);
  });

  test('a field found while a list is being read does not rank half of it', async () => {
    const made = make();
    made.jira.failNext(500);
    let searches = 0;
    made.hooks.before = async (path) => {
      if (path !== '/rest/api/3/search/jql') return;
      searches += 1;
      if (searches !== 1) return;
      // While the work in flight is being read, the minute passes and someone else finds the field.
      made.clock.now += 60_000;
      expect(await made.tracker.rankSource()).toEqual({ from: RANK_FIELD });
    };
    const list = await made.tracker.listSlices({ released: { withinDays: 30 } });
    expect(list.slices.some((slice) => slice.stage === 'released')).toBe(true);
    expect(list.slices.every((slice) => slice.rank === null)).toBe(true);
    expect(rankProblems(list)).toHaveLength(1);
    for (const call of made.searches()) expect(call.body.fields).not.toContain(RANK_FIELD);
    // The next list is read with the field, whole.
    const next = await made.tracker.listSlices({ released: { withinDays: 30 } });
    expect(next.slices.every((slice) => slice.rank !== null)).toBe(true);
    expect(rankProblems(next)).toEqual([]);
  });

  test('a field that holds something other than ranks is said, and the setting is named', async () => {
    const words: JiraIssue[] = [
      story('CLAIM-900', 'One', 'In Dev', { customfield_404: 'High' }),
      story('CLAIM-901', 'Two', 'In Dev', { customfield_404: { value: 'Low' } }),
    ];
    const { list, tracker } = await unranked({ extraIssues: words }, { rankField: 'customfield_404' });
    expect(list.slices.every((slice) => slice.rank === null)).toBe(true);
    expect(rankProblems(list)).toEqual([
      {
        code: 'rank_unavailable',
        message:
          "The tracker's rank is not available: the field customfield_404 does not hold ranks (what it holds does not look like one): tracker.rankField must name the field Jira Software ranks its boards in. Slices are shown without an order of priority.",
      },
    ]);
    expect(JSON.stringify(list.problems)).not.toContain('High');
    expect(await tracker.rankSource()).toMatchObject({
      from: null,
      why: expect.stringContaining('tracker.rankField'),
    });
  });

  test('a configured field that holds no rank on any slice is said, once', async () => {
    const { list, fieldLists } = await unranked({}, { rankField: 'customfield_404' });
    expect(fieldLists()).toHaveLength(0);
    expect(list.slices.every((slice) => slice.rank === null)).toBe(true);
    expect(rankProblems(list)).toEqual([
      {
        code: 'rank_unavailable',
        message: `The tracker's rank is not available: none of the ${list.slices.length} slices read holds a rank in the field customfield_404. Slices are shown without an order of priority.`,
      },
    ]);
  });

  test('one slice by key still opens, without a rank', async () => {
    const { tracker } = make({ fieldList: [] });
    const wanted = seed().slices[0];
    expect(await tracker.getSlice(wanted?.key ?? '')).toMatchObject({ key: wanted?.key, rank: null });
  });
});

describe('when Jira is rebalancing its ranks', () => {
  const REBALANCING = {
    code: 'rank_unavailable',
    message:
      "The tracker's rank is not available: Jira is rebalancing its ranks, so the board is in key order for now.",
  };
  const moved = (key: string, status: string) =>
    story(key, 'Already in the next bucket', status, { [RANK_FIELD]: '1|i0000b:' });

  test.each([
    ['in flight', 'In Dev'],
    ['released', 'Released'],
  ])(
    'ranks in two buckets (the other one %s): every slice loses its rank, and one line says why',
    async (_, status) => {
      const { tracker } = make({ extraIssues: [moved('CLAIM-900', status)] });
      const list = await tracker.listSlices({ released: { withinDays: 30 } });
      expect(list.slices.map((slice) => slice.key)).toContain('CLAIM-900');
      expect(list.slices.every((slice) => slice.rank === null)).toBe(true);
      expect(rankProblems(list)).toEqual([REBALANCING]);
      // A slice opened by its key says the same as the list it was opened from, whichever bucket it is in.
      expect((await tracker.getSlice('CLAIM-900'))?.rank).toBeNull();
      expect((await tracker.getSlice(seed().slices[0]?.key ?? ''))?.rank).toBeNull();
      expect(await tracker.rankSource()).toEqual({
        from: null,
        why: 'Jira is rebalancing its ranks, so the board is in key order for now',
        settable: false,
      });
    },
  );

  test('once every rank is in one bucket again, the order is back', async () => {
    const { tracker, jira } = make({ extraIssues: [moved('CLAIM-900', 'In Dev')] });
    expect(rankProblems(await tracker.listSlices({}))).toEqual([REBALANCING]);
    const issue = jira.issue('CLAIM-900');
    if (issue) issue.fields[RANK_FIELD] = '0|i0000b:';
    const list = await tracker.listSlices({});
    expect(rankProblems(list)).toEqual([]);
    expect(list.slices.every((slice) => slice.rank !== null)).toBe(true);
    expect((await tracker.getSlice('CLAIM-900'))?.rank).toBe('0|i0000b:');
    expect(await tracker.rankSource()).toEqual({ from: RANK_FIELD });
  });

  test('a list that does not hold the other bucket is still ranked', async () => {
    const { tracker } = make({ extraIssues: [moved('CLAIM-900', 'Released')] });
    const list = await tracker.listSlices({});
    expect(rankProblems(list)).toEqual([]);
    expect(list.slices.every((slice) => slice.rank !== null)).toBe(true);
  });

  test('ranks with a sub-rank are ranks, and sort after the rank they extend', async () => {
    const first = seed().slices.find((slice) => slice.stage === 'in-build');
    const extra = story('CLAIM-900', 'Dropped between two others', 'In Dev', {
      [RANK_FIELD]: `${first?.rank}i`,
    });
    const { tracker } = make({ extraIssues: [extra] });
    const list = await tracker.listSlices({});
    expect(rankProblems(list)).toEqual([]);
    expect(ranksOf(list)['CLAIM-900']).toBe(`${first?.rank}i`);
    const byRank = [...list.slices].sort((a, b) => compareRank(a.rank, b.rank)).map((slice) => slice.key);
    expect(byRank[byRank.indexOf(first?.key ?? '') + 1]).toBe('CLAIM-900');
  });

  test('ranks whose rank part differs in length are not compared: key order, with the reason', async () => {
    const { tracker } = make({
      extraIssues: [story('CLAIM-900', 'Short', 'In Dev', { [RANK_FIELD]: '0|i:' })],
    });
    const list = await tracker.listSlices({});
    expect(list.slices.every((slice) => slice.rank === null)).toBe(true);
    expect(rankProblems(list)).toEqual([
      {
        code: 'rank_unavailable',
        message: `The tracker's rank is not available: the ranks in the field ${RANK_FIELD} are not all of one length, so they cannot be compared as text and the board is in key order.`,
      },
    ]);
  });
});

describe('where rank comes from, for a check', () => {
  test('the field, found or named', async () => {
    expect(await make().tracker.rankSource()).toEqual({ from: RANK_FIELD });
    const named = make({}, { rankField: 'customfield_7' });
    expect(await named.tracker.rankSource()).toEqual({ from: 'customfield_7' });
    expect(named.jira.calls).toEqual([]);
  });

  test('or why there is none, at no further cost after a list', async () => {
    const { tracker, fieldLists } = make({ fieldList: [] });
    await tracker.listSlices({});
    expect(await tracker.rankSource()).toEqual({
      from: null,
      why: 'Jira lists no rank field on this site (rank is kept by Jira Software boards)',
    });
    expect(fieldLists()).toHaveLength(1);
  });
});

describe('platform stories shown as one slice', () => {
  const platforms = { ios: { prefixes: ['[iOS]'] }, android: { prefixes: ['[And]'] } };
  const empty = { features: [], slices: [], tasks: [] };
  const rank = (token: string) => ({ [RANK_FIELD]: token });
  const stories: JiraIssue[] = [
    story('CLAIM-11', '[iOS] Photo of the receipt', 'In Dev', rank('0|i0005:')),
    story('CLAIM-12', '[And] Photo of the receipt', 'In Dev', rank('0|i0002:')),
    story('CLAIM-13', 'Something on its own', 'Ready for Dev', rank('0|i0003:')),
    story('CLAIM-14', '[iOS] No rank on either', 'Backlog'),
    story('CLAIM-15', '[And] No rank on either', 'Backlog', { [RANK_FIELD]: 12 }),
    story('CLAIM-16', '[iOS] Went out', 'Released', rank('0|i0001:')),
    story('CLAIM-17', '[And] Went out', 'Released', rank('0|i0000:')),
  ];
  const grouped = (options: FakeJiraOptions = {}, overrides: Record<string, unknown> = {}) =>
    make({ extraIssues: stories, ...options }, { platformStories: { platforms }, ...overrides }, empty);

  test('a slice takes the best rank among its stories; a story on its own keeps its own', async () => {
    const { tracker, searches, fieldLists } = grouped();
    const list = await tracker.listSlices({ released: { withinDays: 30 } });
    expect(ranksOf(list)).toEqual({
      'CLAIM-11': '0|i0002:',
      'CLAIM-13': '0|i0003:',
      'CLAIM-14': null,
      'CLAIM-16': '0|i0000:',
    });
    expect(rankProblems(list)).toEqual([]);
    expect(fieldLists()).toHaveLength(1);
    // The one reading of the stories asks for it; the reads by key that follow have no need to.
    const scans = searches().filter((call) => String(call.body.jql).endsWith('ORDER BY key DESC'));
    const byKey = searches().filter((call) => String(call.body.jql).includes('key IN'));
    expect(scans.length).toBeGreaterThan(0);
    expect(byKey.length).toBeGreaterThan(0);
    for (const call of scans) {
      expect(call.body.fields).toEqual([
        'summary',
        'status',
        'issuetype',
        'parent',
        'updated',
        'created',
        TEAM_FIELD,
        RANK_FIELD,
      ]);
    }
    for (const call of byKey) expect(call.body.fields).not.toContain(RANK_FIELD);
  });

  test('a slice with a story already released takes the rank of the stories still to go out', async () => {
    const half: JiraIssue[] = [
      story('CLAIM-21', '[iOS] Half out', 'Released', rank('0|h0001:')),
      story('CLAIM-22', '[And] Half out', 'In Dev', rank('0|i0009:')),
      story('CLAIM-23', '[iOS] Out, and the rest has no rank', 'Released', rank('0|h0002:')),
      story('CLAIM-24', '[And] Out, and the rest has no rank', 'Backlog'),
    ];
    const { tracker } = grouped({ extraIssues: [...stories, ...half] });
    const list = await tracker.listSlices({ released: { withinDays: 30 } });
    // Not 0|h0001:, which is where the released story stood: that would put work still to do above everything.
    expect(ranksOf(list)).toMatchObject({ 'CLAIM-21': '0|i0009:', 'CLAIM-23': null, 'CLAIM-16': '0|i0000:' });
    expect(rankProblems(list)).toEqual([]);
    expect((await tracker.getSlice('CLAIM-21'))?.rank).toBe('0|i0009:');
    expect((await tracker.getSlice('CLAIM-22'))?.rank).toBe('0|i0009:');
  });

  test('stories in two buckets: Jira is rebalancing, and no slice has a rank, in the list or by key', async () => {
    const moved = story('CLAIM-22', '[And] Photo of the receipt, again', 'In Dev', rank('1|i0002:'));
    const { tracker } = grouped({ extraIssues: [...stories, moved] });
    const list = await tracker.listSlices({});
    expect(list.slices.length).toBeGreaterThan(1);
    expect(list.slices.every((slice) => slice.rank === null)).toBe(true);
    expect(rankProblems(list)).toEqual([
      {
        code: 'rank_unavailable',
        message:
          "The tracker's rank is not available: Jira is rebalancing its ranks, so the board is in key order for now.",
      },
    ]);
    expect((await tracker.getSlice('CLAIM-12'))?.rank).toBeNull();
    expect((await tracker.getSlice('CLAIM-13'))?.rank).toBeNull();
  });

  test('a released story of a slice in flight, in the other bucket, is rebalancing too', async () => {
    const half: JiraIssue[] = [
      story('CLAIM-21', '[iOS] Half out', 'Released', rank('1|h0001:')),
      story('CLAIM-22', '[And] Half out', 'In Dev', rank('0|i0009:')),
    ];
    const { tracker } = grouped({ extraIssues: [...stories, ...half] });
    const list = await tracker.listSlices({});
    expect(list.slices.every((slice) => slice.rank === null)).toBe(true);
    expect(rankProblems(list)).toHaveLength(1);
  });

  test('the slice opened by key carries the same rank as in the list', async () => {
    const { tracker } = grouped();
    expect((await tracker.getSlice('CLAIM-12'))?.rank).toBe('0|i0002:');
    expect((await tracker.getSlice('CLAIM-13'))?.rank).toBe('0|i0003:');
  });

  test('the same queries, in the same order, with rank and without', async () => {
    const withRank = grouped({}, { rankField: RANK_FIELD });
    const without = grouped({ fieldList: [] });
    const ranked = await withRank.tracker.listSlices({ released: { withinDays: 30 } });
    const unranked = await without.tracker.listSlices({ released: { withinDays: 30 } });
    expect(withRank.fieldLists()).toHaveLength(0);
    expect(withRank.searches().map((call) => call.body.jql)).toEqual(
      without.searches().map((call) => call.body.jql),
    );
    expect(ranked.slices.map((slice) => ({ ...slice, rank: null }))).toEqual(unranked.slices);
    expect(rankProblems(unranked)).toHaveLength(1);
    expect(unranked.problems.filter((p) => p.code !== 'rank_unavailable')).toEqual(ranked.problems);
  });

  test('the fields list failing does not fail the reading of the stories', async () => {
    const made = grouped();
    made.jira.failNext(500);
    const list = await made.tracker.listSlices({});
    expect(list.slices.map((slice) => slice.key)).toEqual(['CLAIM-11', 'CLAIM-13', 'CLAIM-14']);
    expect(list.slices.every((slice) => slice.rank === null)).toBe(true);
    expect(rankProblems(list)).toHaveLength(1);
  });
});
