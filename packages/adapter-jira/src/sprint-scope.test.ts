import { sampleData } from '@rangefinder-dev/adapter-memory';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraTracker } from './jira-tracker.js';
import { chooseSprints, sprintClause } from './sprint-scope.js';
import {
  type FakeJiraOptions,
  fakeJira,
  type JiraIssue,
  RANK_FIELD,
  STAGE_TO_STATUS,
  singleProjectSeed,
  TEAM_FIELD,
} from './test-support/fake-jira.js';

const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
);
const base = {
  kind: 'jira',
  baseUrl: 'https://example.atlassian.net',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap,
  owningTeamField: TEAM_FIELD,
  // Named, so that no test here pays for finding it: rank has its own suite.
  rankField: RANK_FIELD,
};
const config = (overrides: Record<string, unknown> = {}) =>
  JiraTrackerConfigSchema.parse({ ...base, ...overrides });
const credentials = { email: 'bot@example.com', token: 'tok-secret' };
const BOARD = 12;
const NOW = Date.parse('2026-11-23T00:00:00.000Z');
const SEARCH = '/rest/api/3/search/jql';
const BASE = 'project = "CLAIM" AND issuetype = "Story" AND status NOT IN ("Released", "Closed")';

const sprint = (id: number, state: string, extra: Record<string, unknown> = {}) => ({
  id,
  self: `https://example.atlassian.net/rest/agile/1.0/sprint/${id}`,
  state,
  name: `Sprint ${id}`,
  originBoardId: BOARD,
  ...extra,
});
/** Three closed sprints, one active and one future: 41 closed last, then 40, then 39. */
const usual = () => [
  sprint(39, 'closed', { completeDate: '2026-10-09T03:00:00.000Z', endDate: '2026-10-09T00:00:00.000Z' }),
  sprint(40, 'closed', { completeDate: '2026-10-23T03:00:00.000Z' }),
  sprint(41, 'closed', { completeDate: '2026-11-06T03:00:00.000Z' }),
  sprint(42, 'active', { endDate: '2026-11-27T00:00:00.000Z' }),
  sprint(43, 'future'),
];
const story = (key: string, status = 'In Dev', extra: Record<string, unknown> = {}): JiraIssue => ({
  key,
  fields: {
    summary: `Story ${key}`,
    issuetype: { name: 'Story' },
    status: { name: status },
    updated: '2026-11-20T10:00:00.000+1100',
    labels: [],
    description: null,
    [RANK_FIELD]: `0|r${key.replace(/\D/g, '').padStart(5, '0')}:`,
    ...extra,
  },
});

function make(
  scope: Record<string, unknown> | undefined,
  options: FakeJiraOptions = {},
  overrides: Record<string, unknown> = {},
  clock: { now: number } = { now: NOW },
  /** Called before each request reaches Jira, with its path: where a test changes the world mid-list. */
  before: (path: string) => void = () => undefined,
) {
  const jira = fakeJira(singleProjectSeed(sampleData()), {
    pageSize: 50,
    boards: { [BOARD]: { name: 'Claims board', sprints: usual() } },
    ...options,
  });
  const tracker = new JiraTracker(config({ ...(scope ? { scope } : {}), ...overrides }), credentials, {
    fetch: (async (input, init) => {
      before(new URL(String(input)).pathname);
      return jira.fetch(input, init);
    }) as typeof fetch,
    now: () => clock.now,
  });
  const agile = () => jira.calls.filter((call) => call.path.startsWith('/rest/agile/'));
  const queries = () =>
    jira.calls.filter((call) => call.path === '/rest/api/3/search/jql').map((c) => c.body.jql as string);
  return { jira, tracker, agile, queries, clock };
}
const causeOf = async (work: Promise<unknown>): Promise<string> => {
  const error = await work.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(PortUnavailableError);
  return ((error as Error).cause as Error).message;
};

describe('tracker.scope.sprints: the setting', () => {
  const refusal = (scope: unknown): string => {
    const parsed = JiraTrackerConfigSchema.safeParse({ ...base, scope });
    if (parsed.success) return '';
    return parsed.error.issues.map((i) => `${['tracker', ...i.path].join('.')}: ${i.message}`).join('; ');
  };

  test('a board is enough, and two closed sprints are kept unless it says otherwise', () => {
    expect(config({ scope: { sprints: { board: 12 } } }).scope?.sprints).toEqual({ board: 12, closed: 2 });
    expect(config({ scope: { sprints: { board: 12, closed: 0 } } }).scope?.sprints?.closed).toBe(0);
    expect(config({ scope: { sprints: { board: 12, closed: 10 } } }).scope?.sprints?.closed).toBe(10);
    expect(
      config({ scope: { sprints: { board: 12, orJql: '  status changed after -30d ' } } }).scope?.sprints
        ?.orJql,
    ).toBe('status changed after -30d');
  });

  test('a board that is not a positive whole number is refused, naming the setting', () => {
    for (const board of [0, -1, 1.5, '12', null, Number.MAX_SAFE_INTEGER + 2]) {
      expect(refusal({ sprints: { board } })).toMatch(/^tracker\.scope\.sprints\.board: /);
    }
    expect(refusal({ sprints: {} })).toMatch(/^tracker\.scope\.sprints\.board: /);
  });

  test('closed outside 0 to 10 is refused', () => {
    for (const closed of [-1, 11, 1.5, '2']) {
      expect(refusal({ sprints: { board: 12, closed } })).toMatch(/^tracker\.scope\.sprints\.closed: /);
    }
  });

  test('orJql is held to the same rules as scope.jql, and is never repeated in the refusal', () => {
    for (const orJql of [
      'a = 1\nOR b = 2',
      'a = 1) OR (b = 2',
      'a = "open',
      'a = 1 ORDER BY key',
      '',
      'x'.repeat(1001),
    ]) {
      const said = refusal({ sprints: { board: 12, orJql } });
      expect(said).toMatch(/^tracker\.scope\.sprints\.orJql: /);
      if (orJql.length > 3) expect(said).not.toContain(orJql);
    }
    expect(refusal({ sprints: { board: 12, orJql: 'a = 1\nOR b = 2' } })).toContain('must be one line');
  });

  test('a setting it does not know is refused', () => {
    expect(refusal({ sprints: { board: 12, open: true } })).not.toBe('');
    expect(refusal({ sprints: 12 })).not.toBe('');
  });
});

describe('which sprints are chosen', () => {
  const ids = (sprints: Array<Record<string, unknown>>, closed: number) =>
    chooseSprints(sprints as never, { board: BOARD, closed, now: NOW }).chosen.map((s) => s.id);
  const undated = (sprints: Array<Record<string, unknown>>, closed: number) =>
    chooseSprints(sprints as never, { board: BOARD, closed, now: NOW }).undated;

  test('every active and future sprint, and the closed ones that ended last', () => {
    expect(ids(usual(), 2)).toEqual([40, 41, 42, 43]);
    expect(ids(usual(), 1)).toEqual([41, 42, 43]);
    expect(ids(usual(), 10)).toEqual([39, 40, 41, 42, 43]);
  });

  test('closed: 0 keeps no closed sprint', () => {
    expect(ids(usual(), 0)).toEqual([42, 43]);
  });

  test('a closed sprint is dated by when it was completed, else by its planned end', () => {
    const sprints = [
      // Completed late: its planned end was the earliest, and that is not what counts.
      sprint(1, 'closed', { endDate: '2026-01-01T00:00:00.000Z', completeDate: '2026-09-01T00:00:00.000Z' }),
      sprint(2, 'closed', { endDate: '2026-08-01T00:00:00.000Z' }),
      sprint(3, 'closed', { completeDate: '2026-07-01T00:00:00.000Z' }),
    ];
    expect(ids(sprints, 1)).toEqual([1]);
    expect(ids(sprints, 2)).toEqual([2, 1]);
  });

  test('a closed sprint with no date, or one that cannot be read, sorts oldest', () => {
    const sprints = [
      sprint(9, 'closed'),
      sprint(8, 'closed', { completeDate: 'not a date', endDate: null }),
      sprint(2, 'closed', { completeDate: '2020-01-01T00:00:00.000Z' }),
    ];
    expect(ids(sprints, 1)).toEqual([2]);
    // Among the undated, the higher id is taken for the later.
    expect(ids(sprints, 2)).toEqual([9, 2]);
  });

  test('equal dates are told apart by id, the higher being the later', () => {
    const when = { completeDate: '2026-11-06T03:00:00.000Z' };
    expect(ids([sprint(5, 'closed', when), sprint(7, 'closed', when), sprint(6, 'closed', when)], 2)).toEqual(
      [6, 7],
    );
  });

  test('a closed sprint with no completion date and a planned end still to come ended now, not then', () => {
    const sprints = [
      // Closed early: its plan ran to next year, and that is not when it ended.
      sprint(1, 'closed', { endDate: '2027-06-01T00:00:00.000Z' }),
      sprint(2, 'closed', { completeDate: '2026-11-20T00:00:00.000Z' }),
      sprint(3, 'closed', { completeDate: '2026-11-10T00:00:00.000Z' }),
    ];
    expect(ids(sprints, 2)).toEqual([2, 1]);
    // "Now" is no later than a sprint completed at this very moment: the id then decides.
    expect(
      ids(
        [
          sprint(1, 'closed', { endDate: '2027-06-01T00:00:00.000Z' }),
          sprint(2, 'closed', { completeDate: new Date(NOW).toISOString() }),
        ],
        1,
      ),
    ).toEqual([2]);
  });

  test('a date given as a number of milliseconds is read', () => {
    const sprints = [
      sprint(1, 'closed', { completeDate: Date.parse('2026-11-01T00:00:00.000Z') }),
      sprint(2, 'closed', { completeDate: '2026-10-01T00:00:00.000Z' }),
      sprint(3, 'closed', { endDate: Date.parse('2026-10-15T00:00:00.000Z') }),
      sprint(4, 'closed', { completeDate: Number.NaN, endDate: Number.POSITIVE_INFINITY }),
    ];
    expect(ids(sprints, 3)).toEqual([2, 3, 1]);
  });

  test('closed sprints left out with no date at all are counted, and those chosen or dated are not', () => {
    const sprints = [
      sprint(9, 'closed'),
      sprint(8, 'closed', { completeDate: 'not a date', endDate: null }),
      sprint(2, 'closed', { completeDate: '2020-01-01T00:00:00.000Z' }),
      sprint(1, 'closed', { completeDate: '2019-01-01T00:00:00.000Z' }),
    ];
    expect(undated(sprints, 1)).toBe(2);
    expect(undated(sprints, 3)).toBe(1);
    expect(undated(sprints, 4)).toBe(0);
    // With no closed sprint wanted, none was left out for want of a date.
    expect(undated(sprints, 0)).toBe(0);
    expect(undated(usual(), 1)).toBe(0);
  });

  test('the last closed sprints are chosen among those made on this board', () => {
    const sprints = [
      sprint(1, 'closed', { completeDate: '2026-09-01T00:00:00.000Z' }),
      sprint(2, 'closed', { completeDate: '2026-10-01T00:00:00.000Z' }),
      // Another team's, closed later than either: listed here because it held some of this board's work.
      sprint(3, 'closed', { completeDate: '2026-11-01T00:00:00.000Z', originBoardId: 31 }),
      sprint(4, 'closed', { completeDate: '2026-11-15T00:00:00.000Z', originBoardId: 31 }),
      // One that does not say where it was made is not known to be this board's.
      sprint(5, 'closed', { completeDate: '2026-11-16T00:00:00.000Z', originBoardId: undefined }),
      sprint(6, 'active', { originBoardId: 31 }),
      sprint(7, 'future', { originBoardId: 31 }),
      sprint(8, 'future'),
    ];
    // Active and future sprints of other boards stay: they hold this board's work.
    expect(ids(sprints, 2)).toEqual([1, 2, 6, 7, 8]);
    expect(ids(sprints, 10)).toEqual([1, 2, 6, 7, 8]);
  });

  test('where no sprint says which board made it, all closed sprints are chosen among, as before', () => {
    const bare = (id: number, state: string, completeDate?: string) =>
      sprint(id, state, { originBoardId: undefined, ...(completeDate ? { completeDate } : {}) });
    const sprints = [
      bare(1, 'closed', '2026-09-01T00:00:00.000Z'),
      bare(2, 'closed', '2026-10-01T00:00:00.000Z'),
      bare(3, 'closed', '2026-11-01T00:00:00.000Z'),
      bare(4, 'active'),
    ];
    expect(ids(sprints, 2)).toEqual([2, 3, 4]);
    // An origin that is no board id says nothing.
    expect(ids([...sprints, sprint(5, 'future', { originBoardId: 'x' })], 2)).toEqual([2, 3, 4, 5]);
  });

  test('a state it does not know is left out, and a sprint listed twice counts once', () => {
    expect(
      ids([sprint(1, 'archived'), sprint(2, 'ACTIVE'), sprint(2, 'active'), sprint(3, 'future')], 2),
    ).toEqual([2, 3]);
  });
});

describe('the clause', () => {
  test('ids only, in order, and the alternative inside parentheses of its own', () => {
    expect(sprintClause([41, 42])).toBe('sprint in (41, 42)');
    expect(sprintClause([41, 42], 'status changed after -30d')).toBe(
      '(sprint in (41, 42) OR (status changed after -30d))',
    );
    expect(sprintClause([], 'status changed after -30d')).toBe('(status changed after -30d)');
    expect(sprintClause([])).toBeNull();
  });

  test('anything that is not a positive whole number never reaches a query', () => {
    expect(() => sprintClause([1, Number.NaN])).toThrow();
    expect(() => sprintClause(['1) OR (1 = 1' as never])).toThrow();
    expect(() => sprintClause([-3])).toThrow();
  });
});

describe('listing slices by sprint', () => {
  const stories = [story('CLAIM-900'), story('CLAIM-901'), story('CLAIM-902'), story('CLAIM-903')];
  const sprintsOf = { 'CLAIM-900': [42], 'CLAIM-901': [39], 'CLAIM-902': [38, 41], 'CLAIM-903': [] };

  test('the clause names the sprints by id and only their work is listed', async () => {
    const { tracker, queries, agile } = make(
      { sprints: { board: BOARD } },
      { extraIssues: stories, sprintsOf },
    );
    const list = await tracker.listSlices({});
    expect(queries()[0]).toBe(`${BASE} AND sprint in (40, 41, 42, 43) ORDER BY key ASC`);
    expect(list.slices.map((s) => s.key)).toEqual(['CLAIM-900', 'CLAIM-902']);
    expect(list.problems).toEqual([]);
    expect(agile().map((call) => call.path)).toEqual([
      `/rest/agile/1.0/board/${BOARD}/sprint?state=active%2Cfuture&startAt=0&maxResults=50`,
      `/rest/agile/1.0/board/${BOARD}/sprint?state=closed&startAt=0&maxResults=50`,
    ]);
    // The same credentials, to the same site, and nothing is written.
    expect(agile().every((call) => call.method === 'GET' && call.headers.authorization)).toBe(true);
  });

  test('closed: 0 asks for no closed sprint at all', async () => {
    const { tracker, queries, agile } = make({ sprints: { board: BOARD, closed: 0 } });
    await tracker.listSlices({});
    expect(queries()[0]).toBe(`${BASE} AND sprint in (42, 43) ORDER BY key ASC`);
    expect(agile()).toHaveLength(1);
  });

  test('orJql widens the sprints and nothing else', async () => {
    const orJql = 'status changed after -30d';
    const { tracker, queries } = make(
      { sprints: { board: BOARD, orJql }, label: 'now' },
      {
        extraIssues: stories.map((s) => ({ ...s, fields: { ...s.fields, labels: ['now'] } })),
        sprintsOf,
        scopeClauses: { [orJql]: (issue) => issue.key === 'CLAIM-903' },
      },
    );
    const list = await tracker.listSlices({});
    expect(queries()[0]).toBe(
      `${BASE} AND labels = "now" AND (sprint in (40, 41, 42, 43) OR (${orJql})) ORDER BY key ASC`,
    );
    expect(list.slices.map((s) => s.key)).toEqual(['CLAIM-900', 'CLAIM-902', 'CLAIM-903']);
  });

  test('it combines with jql, label and features by AND, the free clause last', async () => {
    const { tracker, queries } = make(
      { sprints: { board: BOARD, closed: 1 }, jql: 'updated >= -30d', label: 'now', features: ['CLAIM-102'] },
      { scopeClauses: { 'updated >= -30d': () => true } },
    );
    await tracker.listSlices({});
    expect(queries()[0]).toBe(
      `${BASE} AND labels = "now" AND parent IN ("CLAIM-102") AND sprint in (41, 42, 43) AND (updated >= -30d) ORDER BY key ASC`,
    );
  });

  test('the released query carries it too', async () => {
    const { tracker, queries } = make(
      { sprints: { board: BOARD } },
      {
        extraIssues: [story('CLAIM-910', 'Released'), story('CLAIM-911', 'Released')],
        sprintsOf: { 'CLAIM-910': [41], 'CLAIM-911': [12] },
        now: () => Date.parse('2026-11-23T00:00:00.000Z'),
      },
    );
    const list = await tracker.listSlices({ released: { withinDays: 14 } });
    const released = queries().find((jql) => jql.includes('status IN ('));
    expect(released).toContain(' AND sprint in (40, 41, 42, 43) ORDER BY key DESC');
    expect(list.slices.map((s) => s.key)).toEqual(['CLAIM-910']);
  });

  test('the reading of platform stories carries it, so stories outside the sprints are not grouped', async () => {
    const platformStories = { platforms: { ios: { prefixes: ['[iOS]'] }, android: { prefixes: ['[And]'] } } };
    const { tracker, queries } = make(
      { sprints: { board: BOARD } },
      {
        extraIssues: [
          story('CLAIM-920', 'In Dev', { summary: '[iOS] Polling' }),
          story('CLAIM-921', 'In Dev', { summary: '[And] Polling' }),
          story('CLAIM-922', 'In Dev', { summary: '[And] Other' }),
        ],
        sprintsOf: { 'CLAIM-920': [42], 'CLAIM-921': [43], 'CLAIM-922': [3] },
      },
      { platformStories },
    );
    const list = await tracker.listSlices({});
    expect(queries()[0]).toBe(
      'project = "CLAIM" AND issuetype = "Story" AND sprint in (40, 41, 42, 43) ORDER BY key DESC',
    );
    expect(list.slices.map((s) => s.key)).toEqual(['CLAIM-920']);
    expect(await tracker.listTeams()).toEqual([]);
  });

  test('one slice by its key and tasks are not scoped, as before', async () => {
    const { tracker, queries } = make({ sprints: { board: BOARD } });
    expect((await tracker.getSlice('CLAIM-301'))?.key).toBe('CLAIM-301');
    await tracker.listTasks('CLAIM-301');
    expect(queries().every((jql) => !jql.includes('sprint'))).toBe(true);
  });

  test('with no sprints setting nothing changes and the board is never asked for', async () => {
    const { tracker, queries, agile } = make(undefined);
    await tracker.listSlices({ released: { withinDays: 14 } });
    await tracker.listTasks('CLAIM-301');
    expect(queries()[0]).toBe(`${BASE} ORDER BY key ASC`);
    expect(agile()).toEqual([]);
    expect(await tracker.scopeNotes()).toEqual([]);
    expect(agile()).toEqual([]);
    const labelled = make({ label: 'now' });
    await labelled.tracker.listSlices({});
    expect(labelled.queries()[0]).toBe(`${BASE} AND labels = "now" ORDER BY key ASC`);
    expect(labelled.agile()).toEqual([]);
  });
});

describe('a board with no sprint to go by', () => {
  const none = { boards: { [BOARD]: { sprints: [sprint(1, 'closed'), sprint(2, 'closed')] } } };

  test('lists nothing, says why, and asks Jira for no issue', async () => {
    const { tracker, queries } = make({ sprints: { board: BOARD, closed: 0 } }, none);
    const list = await tracker.listSlices({ released: { withinDays: 14 } });
    expect(list.slices).toEqual([]);
    expect(list.problems).toEqual([
      {
        code: 'sprint_scope',
        message:
          'No slices are listed: board 12 (tracker.scope.sprints.board) has no active, future or recent closed sprint, and only work in those sprints is in scope.',
      },
    ]);
    expect(queries()).toEqual([]);
  });

  test('the same with platform stories: nothing is read and nothing is grouped', async () => {
    const platformStories = { platforms: { ios: { prefixes: ['[iOS]'] } } };
    const { tracker, queries } = make({ sprints: { board: BOARD, closed: 0 } }, none, { platformStories });
    const list = await tracker.listSlices({});
    expect(list.slices).toEqual([]);
    expect(list.problems.map((p) => p.code)).toEqual(['sprint_scope']);
    expect(await tracker.listTeams()).toEqual([]);
    expect(queries()).toEqual([]);
  });

  test('with orJql, that alone is the scope and nothing is reported', async () => {
    const orJql = 'status changed after -30d';
    const { tracker, queries } = make(
      { sprints: { board: BOARD, closed: 0, orJql } },
      { ...none, extraIssues: [story('CLAIM-900')], scopeClauses: { [orJql]: (i) => i.key === 'CLAIM-900' } },
    );
    const list = await tracker.listSlices({});
    expect(queries()[0]).toBe(`${BASE} AND (${orJql}) ORDER BY key ASC`);
    expect(list.slices.map((s) => s.key)).toEqual(['CLAIM-900']);
    expect(list.problems).toEqual([]);
  });
});

describe('paging through the sprints', () => {
  const many = (count: number, state: string, from = 1) =>
    Array.from({ length: count }, (_, n) =>
      sprint(from + n, state, {
        completeDate: new Date(Date.UTC(2020, 0, 1 + from + n)).toISOString(),
      }),
    );

  test('every page is followed by startAt until Jira says it is the last', async () => {
    const { tracker, queries, agile } = make(
      { sprints: { board: BOARD } },
      { pageSize: 2, boards: { [BOARD]: { sprints: [...many(5, 'closed'), ...many(3, 'future', 100)] } } },
    );
    await tracker.listSlices({});
    expect(queries()[0]).toContain('sprint in (4, 5, 100, 101, 102)');
    expect(agile().map((call) => call.path.replace(/^.*\?/, ''))).toEqual([
      'state=active%2Cfuture&startAt=0&maxResults=50',
      'state=active%2Cfuture&startAt=2&maxResults=50',
      'state=closed&startAt=0&maxResults=50',
      'state=closed&startAt=2&maxResults=50',
      'state=closed&startAt=4&maxResults=50',
    ]);
  });

  test('more closed sprints than are read: none is guessed at, and it says so', async () => {
    const { tracker, queries, agile } = make(
      { sprints: { board: BOARD } },
      {
        pageSize: 50,
        boards: { [BOARD]: { sprints: [...many(1001, 'closed'), sprint(5000, 'active')] } },
      },
    );
    const list = await tracker.listSlices({});
    expect(queries()[0]).toBe(`${BASE} AND sprint in (5000) ORDER BY key ASC`);
    expect(agile()).toHaveLength(21);
    expect(list.problems).toEqual([
      {
        code: 'sprint_scope_cut',
        message:
          'Board 12 has more closed sprints than the 1000 that were read, so which of them closed last is not known and no closed sprint is in scope: work that is only in a closed sprint is not shown. Active and future sprints are not affected.',
      },
    ]);
  });

  test('exactly as many as can be read is not a cut', async () => {
    const { tracker, queries } = make(
      { sprints: { board: BOARD, closed: 1 } },
      { boards: { [BOARD]: { sprints: [...many(1000, 'closed'), sprint(5000, 'active')] } } },
    );
    const list = await tracker.listSlices({});
    expect(queries()[0]).toContain('sprint in (1000, 5000)');
    expect(list.problems).toEqual([]);
  });

  test('more active and future sprints than are read: those read are used, and it says so', async () => {
    const { tracker, queries } = make(
      { sprints: { board: BOARD, closed: 0 } },
      { boards: { [BOARD]: { sprints: many(1001, 'future') } } },
    );
    const list = await tracker.listSlices({});
    expect(queries()[0]).toContain('sprint in (1, 2, 3, ');
    expect(queries()[0]).toContain(', 1000) ORDER');
    expect(list.problems).toEqual([
      {
        code: 'sprint_scope_cut',
        message:
          'Only the first 1000 active and future sprints of board 12 were read: Jira has more, and work that is only in the rest is not shown.',
      },
    ]);
  });

  test('a bound that leaves no sprint lists nothing, and both things are said', async () => {
    const { tracker, queries } = make(
      { sprints: { board: BOARD } },
      { boards: { [BOARD]: { sprints: many(1001, 'closed') } } },
    );
    const list = await tracker.listSlices({});
    expect(list.slices).toEqual([]);
    expect(queries()).toEqual([]);
    // The bound and the empty list are two problems with two cures, and so two codes.
    expect(list.problems.map((p) => p.code)).toEqual(['sprint_scope_cut', 'sprint_scope']);
    expect(list.problems.map((p) => p.message)).toEqual([
      expect.stringContaining('more closed sprints than the 1000 that were read'),
      'No slices are listed: board 12 (tracker.scope.sprints.board) has no active or future sprint, its closed sprints could not be told apart, and only work in those sprints is in scope.',
    ]);
  });

  test('a page that repeats itself for ever is stopped', async () => {
    const jira = fakeJira(singleProjectSeed(sampleData()), {});
    let asked = 0;
    const stuck: typeof fetch = async (input, init) => {
      if (!String(input).includes('/rest/agile/')) return jira.fetch(input, init);
      asked += 1;
      return new Response(JSON.stringify({ isLast: false, values: [sprint(7, 'active')] }), { status: 200 });
    };
    const tracker = new JiraTracker(
      config({ scope: { sprints: { board: BOARD, closed: 0 } } }),
      credentials,
      {
        fetch: stuck,
      },
    );
    const list = await tracker.listSlices({});
    expect(asked).toBe(20);
    expect(list.problems.map((p) => p.code)).toEqual(['sprint_scope_cut']);
  });
});

describe('holding the answer', () => {
  test('one reading serves five minutes of lists, then the board is asked again', async () => {
    const { tracker, agile, clock } = make({ sprints: { board: BOARD } });
    await tracker.listSlices({});
    await tracker.listSlices({ released: { withinDays: 14 } });
    expect(agile()).toHaveLength(2);
    clock.now += 5 * 60_000 - 1;
    await tracker.listSlices({});
    expect(agile()).toHaveLength(2);
    clock.now += 1;
    await tracker.listSlices({});
    expect(agile()).toHaveLength(4);
  });

  test('callers that ask at once share one reading', async () => {
    const { tracker, agile } = make({ sprints: { board: BOARD } });
    await Promise.all([tracker.listSlices({}), tracker.listSlices({}), tracker.listSlices({})]);
    expect(agile()).toHaveLength(2);
  });

  test('a failure is not kept: the next list asks again', async () => {
    const { tracker, jira, agile, queries } = make(
      { sprints: { board: BOARD } },
      { extraIssues: [story('CLAIM-900'), story('CLAIM-901')], sprintsOf: { 'CLAIM-900': [42] } },
    );
    jira.failNext(503);
    await expect(tracker.listSlices({})).rejects.toBeInstanceOf(PortUnavailableError);
    expect(queries()).toEqual([]);
    const list = await tracker.listSlices({});
    // The second list is the scoped one, made from a reading of its own: the failed one and both lists of this.
    expect(list.slices.map((s) => s.key)).toEqual(['CLAIM-900']);
    expect(list.problems).toEqual([]);
    expect(agile()).toHaveLength(3);
  });

  test('each tracker holds its own', async () => {
    const jira = fakeJira(singleProjectSeed(sampleData()), {
      pageSize: 50,
      boards: { [BOARD]: { sprints: usual() } },
    });
    const one = new JiraTracker(config({ scope: { sprints: { board: BOARD } } }), credentials, {
      fetch: jira.fetch,
    });
    const two = new JiraTracker(config({ scope: { sprints: { board: BOARD } } }), credentials, {
      fetch: jira.fetch,
    });
    await one.listSlices({});
    await two.listSlices({});
    expect(jira.calls.filter((call) => call.path.startsWith('/rest/agile/'))).toHaveLength(4);
  });
});

describe('a board that cannot be read', () => {
  const failing = async (with_: number | 'network', overrides: Record<string, unknown> = {}) => {
    const { tracker, jira, queries } = make({ sprints: { board: BOARD } }, {}, overrides);
    jira.failNext(with_);
    const cause = await causeOf(tracker.listSlices({ released: { withinDays: 14 } }));
    // Never the unscoped list in its place: no issue was asked for at all.
    expect(queries()).toEqual([]);
    expect(cause).not.toContain('secret');
    expect(cause).not.toContain('tok-secret');
    return cause;
  };

  test('404: the board id was not found, and where the id comes from', async () => {
    expect(await failing(404)).toBe(
      "The sprints of board 12 (tracker.scope.sprints.board) could not be read: Jira answered 404, so no board with that id was found. The id is the number in the board's address in Jira, after /boards/",
    );
    const { tracker, queries } = make({ sprints: { board: 77 } });
    expect(await causeOf(tracker.listSlices({}))).toContain('board 77 (tracker.scope.sprints.board)');
    expect(queries()).toEqual([]);
  });

  test('403: the account may not see the board', async () => {
    expect(await failing(403)).toBe(
      'The sprints of board 12 (tracker.scope.sprints.board) could not be read: Jira answered 403, so the account is not allowed to see that board',
    );
  });

  test('401, 400 and 5xx are named by their status', async () => {
    expect(await failing(401)).toBe(
      'The sprints of board 12 (tracker.scope.sprints.board) could not be read: Jira answered 401',
    );
    expect(await failing(400)).toBe(
      'The sprints of board 12 (tracker.scope.sprints.board) could not be read: Jira answered 400, which it does for a board that has no sprints (a Kanban board)',
    );
    expect(await failing(500)).toBe(
      'The sprints of board 12 (tracker.scope.sprints.board) could not be read: Jira answered 500',
    );
  });

  test('a timeout and a refused connection', async () => {
    const jira = fakeJira(singleProjectSeed(sampleData()), {});
    const failingWith = (error: Error) =>
      new JiraTracker(config({ scope: { sprints: { board: BOARD } } }), credentials, {
        fetch: (async (input, init) => {
          if (String(input).includes('/rest/agile/')) throw error;
          return jira.fetch(input, init);
        }) as typeof fetch,
      });
    const timeout = Object.assign(new Error('The operation was aborted'), { name: 'TimeoutError' });
    expect(await causeOf(failingWith(timeout).listSlices({}))).toBe(
      'The sprints of board 12 (tracker.scope.sprints.board) could not be read: Jira could not be reached: the request timed out',
    );
    const refused = new TypeError('fetch failed', { cause: { code: 'ECONNREFUSED' } });
    expect(await causeOf(failingWith(refused).listSlices({}))).toBe(
      'The sprints of board 12 (tracker.scope.sprints.board) could not be read: Jira could not be reached: ECONNREFUSED',
    );
    expect(jira.calls).toEqual([]);
  });

  test('the request refuses redirects and carries a timeout', async () => {
    const seen: RequestInit[] = [];
    const jira = fakeJira(singleProjectSeed(sampleData()), {
      pageSize: 50,
      boards: { [BOARD]: { sprints: usual() } },
    });
    const tracker = new JiraTracker(config({ scope: { sprints: { board: BOARD } } }), credentials, {
      fetch: (async (input, init) => {
        if (String(input).includes('/rest/agile/')) seen.push(init ?? {});
        return jira.fetch(input, init);
      }) as typeof fetch,
    });
    await tracker.listSlices({});
    expect(seen).toHaveLength(2);
    expect(seen.every((init) => init.redirect === 'error' && init.signal instanceof AbortSignal)).toBe(true);
  });

  test('an answer in another shape, or far too large, is an outage that quotes none of it', async () => {
    const answering = (body: string) => {
      const jira = fakeJira(singleProjectSeed(sampleData()), {});
      return new JiraTracker(config({ scope: { sprints: { board: BOARD } } }), credentials, {
        fetch: (async (input, init) =>
          String(input).includes('/rest/agile/')
            ? new Response(body, { status: 200 })
            : jira.fetch(input, init)) as typeof fetch,
      });
    };
    for (const body of [
      JSON.stringify({ values: [{ id: '1) OR (1 = 1', state: 'active', name: 'hostile-name' }] }),
      JSON.stringify({ values: [{ id: 1.5, state: 'active' }] }),
      JSON.stringify({ values: 'hostile-name' }),
      '<html>hostile-name</html>',
      JSON.stringify({ values: [], pad: 'x'.repeat(2_100_000) }),
    ]) {
      const cause = await causeOf(answering(body).listSlices({}));
      expect(cause).toMatch(
        /^The sprints of board 12 \(tracker\.scope\.sprints\.board\) could not be read: /,
      );
      expect(cause).not.toContain('hostile-name');
      expect(cause.length).toBeLessThan(300);
    }
  });

  test('with platform stories too, the list fails and no story is read', async () => {
    const platformStories = { platforms: { ios: { prefixes: ['[iOS]'] } } };
    expect(await failing(404, { platformStories })).toContain('tracker.scope.sprints.board');
  });

  test('a query Jira refuses names orJql when there is one', async () => {
    const orJql = 'status changed after -30d';
    const { tracker } = make({ sprints: { board: BOARD, orJql } });
    expect(await causeOf(tracker.listSlices({}))).toMatch(
      /^The likely cause is the clause in tracker\.scope\.sprints\.orJql, or a sprint named from tracker\.scope\.sprints that Jira no longer has: Jira answered 400/,
    );
    const both = make({ sprints: { board: BOARD, orJql }, jql: 'updated >= -30d' });
    expect(await causeOf(both.tracker.listSlices({}))).toMatch(
      /^The likely cause is the clause in tracker\.scope\.jql or tracker\.scope\.sprints\.orJql, or a sprint named from /,
    );
    // With no sprint in the query there is none to doubt, and the board is not read again.
    const alone = make(
      { sprints: { board: BOARD, closed: 0, orJql } },
      { boards: { [BOARD]: { sprints: [] } } },
    );
    expect(await causeOf(alone.tracker.listSlices({}))).toMatch(
      /^The clause in tracker\.scope\.sprints\.orJql is the likely cause: Jira answered 400/,
    );
    expect(alone.agile()).toHaveLength(1);
    expect(alone.queries()).toHaveLength(1);
  });
});

describe('what check is told', () => {
  test('the board by name and the sprints in scope by name and state, oldest first', async () => {
    const { tracker, agile } = make({ sprints: { board: BOARD } });
    await tracker.listSlices({});
    expect(await tracker.scopeNotes()).toEqual([
      'Scope by sprints: board 12, "Claims board" (tracker.scope.sprints).',
      'Sprints in scope: "Sprint 40" (closed), "Sprint 41" (closed), "Sprint 42" (active), "Sprint 43" (future).',
    ]);
    // The sprints came from the reading already held; only the name was asked for.
    expect(agile().map((call) => call.path)).toHaveLength(3);
    expect(agile()[2]?.path).toBe(`/rest/agile/1.0/board/${BOARD}`);
  });

  test('orJql and no sprints are both said', async () => {
    const orJql = 'status changed after -30d';
    const some = make({ sprints: { board: BOARD, closed: 0, orJql } });
    expect((await some.tracker.scopeNotes()).slice(1)).toEqual([
      'Sprints in scope: "Sprint 42" (active), "Sprint 43" (future).',
      'Also in scope: whatever matches tracker.scope.sprints.orJql.',
    ]);
    const none = make({ sprints: { board: BOARD, closed: 0 } }, { boards: { [BOARD]: { sprints: [] } } });
    expect(await none.tracker.scopeNotes()).toEqual([
      'Scope by sprints: board 12 (tracker.scope.sprints).',
      'No sprint is in scope.',
    ]);
  });

  test('a name that cannot be had is left out, and the sprints are still told', async () => {
    const { tracker, jira } = make({ sprints: { board: BOARD } });
    await tracker.listSlices({});
    jira.failNext(500);
    expect(await tracker.scopeNotes()).toEqual([
      'Scope by sprints: board 12 (tracker.scope.sprints).',
      'Sprints in scope: "Sprint 40" (closed), "Sprint 41" (closed), "Sprint 42" (active), "Sprint 43" (future).',
    ]);
  });

  test('names are plain text on one line, cut to length, and only so many are named', async () => {
    const sprints = [
      sprint(1, 'active', { name: `Evil\u001b[31m\nname\u202e ${'x'.repeat(200)}` }),
      sprint(2, 'active', { name: '' }),
      sprint(3, 'active', { name: 7 }),
      ...Array.from({ length: 40 }, (_, n) => sprint(10 + n, 'future')),
    ];
    const { tracker } = make(
      { sprints: { board: BOARD, closed: 0 } },
      { boards: { [BOARD]: { name: `Board\r\n"quoted" ${'y'.repeat(300)}`, sprints } } },
    );
    const [board, named] = await tracker.scopeNotes();
    expect(board).toMatch(/^Scope by sprints: board 12, "Board 'quoted' y+…" \(tracker\.scope\.sprints\)\.$/);
    expect((board ?? '').length).toBeLessThan(160);
    expect(named).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202e]/);
    expect(named).toMatch(/^Sprints in scope: "Evil \[31m name x{45}…" \(active\), /);
    expect(named).toContain('sprint 2 (active), sprint 3 (active)');
    expect(named).toMatch(/"Sprint 36" \(future\) and 13 more\.$/);
    expect((named ?? '').length).toBeLessThan(1500);
  });

  test('a board that cannot be read fails here as it does for the list', async () => {
    const { tracker, jira } = make({ sprints: { board: BOARD } });
    jira.failNext(404);
    expect(await causeOf(tracker.scopeNotes())).toContain('tracker.scope.sprints.board');
  });
});

describe('a sprint deleted while the answer is held', () => {
  const stories = [story('CLAIM-900'), story('CLAIM-901'), story('CLAIM-902', 'Released')];
  const sprintsOf = { 'CLAIM-900': [42], 'CLAIM-901': [43], 'CLAIM-902': [41] };
  const world = (sprints = usual()) => {
    const boards = { [BOARD]: { name: 'Claims board', sprints } };
    const remove = (id: number) => {
      boards[BOARD].sprints = boards[BOARD].sprints.filter((s) => s.id !== id);
    };
    return {
      boards,
      remove,
      options: { boards, refuseUnknownSprints: true, extraIssues: stories, sprintsOf },
    };
  };

  test('the fake refuses a query naming a sprint no board lists', async () => {
    const { options } = world();
    const { jira } = make(undefined, options);
    const ask = (jql: string) =>
      jira.fetch('https://example.atlassian.net/rest/api/3/search/jql', {
        method: 'POST',
        headers: { authorization: 'Basic x', 'content-type': 'application/json' },
        body: JSON.stringify({ jql, fields: ['summary'], maxResults: 50 }),
      });
    expect((await ask(`${BASE} AND sprint in (42, 43) ORDER BY key ASC`)).status).toBe(200);
    const refused = await ask(`${BASE} AND sprint in (42, 44) ORDER BY key ASC`);
    expect(refused.status).toBe(400);
    expect(JSON.stringify(await refused.json())).toContain("Sprint with id '44' does not exist");
  });

  test('a deleted future sprint: the board is read again, the query sent once more, and the list is whole', async () => {
    const { options, remove } = world();
    const { tracker, queries, agile } = make({ sprints: { board: BOARD } }, options);
    expect((await tracker.listSlices({})).slices.map((s) => s.key)).toEqual(['CLAIM-900', 'CLAIM-901']);
    remove(43);
    const list = await tracker.listSlices({});
    expect(queries()).toEqual([
      `${BASE} AND sprint in (40, 41, 42, 43) ORDER BY key ASC`,
      `${BASE} AND sprint in (40, 41, 42, 43) ORDER BY key ASC`,
      `${BASE} AND sprint in (40, 41, 42) ORDER BY key ASC`,
    ]);
    expect(list.slices.map((s) => s.key)).toEqual(['CLAIM-900']);
    expect(list.problems).toEqual([]);
    // Two requests for the first reading and two for the one after the refusal.
    expect(agile()).toHaveLength(4);
    // The fresh reading is the one held now: the next list asks the board nothing and is not refused.
    await tracker.listSlices({});
    expect(agile()).toHaveLength(4);
    expect(queries()).toHaveLength(4);
    expect((await tracker.scopeNotes())[1]).toBe(
      'Sprints in scope: "Sprint 40" (closed), "Sprint 41" (closed), "Sprint 42" (active).',
    );
  });

  test('the rest of the list call goes by the fresh answer, problems included', async () => {
    const { options, remove } = world([sprint(41, 'closed'), sprint(43, 'future')]);
    const { tracker, queries } = make({ sprints: { board: BOARD, closed: 0 } }, options);
    await tracker.listSlices({});
    remove(43);
    const list = await tracker.listSlices({ released: { withinDays: 14 } });
    // The one sprint is gone, so there is none to go by: no third query, and the list says why.
    expect(queries()).toHaveLength(2);
    expect(list.slices).toEqual([]);
    expect(list.problems.map((p) => p.message)).toEqual([
      expect.stringMatching(/^No slices are listed: board 12 /),
    ]);
  });

  test('a refused query for released slices is sent again too', async () => {
    const { options, remove } = world();
    let searches = 0;
    const { tracker, queries } = make(
      { sprints: { board: BOARD } },
      { ...options, now: () => NOW },
      {},
      { now: NOW },
      // The sprint goes after the work in flight was read and before the released work is.
      (path) => {
        if (path === SEARCH && ++searches === 2) remove(43);
      },
    );
    const list = await tracker.listSlices({ released: { withinDays: 14 } });
    expect(queries().map((jql) => jql.match(/sprint in \(([^)]*)\)/)?.[1])).toEqual([
      '40, 41, 42, 43',
      '40, 41, 42, 43',
      '40, 41, 42',
    ]);
    expect(list.slices.map((s) => s.key)).toEqual(['CLAIM-900', 'CLAIM-901', 'CLAIM-902']);
    expect(list.problems).toEqual([]);
  });

  test('with platform stories the reading is sent again in the same way', async () => {
    const { options, remove } = world();
    const platformStories = { platforms: { ios: { prefixes: ['[iOS]'] } } };
    const clock = { now: NOW };
    const { tracker, queries, agile } = make(
      { sprints: { board: BOARD } },
      options,
      { platformStories },
      clock,
    );
    await tracker.listSlices({});
    remove(43);
    // Past the few seconds the stories are held for, and well inside the sprints' five minutes.
    clock.now += 60_000;
    const list = await tracker.listSlices({});
    // The stories' words are read by key after, and carry no scope.
    expect(queries().flatMap((jql) => jql.match(/sprint in \(([^)]*)\)/)?.[1] ?? [])).toEqual([
      '40, 41, 42, 43',
      '40, 41, 42, 43',
      '40, 41, 42',
    ]);
    expect(list.slices.map((s) => s.key)).toEqual(['CLAIM-900']);
    expect(list.problems).toEqual([]);
    expect(agile()).toHaveLength(4);
  });

  test('refused again: one retry and no more, and the message names tracker.scope.sprints', async () => {
    const jira = fakeJira(singleProjectSeed(sampleData()), {
      pageSize: 50,
      boards: { [BOARD]: { sprints: usual() } },
    });
    const refusing = (scope: Record<string, unknown>) => {
      const asked = { board: 0, search: 0 };
      const tracker = new JiraTracker(config({ scope }), credentials, {
        fetch: (async (input, init) => {
          if (String(input).includes('/rest/agile/')) asked.board += 1;
          if (!String(input).endsWith(SEARCH)) return jira.fetch(input, init);
          asked.search += 1;
          return new Response(JSON.stringify({ errorMessages: ["Sprint with id '43' does not exist."] }), {
            status: 400,
          });
        }) as typeof fetch,
      });
      return { tracker, asked };
    };
    const plain = refusing({ sprints: { board: BOARD } });
    expect(await causeOf(plain.tracker.listSlices({}))).toBe(
      "The likely cause is a sprint named from tracker.scope.sprints that Jira no longer has: Jira answered 400: Sprint with id '43' does not exist.",
    );
    expect(plain.asked).toEqual({ board: 4, search: 2 });
    const all = refusing({ sprints: { board: BOARD, orJql: 'a = 1' }, jql: 'b = 2' });
    expect(await causeOf(all.tracker.listSlices({}))).toMatch(
      /^The likely cause is the clause in tracker\.scope\.jql or tracker\.scope\.sprints\.orJql, or a sprint named from tracker\.scope\.sprints that Jira no longer has: Jira answered 400: /,
    );
    expect(all.asked).toEqual({ board: 4, search: 2 });
  });

  test('a refusal that names a status is not the sprints, and the board is not read again', async () => {
    const { tracker, jira, agile, queries } = make({ sprints: { board: BOARD } });
    await tracker.listSlices({});
    jira.failNext(400, { errorMessages: ["The value 'Bin' does not exist for the field 'status'."] });
    expect(await causeOf(tracker.listSlices({}))).toMatch(/^A status name in tracker\.ignoreStatuses/);
    expect(agile()).toHaveLength(2);
    expect(queries()).toHaveLength(2);
  });

  test('an outage is not a refusal: nothing is retried', async () => {
    const { tracker, jira, agile, queries } = make({ sprints: { board: BOARD } });
    await tracker.listSlices({});
    jira.failNext(503);
    expect(await causeOf(tracker.listSlices({}))).toMatch(/^Jira answered 503(,|$)/);
    expect(agile()).toHaveLength(2);
    expect(queries()).toHaveLength(2);
  });
});

describe('one answer for one list', () => {
  const stories = [story('CLAIM-900'), story('CLAIM-910', 'Released')];
  const sprintsOf = { 'CLAIM-900': [42], 'CLAIM-910': [41] };

  test('a hold that runs out mid-list changes neither the queries after it nor the problems', async () => {
    const boards = { [BOARD]: { sprints: usual() } };
    const clock = { now: NOW };
    let searches = 0;
    const { tracker, queries, agile } = make(
      { sprints: { board: BOARD } },
      { boards, extraIssues: stories, sprintsOf, now: () => NOW },
      {},
      clock,
      (path) => {
        if (path !== SEARCH || ++searches !== 1) return;
        // While the work in flight is being read, the five minutes pass and the board loses every sprint.
        clock.now += 5 * 60_000 + 1;
        boards[BOARD].sprints = [];
      },
    );
    const list = await tracker.listSlices({ released: { withinDays: 14 } });
    expect(queries()).toHaveLength(2);
    expect(queries().every((jql) => jql.includes(' AND sprint in (40, 41, 42, 43) ORDER BY '))).toBe(true);
    // A good list is kept whole, and is not told that nothing is listed.
    expect(list.slices.map((s) => s.key)).toEqual(['CLAIM-900', 'CLAIM-910']);
    expect(list.problems).toEqual([]);
    expect(agile()).toHaveLength(2);
    // The next list is another call, and goes by the board as it now is.
    const next = await tracker.listSlices({});
    expect(next.slices).toEqual([]);
    expect(next.problems.map((p) => p.code)).toEqual(['sprint_scope']);
  });

  test('the same on the grouped path: the problems are those of the sprints the stories were read by', async () => {
    const boards = { [BOARD]: { sprints: usual() } };
    const clock = { now: NOW };
    let searches = 0;
    const platformStories = { platforms: { ios: { prefixes: ['[iOS]'] }, android: { prefixes: ['[And]'] } } };
    const { tracker, agile } = make(
      { sprints: { board: BOARD } },
      {
        boards,
        extraIssues: [
          story('CLAIM-920', 'In Dev', { summary: '[iOS] Polling' }),
          story('CLAIM-921', 'In Dev', { summary: '[And] Polling' }),
        ],
        sprintsOf: { 'CLAIM-920': [42], 'CLAIM-921': [43] },
      },
      { platformStories },
      clock,
      (path) => {
        if (path !== SEARCH || ++searches !== 1) return;
        clock.now += 5 * 60_000 + 1;
        boards[BOARD].sprints = [];
      },
    );
    const list = await tracker.listSlices({});
    expect(list.slices.map((s) => s.key)).toEqual(['CLAIM-920']);
    expect(list.problems).toEqual([]);
    expect(agile()).toHaveLength(2);
  });

  test('problems with the sprints go with a grouped list as with any other', async () => {
    const platformStories = { platforms: { ios: { prefixes: ['[iOS]'] }, android: { prefixes: ['[And]'] } } };
    const { tracker } = make(
      { sprints: { board: BOARD, closed: 1 } },
      {
        boards: { [BOARD]: { sprints: [...usual(), sprint(30, 'closed')] } },
        extraIssues: [
          story('CLAIM-920', 'In Dev', { summary: '[iOS] Polling' }),
          story('CLAIM-921', 'In Dev', { summary: '[And] Polling' }),
        ],
        sprintsOf: { 'CLAIM-920': [42], 'CLAIM-921': [43] },
      },
      { platformStories },
    );
    const list = await tracker.listSlices({ released: { withinDays: 14 } });
    expect(list.slices.map((s) => s.key)).toEqual(['CLAIM-920']);
    expect(list.problems).toEqual([
      {
        code: 'sprint_scope',
        message:
          '1 closed sprint of board 12 gives no completion or end date that could be read, so it was taken for the oldest and left out of the last 1 closed: if one of them closed lately, work that is only in it is not shown.',
      },
    ]);
  });
});

describe('sprints that are left out and might belong', () => {
  test('sprints in a state it does not know are counted, once each, and the list says how many', async () => {
    const jira = fakeJira(singleProjectSeed(sampleData()), {});
    const tracker = new JiraTracker(config({ scope: { sprints: { board: BOARD } } }), credentials, {
      fetch: (async (input, init) => {
        const url = new URL(String(input));
        if (!url.pathname.startsWith('/rest/agile/')) return jira.fetch(input, init);
        // An answer looser than the question: both listings carry sprints in states nobody asked for.
        const values = [
          sprint(50, 'archived'),
          sprint(51, 'PAUSED'),
          sprint(52, 'active'),
          sprint(50, 'archived'),
        ];
        return new Response(JSON.stringify({ isLast: true, values }), { status: 200 });
      }) as typeof fetch,
    });
    const list = await tracker.listSlices({});
    expect(list.problems).toEqual([
      {
        code: 'sprint_scope',
        message:
          '2 sprints of board 12 are in a state that is not active, future or closed, and were left out: work that is only there is not shown.',
      },
    ]);
    expect((await tracker.scopeNotes())[1]).toBe('Sprints in scope: "Sprint 52" (active).');
  });

  test('a closed sprint with no dates that the chosen ones leave out is said', async () => {
    const { tracker, queries } = make(
      { sprints: { board: BOARD } },
      {
        boards: {
          [BOARD]: { sprints: [...usual(), sprint(30, 'closed'), sprint(31, 'closed', { endDate: '' })] },
        },
      },
    );
    const list = await tracker.listSlices({});
    expect(queries()[0]).toContain('sprint in (40, 41, 42, 43)');
    expect(list.problems).toEqual([
      {
        code: 'sprint_scope',
        message:
          '2 closed sprints of board 12 give no completion or end date that could be read, so they were taken for the oldest and left out of the last 2 closed: if one of them closed lately, work that is only in it is not shown.',
      },
    ]);
    // Chosen all the same, it is not left out and nothing is said.
    const wide = make(
      { sprints: { board: BOARD, closed: 10 } },
      { boards: { [BOARD]: { sprints: [...usual(), sprint(30, 'closed')] } } },
    );
    expect((await wide.tracker.listSlices({})).problems).toEqual([]);
  });

  test('a closed sprint whose planned end is still to come is among the last closed, by the clock given', async () => {
    const { tracker, queries } = make(
      { sprints: { board: BOARD, closed: 1 } },
      {
        boards: {
          [BOARD]: { sprints: [...usual(), sprint(38, 'closed', { endDate: '2027-01-01T00:00:00.000Z' })] },
        },
      },
    );
    await tracker.listSlices({});
    expect(queries()[0]).toContain('sprint in (38, 42, 43)');
  });
});

describe('sprints of other boards', () => {
  const shared = () => [
    ...usual(),
    sprint(60, 'closed', { completeDate: '2026-11-20T03:00:00.000Z', originBoardId: 31 }),
    sprint(61, 'active', { originBoardId: 31, name: 'Sprint 9' }),
    sprint(62, 'future', { originBoardId: 31 }),
  ];

  test("another board's closed sprint does not push out this board's, and its open ones stay in scope", async () => {
    const { tracker, queries } = make(
      { sprints: { board: BOARD } },
      { boards: { [BOARD]: { sprints: shared() } } },
    );
    const list = await tracker.listSlices({});
    expect(queries()[0]).toBe(`${BASE} AND sprint in (40, 41, 42, 61, 43, 62) ORDER BY key ASC`);
    expect(list.problems).toEqual([]);
  });

  test('check marks the ones that are from another board', async () => {
    const { tracker } = make({ sprints: { board: BOARD } }, { boards: { [BOARD]: { sprints: shared() } } });
    expect((await tracker.scopeNotes())[1]).toBe(
      'Sprints in scope: "Sprint 40" (closed), "Sprint 41" (closed), "Sprint 42" (active), "Sprint 9" (active, from board 31), "Sprint 43" (future), "Sprint 62" (future, from board 31).',
    );
  });

  test('an origin that is not a board id marks nothing', async () => {
    const sprints = [
      sprint(1, 'active', { originBoardId: '31) OR (1 = 1' }),
      sprint(2, 'active', { originBoardId: -4 }),
    ];
    const { tracker } = make({ sprints: { board: BOARD, closed: 0 } }, { boards: { [BOARD]: { sprints } } });
    expect((await tracker.scopeNotes())[1]).toBe(
      'Sprints in scope: "Sprint 1" (active), "Sprint 2" (active).',
    );
  });
});

describe('the line that names the sprints', () => {
  test('long names never push "and N more" past what the CLI keeps of a line', async () => {
    const sprints = Array.from({ length: 45 }, (_, n) =>
      sprint(100 + n, 'future', { name: `Sprint ${100 + n} ${'w'.repeat(300)}`, originBoardId: 987_654_321 }),
    );
    const { tracker } = make({ sprints: { board: BOARD, closed: 0 } }, { boards: { [BOARD]: { sprints } } });
    const [, named] = await tracker.scopeNotes();
    // The CLI cuts a line at 2,000 characters; this one ends well inside that, with its count.
    expect((named ?? '').length).toBeLessThanOrEqual(1_600);
    const [, shown, more] = (named ?? '').match(/^Sprints in scope: (.*) and (\d+) more\.$/) ?? [];
    const count = (shown ?? '').split('), ').length;
    expect(count).toBeGreaterThan(5);
    expect(count + Number(more)).toBe(45);
    expect(shown).toMatch(/^"Sprint 100 w+…" \(future, from board 987654321\), "Sprint 101 /);
  });

  test('a name is quoted, holds no quote of its own, and nothing that cannot be seen', async () => {
    const hidden = '؜­͏​‮⁦﻿\u{e0001}\u{e0041}\u{e007f}᠎ㅤ';
    const sprints = [
      sprint(1, 'active', { name: `Spr${hidden}int "A"  one\u0085two` }),
      sprint(2, 'active', { name: hidden }),
      // Cut inside a pair: the half is dropped, not shown.
      sprint(3, 'active', { name: `${'z'.repeat(59)}\u{1f600}` }),
    ];
    const { tracker } = make(
      { sprints: { board: BOARD, closed: 0 } },
      { boards: { [BOARD]: { name: `Cla${hidden}ims`, sprints } } },
    );
    const [board, named] = await tracker.scopeNotes();
    expect(board).toBe('Scope by sprints: board 12, "Claims" (tracker.scope.sprints).');
    expect(named).toBe(
      `Sprints in scope: "Sprint 'A' one two" (active), sprint 2 (active), "${'z'.repeat(59)}…" (active).`,
    );
  });
});
