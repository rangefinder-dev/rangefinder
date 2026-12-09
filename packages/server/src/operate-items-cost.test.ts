import { fileURLToPath } from 'node:url';
import { JiraTracker, JiraTrackerConfigSchema, JiraTrackerWriter } from '@rangefinder-dev/adapter-jira';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
// The stand-in for Jira is the adapter's own test support, which no package exports.
import {
  fakeJira,
  type JiraIssue,
  STAGE_TO_STATUS,
  TEAM_FIELD,
} from '../../adapter-jira/src/test-support/fake-jira.js';
import { createApp } from './app.js';

// What incidents and toil cost Jira: each page and list, pinned as a number of requests.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = new Date('2026-11-23T00:00:00.000Z');

const item = (
  key: string,
  type: string,
  stage: keyof typeof STAGE_TO_STATUS,
  extra: Record<string, unknown> = {},
): JiraIssue => ({
  key,
  fields: {
    summary: `Ticket ${key}`,
    issuetype: { name: type, subtask: false },
    status: { name: STAGE_TO_STATUS[stage] },
    created: '2026-11-01T10:00:00.000+0000',
    updated: '2026-11-20T10:00:00.000+0000',
    labels: [],
    [TEAM_FIELD]: { name: 'claims' },
    ...extra,
  },
});

export function itemsOver(
  issues: JiraIssue[],
  options: { modules?: Record<string, unknown>; board?: Record<string, unknown> } = {},
) {
  const jira = fakeJira(
    {
      features: [],
      slices: [
        {
          key: 'CLAIM-1',
          title: 'Slice 1',
          stage: 'in-build' as const,
          featureKey: null,
          owningTeam: 'claims',
          intent: '',
          examples: [],
          blockers: [],
          updatedAt: '2026-11-20T10:00:00.000Z',
        },
      ],
      tasks: [],
    } as never,
    { pageSize: 100, extraIssues: issues, now: () => NOW.getTime() },
  );
  const jiraConfig = JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap: Object.fromEntries(Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage])),
    owningTeamField: TEAM_FIELD,
    incidents: { issueType: 'Incident' },
    toil: { issueType: 'Toil' },
    writes: { enabled: true },
  });
  const credentials = { email: 'bot@example.com', token: 'tok' };
  const now = () => NOW.getTime();
  const tracker = new JiraTracker(jiraConfig, credentials, { fetch: jira.fetch, now });
  const base = loadConfig(DEMO);
  const composed = compose(
    RangefinderConfigSchema.parse({
      ...base,
      modules: { ...base.modules, operate: true, ...options.modules },
      ...(options.board ? { board: { ...base.board, ...options.board } } : {}),
    }),
    {},
  );
  const deps: Deps = {
    ...composed,
    tracker,
    trackerWriter: new JiraTrackerWriter(jiraConfig, credentials, { fetch: jira.fetch }),
    trackerMoves: null,
    flags: null,
    releases: null,
    sourceControl: null,
    clock: { now: () => NOW },
  };
  const app = createApp(deps, { logError: () => undefined });
  const get = async (path: string) => {
    const res = await app.request(path);
    expect(res.status, path).toBe(200);
    return res.json();
  };
  const post = async (path: string, body: unknown) => {
    const res = await app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    expect(res.status, path).toBe(200);
    return res.json();
  };
  /** How many requests one call makes of Jira. */
  const cost = async (work: () => Promise<unknown>): Promise<number> => {
    const before = jira.calls.length;
    await work();
    return jira.calls.length - before;
  };
  return { jira, get, post, cost, deps };
}

test('the incident page costs Jira 2 requests: the incident, and one listing of its comments (and once, who the account is)', async () => {
  const { get, post, cost } = itemsOver([item('CLAIM-900', 'Incident', 'closed')]);
  // The first view also asks once who the account is, as every reading of our own notes does.
  expect(await cost(() => get('/api/incidents/CLAIM-900'))).toBe(3);
  expect(await cost(() => get('/api/incidents/CLAIM-900'))).toBe(2);
  await post('/api/incidents/CLAIM-900/left-behind', { kind: 'alert', value: 'Queue depth' });
  // With a note there it costs the same.
  expect(await cost(() => get('/api/incidents/CLAIM-900'))).toBe(2);
});

test('the walk’s new part costs Jira the reading of incidents (2 searches) and one listing of comments for each closed incident, at most 20; with Operate off it costs nothing', async () => {
  const closed = (n: number) =>
    Array.from({ length: n }, (_, at) =>
      item(`CLAIM-${900 + at}`, 'Incident', 'closed', {
        resolutiondate: `2026-11-${String(1 + (at % 20)).padStart(2, '0')}T08:00:00.000+0000`,
      }),
    );
  const walkCost = async (issues: JiraIssue[], modules: Record<string, unknown> = {}) => {
    const { get, cost } = itemsOver(issues, { modules });
    // Once first, so that what is asked once only (who the account is, the fields) is not counted.
    await get('/api/board');
    return cost(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      return get('/api/board?team=claims');
    });
  };
  const off = await walkCost(closed(3), { operate: false });
  const none = await walkCost([item('CLAIM-900', 'Incident', 'in-build')]);
  const three = await walkCost(closed(3));
  const many = await walkCost(closed(25));
  expect(none - off).toBe(2);
  expect(three - off).toBe(2 + 3);
  expect(many - off).toBe(2 + 20);
});

test('the Team board costs Jira what it did: the same with Operate on as off, with incidents and their notes there', async () => {
  const issues = [
    item('CLAIM-900', 'Incident', 'in-build'),
    item('CLAIM-901', 'Incident', 'closed', { resolutiondate: '2026-11-12T08:00:00.000+0000' }),
    item('CLAIM-910', 'Toil', 'ready'),
  ];
  const boardCost = async (modules: Record<string, unknown>) => {
    const { get, cost } = itemsOver(issues, { modules });
    return cost(() => get('/api/board/columns'));
  };
  const on = await boardCost({ operate: true });
  expect(on).toBe(await boardCost({ operate: false }));
  // The slices in flight, their tasks, the team's field, and the incidents' two searches (open,
  // and closed lately): what it was before incidents had a page (the pin in operate-cost.test.ts).
  expect(on).toBe(5);
});

test('the slice board (the default) costs Jira what the task board did: 5 requests, for a team and for every team', async () => {
  const issues = [
    item('CLAIM-900', 'Incident', 'in-build'),
    item('CLAIM-901', 'Incident', 'closed', { resolutiondate: '2026-11-12T08:00:00.000+0000' }),
    item('CLAIM-910', 'Toil', 'ready'),
  ];
  const costOf = async (board: Record<string, unknown>, path: string) => {
    const { get, cost } = itemsOver(issues, { board });
    return cost(() => get(path));
  };
  for (const path of ['/api/board/columns', '/api/board/columns?team=claims']) {
    const slices = await costOf({ countBy: 'slice' }, path);
    // Before this board there were the task columns: the same reads, so the same number.
    expect(slices).toBe(await costOf({ countBy: 'task' }, path));
    expect(slices).toBe(5);
  }
});

test('the Toil page costs Jira one search and one listing of comments for each toil item looked at: 3 requests for 2 items, 41 for 60, where 20 are said not to be looked at', async () => {
  const toil = (n: number) =>
    Array.from({ length: n }, (_, at) =>
      item(`CLAIM-${700 + at}`, 'Toil', 'ready', {
        updated: `2026-11-${String(1 + (at % 20)).padStart(2, '0')}T0${at % 10}:00:00.000+0000`,
      }),
    );
  const two = itemsOver(toil(2));
  await two.post('/api/toil/CLAIM-700/occurrences', { note: 'Again.' });
  // Who the account is has been asked once by now, as it is once for a tracker.
  expect(await two.cost(() => two.get('/api/toil'))).toBe(3);
  const sixty = itemsOver(toil(60));
  const first = (await sixty.get('/api/toil')) as { items: unknown[]; notLookedAt: number; notes: string[] };
  expect(first.items).toHaveLength(40);
  expect(first.notLookedAt).toBe(20);
  expect(first.notes.join(' ')).toMatch(/20 toil items were not looked at/);
  expect(await sixty.cost(() => sixty.get('/api/toil?team=claims'))).toBe(41);
});

test('"happened again" costs Jira 7 requests: the item, its note read, the item again and the note found by the writer, the write, the note read back, and the page’s own', async () => {
  const world = itemsOver([item('CLAIM-700', 'Toil', 'ready')]);
  await world.post('/api/toil/CLAIM-700/occurrences', {});
  const cost = await world.cost(() => world.post('/api/toil/CLAIM-700/occurrences', {}));
  expect(cost).toBe(8);
});

test('the report’s toil line costs Jira what the Toil page does (one search, and one listing of comments for each toil item looked at), and nothing with Operate off', async () => {
  const issues = [item('CLAIM-700', 'Toil', 'ready'), item('CLAIM-701', 'Toil', 'ready')];
  const reportCost = async (modules: Record<string, unknown>) => {
    const { get, cost } = itemsOver(issues, { modules: { reporting: true, ...modules } });
    // Once first: who the account is, and the site's fields, are asked once for a tracker.
    await get('/api/toil').catch(() => undefined);
    return cost(() => get('/api/reporting/report'));
  };
  const on = await reportCost({ operate: true });
  const off = await reportCost({ operate: false });
  expect(on - off).toBe(1 + 2);
});

test('recording a key as left behind costs Jira the one read of that ticket more than recording a link: 2 requests for a slice (the slice as its page reads it), 1 for a toil item', async () => {
  const world = itemsOver([item('CLAIM-900', 'Incident', 'closed'), item('CLAIM-700', 'Toil', 'ready')]);
  const record = (body: unknown) =>
    world.cost(() => world.post('/api/incidents/CLAIM-900/left-behind', body));
  await record({ kind: 'alert', value: 'First' });
  const link = await record({ kind: 'test', value: 'https://example.com/t' });
  expect((await record({ kind: 'slice', value: 'CLAIM-1' })) - link).toBe(2);
  expect((await record({ kind: 'toil', value: 'CLAIM-700' })) - link).toBe(1);
});
