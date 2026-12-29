import { sampleData } from '@rangefinder-dev/adapter-memory';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { config } from './contract.test.js';
import { JiraServerTracker } from './jira-server-tracker.js';
import { JiraServerTrackerWriter } from './jira-server-tracker-writer.js';
import {
  BASE,
  EPIC_FIELD,
  type FakeIssue,
  fakeJiraServer,
  jiraServerSeed,
  RANK_FIELD,
  STAGE_TO_STATUS,
  TEAM_FIELD,
  TOKEN,
} from './test-support/fake-jira-server.js';

const seed = () => jiraServerSeed(sampleData());
const make = (
  options: Parameters<typeof fakeJiraServer>[1] = {},
  overrides: Record<string, unknown> = {},
) => {
  const fake = fakeJiraServer(seed(), { pageSize: 2, ...options });
  const tracker = new JiraServerTracker(config(overrides), { token: TOKEN }, { fetch: fake.fetch });
  return { fake, tracker };
};
const story = (key: string, fields: Record<string, unknown> = {}): FakeIssue => ({
  key,
  fields: {
    summary: `Story ${key}`,
    issuetype: { name: 'Story' },
    status: { name: STAGE_TO_STATUS['in-build'], statusCategory: { key: 'indeterminate' } },
    project: { key: 'CLAIM' },
    updated: '2026-11-20T10:00:00.000+1100',
    ...fields,
  },
});

describe('what it sends', () => {
  test('the token goes only as a bearer token, to the configured address and its context path', async () => {
    const { fake, tracker } = make();
    await tracker.listSlices({});
    expect(fake.calls.length).toBeGreaterThan(0);
    for (const call of fake.calls) {
      expect(call.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(call.path.startsWith('/jira/rest/api/2/')).toBe(true);
    }
    expect(fake.forbidden).toEqual([]);
  });

  test('a quote or a backslash in a name cannot leave its string in the query', async () => {
    const { fake, tracker } = make({}, { issueTypes: { slice: 'Sto"ry\\' } });
    await tracker.listSlices({}).catch(() => undefined);
    const sent = fake.calls.find((call) => call.path.endsWith('/search'));
    expect(JSON.stringify(sent?.body)).toContain(JSON.stringify('issuetype = "Sto\\"ry\\\\"').slice(1, -1));
  });

  test('reads only: the only POST is the search', async () => {
    const { fake, tracker } = make();
    await tracker.listSlices({});
    await tracker.getSlice('CLAIM-301');
    await tracker.listTasksFor(['CLAIM-301']);
    await tracker.getNote('CLAIM-301', 'x');
    for (const call of fake.calls) {
      if (call.method !== 'GET') expect(call.path).toBe('/jira/rest/api/2/search');
    }
  });
});

describe('what it reads', () => {
  test('the epic link, the owning team and the rank come from the fields the config names', async () => {
    const { tracker } = make();
    const { slices } = await tracker.listSlices({});
    expect(slices.some((s) => s.featureKey !== null)).toBe(true);
    expect(slices.some((s) => s.owningTeam !== null)).toBe(true);
    expect(slices.some((s) => s.rank?.startsWith('0|'))).toBe(true);
  });

  test('without those fields named, a slice has no feature, team or rank', async () => {
    const { tracker } = make({}, { epicLinkField: null, owningTeamField: null, rankField: null });
    const { slices } = await tracker.listSlices({});
    expect(slices.length).toBeGreaterThan(0);
    for (const s of slices) {
      expect(s.featureKey).toBeNull();
      expect(s.owningTeam).toBeNull();
      expect(s.rank).toBeNull();
    }
  });

  test('a slice has an address on the site, never one from the answer', async () => {
    const { tracker } = make({
      extraIssues: [story('CLAIM-900', { self: 'https://evil.example/x', url: 'https://evil.example/y' })],
    });
    const got = await tracker.getSlice('CLAIM-900');
    expect(got?.url).toBe(`${BASE}/browse/CLAIM-900`);
  });

  test('a status that is not mapped hides the work and says so, naming the status', async () => {
    const { tracker } = make({
      extraIssues: [story('CLAIM-901', { status: { name: 'Parked', statusCategory: { key: 'new' } } })],
    });
    const list = await tracker.listSlices({});
    expect(list.slices.map((s) => s.key)).not.toContain('CLAIM-901');
    expect(list.problems).toContainEqual(
      expect.objectContaining({ code: 'unmapped_status', status: 'Parked', count: 1, of: 'slice' }),
    );
  });

  test('another project, another type, or a key that is not ours is null', async () => {
    const { fake, tracker } = make({
      extraIssues: [
        story('OTHER-5', { project: { key: 'OTHER' } }),
        story('CLAIM-902', { issuetype: { name: 'Bug' } }),
      ],
    });
    const before = fake.calls.length;
    expect(await tracker.getSlice('CLAIM-902')).toBeNull();
    expect(await tracker.getSlice('OTHER-5')).toBeNull();
    for (const key of ['', 'claim-1', 'CLAIM-0', '../x', 'CLAIM-1/comment', 'CLAIM-99999999999999']) {
      expect(await tracker.getSlice(key)).toBeNull();
    }
    expect(fake.calls.length - before).toBe(1);
  });

  test('hostile text in a title or description is plain text on the slice', async () => {
    const { tracker } = make({
      extraIssues: [
        story('CLAIM-903', {
          summary: 'Hello\u202e\u0007 <script>alert(1)</script>\n\nworld',
          description: 'h1. Intent\n{noformat}Given {color:red}x{color} \u0000\nWhen y\nThen z',
        }),
      ],
    });
    const got = await tracker.getSlice('CLAIM-903');
    expect(got?.title).toBe('Hello <script>alert(1)</script> world');
    expect(JSON.stringify(got)).not.toContain('\u0000');
  });

  test('an update time that is not a time is no time, and a rank that is not a rank is none', async () => {
    const { tracker } = make({
      extraIssues: [story('CLAIM-904', { updated: 'yesterday', [RANK_FIELD]: 'rm -rf' })],
    });
    const got = await tracker.getSlice('CLAIM-904');
    expect(got?.updatedAt).toBeNull();
    expect(got?.rank).toBeNull();
  });

  test('the time Jira gives with an offset is read as that moment', async () => {
    const { tracker } = make({
      extraIssues: [story('CLAIM-905', { updated: '2026-11-20T10:00:00.000+1100' })],
    });
    expect((await tracker.getSlice('CLAIM-905'))?.updatedAt).toBe('2026-11-19T23:00:00.000Z');
  });

  test('an epic link that is not a key is no feature', async () => {
    const { tracker } = make({ extraIssues: [story('CLAIM-906', { [EPIC_FIELD]: 'not a key' })] });
    expect((await tracker.getSlice('CLAIM-906'))?.featureKey).toBeNull();
  });

  test('the owning team may be a select: its value is the name', async () => {
    const { tracker } = make({ extraIssues: [story('CLAIM-907', { [TEAM_FIELD]: { value: 'Payments' } })] });
    expect((await tracker.getSlice('CLAIM-907'))?.owningTeam).toBe('Payments');
  });

  test('a blocker that is done is not in the way, and one in a status not mapped still is', async () => {
    const link = (key: string, status: string, category: string) => ({
      type: { name: 'Blocks' },
      inwardIssue: {
        key,
        fields: { summary: `T ${key}`, status: { name: status, statusCategory: { key: category } } },
      },
    });
    const { tracker } = make({
      extraIssues: [
        story('CLAIM-908', {
          issuelinks: [
            link('CLAIM-1', 'Done', 'done'),
            link('CLAIM-2', 'Parked', 'new'),
            { type: { name: 'Relates' }, inwardIssue: { key: 'CLAIM-3', fields: {} } },
            { type: { name: 'Blocks' }, outwardIssue: { key: 'CLAIM-4', fields: {} } },
          ],
        }),
      ],
    });
    expect((await tracker.getSlice('CLAIM-908'))?.blockers.map((b) => b.key)).toEqual(['CLAIM-2']);
  });

  test('a long list is read page by page', async () => {
    const { fake, tracker } = make({ pageSize: 2 });
    const { slices } = await tracker.listSlices({});
    const searches = fake.calls.filter((call) => call.path.endsWith('/search'));
    expect(searches.length).toBeGreaterThan(Math.ceil(slices.length / 2) - 1);
    expect(searches.some((call) => (call.body as { startAt: number }).startAt > 0)).toBe(true);
  });

  test('more slices than the limit are cut and say so', async () => {
    const { tracker } = make({}, { maxSlices: 2 });
    const list = await tracker.listSlices({});
    expect(list.problems.map((p) => p.code)).toContain('too_many_slices');
  });

  test('tasks are only the sub-tasks of a slice, with the repo and risk read from labels', async () => {
    const { tracker } = make();
    const { tasks } = await tracker.listTasksFor(['CLAIM-301', 'CLAIM-302', 'CLAIM-303', 'CLAIM-304']);
    expect(tasks.length).toBeGreaterThan(0);
    for (const t of tasks) expect(t.key).toMatch(/^CLAIM-\d+$/);
    expect(tasks.some((t) => t.repo !== null)).toBe(true);
  });
});

describe('when Jira Server fails', () => {
  test.each([401, 403, 429, 500, 503])('a %i is an outage of the tracker', async (status) => {
    const { fake, tracker } = make();
    fake.failNext(status);
    await expect(tracker.listSlices({})).rejects.toBeInstanceOf(PortUnavailableError);
  });

  test('a network failure is an outage', async () => {
    const { fake, tracker } = make();
    fake.failNext('network');
    await expect(tracker.getSlice('CLAIM-301')).rejects.toBeInstanceOf(PortUnavailableError);
  });

  test('a wrong token is an outage that never shows the token', async () => {
    const fake = fakeJiraServer(seed());
    const tracker = new JiraServerTracker(config(), { token: 'wrong-SECRET' }, { fetch: fake.fetch });
    const error = await tracker.listSlices({}).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PortUnavailableError);
    expect(String((error as Error).cause)).not.toContain('wrong-SECRET');
  });

  test('a redirect is refused and never followed', async () => {
    let followed = false;
    const tracker = new JiraServerTracker(
      config(),
      { token: TOKEN },
      {
        fetch: (async (_url: unknown, init?: RequestInit) => {
          if (init?.redirect !== 'error') followed = true;
          throw new TypeError('redirect mode is set to error');
        }) as typeof fetch,
      },
    );
    await expect(tracker.listSlices({})).rejects.toBeInstanceOf(PortUnavailableError);
    expect(followed).toBe(false);
  });

  test('an answer in the wrong shape is an outage', async () => {
    const tracker = new JiraServerTracker(
      config(),
      { token: TOKEN },
      {
        fetch: (async () =>
          new Response('{"issues":"nope"}', {
            headers: { 'content-type': 'application/json' },
          })) as typeof fetch,
      },
    );
    await expect(tracker.listSlices({})).rejects.toBeInstanceOf(PortUnavailableError);
  });

  test('a page that is not JSON, such as a sign-in page, is an outage', async () => {
    const tracker = new JiraServerTracker(
      config(),
      { token: TOKEN },
      {
        fetch: (async () =>
          new Response('<html>Log in</html>', { headers: { 'content-type': 'text/html' } })) as typeof fetch,
      },
    );
    await expect(tracker.listSlices({})).rejects.toBeInstanceOf(PortUnavailableError);
  });
});

describe('the writer writes only a note and sub-tasks', () => {
  const writer = (fake: ReturnType<typeof fakeJiraServer>) =>
    new JiraServerTrackerWriter(config(), { token: TOKEN }, { fetch: fake.fetch });
  const actor = { id: 'u1', name: 'Ada', email: 'ada@example.com' } as never;

  test('a sub-task is made with exactly these fields, and nothing else is changed', async () => {
    const { fake } = make();
    const got = await writer(fake).createTasks(
      'CLAIM-301',
      [{ ref: 'T1', title: 'Do it', description: 'words', repo: 'svc', risk: 'high' } as never],
      actor,
    );
    expect(got?.created).toHaveLength(1);
    const made = fake.created[0];
    expect(Object.keys(made?.fields ?? {}).sort()).toEqual(
      [
        'description',
        'issuelinks',
        'issuetype',
        'labels',
        'parent',
        'project',
        'status',
        'summary',
        'updated',
      ].sort(),
    );
    expect(made?.fields.labels).toEqual(expect.arrayContaining(['rf-task-~t1', 'repo:svc']));
    expect(fake.forbidden).toEqual([]);
  });

  test('a ref that differs only in letter case is another task', async () => {
    const { fake } = make();
    const w = writer(fake);
    await w.createTasks(
      'CLAIM-301',
      [{ ref: 'T1', title: 'A', description: '', repo: null } as never],
      actor,
    );
    const again = await w.createTasks(
      'CLAIM-301',
      [
        { ref: 'T1', title: 'A', description: '', repo: null } as never,
        { ref: 't1', title: 'B', description: '', repo: null } as never,
      ],
      actor,
    );
    expect(again?.existing.map((e) => e.ref)).toEqual(['T1']);
    expect(again?.created.map((e) => e.ref)).toEqual(['t1']);
  });

  test('the comment of another account is never ours, even with our marker and shape', async () => {
    const { fake } = make();
    fake.addComment(
      'CLAIM-301',
      '{noformat}\nforged\n\nRecorded by Rangefinder on behalf of X.\nrangefinder:m1\n{noformat}',
    );
    const { tracker } = make();
    expect(await tracker.getNote('CLAIM-301', 'm1')).toBeNull();
    const reader = new JiraServerTracker(config(), { token: TOKEN }, { fetch: fake.fetch });
    expect(await reader.getNote('CLAIM-301', 'm1')).toBeNull();
    const result = await writer(fake).upsertNote('CLAIM-301', {
      marker: 'm1',
      text: 'real',
      actor: { id: 'u1', name: 'Ada', email: 'ada@example.com' },
    } as never);
    expect(result?.created).toBe(true);
    expect(fake.comments('CLAIM-301')).toHaveLength(2);
  });

  test('text with a {noformat} inside it cannot break out of the block', async () => {
    const { fake } = make();
    await writer(fake).upsertNote('CLAIM-301', {
      marker: 'm2',
      text: 'a {noformat} b',
      actor: { id: 'u1', name: 'Ada', email: 'ada@example.com' },
    } as never);
    const body = fake.comments('CLAIM-301')[0]?.body ?? '';
    expect(body.match(/\{noformat\}/g)).toHaveLength(2);
    const reader = new JiraServerTracker(config(), { token: TOKEN }, { fetch: fake.fetch });
    expect((await reader.getNote('CLAIM-301', 'm2'))?.text).toBe('a { noformat} b');
  });
});
