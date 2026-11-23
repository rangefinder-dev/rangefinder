import { sampleData } from '@rangefinder-dev/adapter-memory';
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
  const jira = fakeJira(given, { now: () => NOW, ...options });
  const tracker = new JiraTracker(config(overrides), credentials, { fetch: jira.fetch, now: () => NOW });
  const fieldLists = () => jira.calls.filter((call) => call.path === '/rest/api/3/field');
  const searches = () => jira.calls.filter((call) => call.path === '/rest/api/3/search/jql');
  return { jira, tracker, fieldLists, searches };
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
    expect(ranksOf(list)).toEqual(seededRanks((stage) => stage !== 'released'));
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
      story('CLAIM-906', 'A rank', 'In Dev', { [RANK_FIELD]: '0|zzz:' }),
    ];
    const { tracker } = make({ extraIssues: odd });
    const list = await tracker.listSlices({});
    const ranks = ranksOf(list);
    for (const key of ['CLAIM-900', 'CLAIM-901', 'CLAIM-902', 'CLAIM-903', 'CLAIM-904', 'CLAIM-905']) {
      expect(ranks[key]).toBeNull();
    }
    expect(ranks['CLAIM-906']).toBe('0|zzz:');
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
    [403, 'the list of fields could not be read (Jira answered 403)'],
    [500, 'the list of fields could not be read (Jira answered 500)'],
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

  test('an answer that is no list of fields is the same', async () => {
    const { list } = await unranked({ fieldList: { message: 'a secret thing' } });
    expect(list.slices.length).toBeGreaterThan(0);
    expect(rankProblems(list)[0]?.message).toContain('in a shape this adapter does not understand');
    expect(JSON.stringify(list.problems)).not.toContain('secret');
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
        TEAM_FIELD,
        RANK_FIELD,
      ]);
    }
    for (const call of byKey) expect(call.body.fields).not.toContain(RANK_FIELD);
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
