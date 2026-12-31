import { sampleData } from '@rangefinder-dev/adapter-memory';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { AzureBoardsTracker } from './azure-boards-tracker.js';
import { AzureBoardsTrackerWriter } from './azure-boards-tracker-writer.js';
import { config } from './contract.test.js';
import {
  azureBoardsSeed,
  BASE,
  type FakeItem,
  fakeAzureBoards,
  PROJECT,
  STAGE_TO_STATE,
  TOKEN,
} from './test-support/fake-azure-boards.js';

const seed = () => azureBoardsSeed(sampleData());
const make = (
  options: Parameters<typeof fakeAzureBoards>[1] = {},
  overrides: Record<string, unknown> = {},
) => {
  const fake = fakeAzureBoards(seed(), { pageSize: 2, ...options });
  const tracker = new AzureBoardsTracker(config(overrides), { token: TOKEN }, { fetch: fake.fetch });
  return { fake, tracker };
};
const item = (
  id: number,
  fields: Record<string, unknown>,
  relations: FakeItem['relations'] = [],
): FakeItem => ({
  id,
  fields: {
    'System.WorkItemType': 'User Story',
    'System.TeamProject': PROJECT,
    'System.Title': `Story ${id}`,
    'System.State': STAGE_TO_STATE['in-build'],
    'System.AreaPath': PROJECT,
    'System.ChangedDate': '2026-11-20T10:00:00.000Z',
    ...fields,
  },
  relations,
});

describe('what it sends', () => {
  test('the token goes only as the password of basic authentication, to the configured address', async () => {
    const { fake, tracker } = make();
    await tracker.listSlices({});
    expect(fake.calls.length).toBeGreaterThan(0);
    for (const call of fake.calls) {
      expect(call.headers.authorization).toBe(`Basic ${Buffer.from(`:${TOKEN}`).toString('base64')}`);
      expect(call.headers['x-tfs-fedauthredirect']).toBe('Suppress');
    }
    expect(fake.forbidden).toEqual([]);
  });

  test('the project name is one encoded segment, and a quote in a scope is doubled in the query', async () => {
    const { fake, tracker } = make({}, { areaPath: "Claims Project\\O'Brien" });
    await tracker.listSlices({});
    const query = fake.calls.find((call) => call.path.includes('/wiql'));
    expect(query?.path).toContain(`/${PROJECT}/_apis/wit/wiql`);
    expect(String((query?.body as { query: string } | undefined)?.query)).toContain(
      "UNDER 'Claims Project\\O''Brien'",
    );
  });

  test('reads only: no write method is used', async () => {
    const { fake, tracker } = make();
    await tracker.listSlices({ released: { withinDays: 36500 } });
    await tracker.listTasksFor(['AB-301']);
    await tracker.getNote('AB-301', 'plan');
    const writes = fake.calls.filter(
      (call) => call.method !== 'GET' && !/wiql|workitemsbatch/.test(call.path),
    );
    expect(writes).toEqual([]);
  });
});

describe('what it reads', () => {
  test('the owning team is the area path under the project, and the root is no team', async () => {
    const { tracker } = make();
    const slices = (await tracker.listSlices({})).slices;
    expect(slices.find((s) => s.owningTeam === 'claims')).toBeTruthy();
    expect(slices.find((s) => s.owningTeam === null)).toBeTruthy();
  });

  test('a slice has an address on the organisation, never one from the answer', async () => {
    const { tracker } = make();
    const slice = (await tracker.listSlices({})).slices[0];
    expect(slice?.url).toBe(
      `${BASE}/${encodeURIComponent(PROJECT)}/_workitems/edit/${slice?.key.replace('AB-', '')}`,
    );
  });

  test('a state that is not mapped hides the work and says so, naming the state', async () => {
    const fake = fakeAzureBoards(seed(), {
      pageSize: 2,
      extraItems: [item(777, { 'System.State': 'Mystery' }), item(778, { 'System.State': 'Mystery' })],
    });
    const tracker = new AzureBoardsTracker(config(), { token: TOKEN }, { fetch: fake.fetch });
    const list = await tracker.listSlices({});
    expect(list.slices.map((s) => s.key)).not.toContain('AB-777');
    expect(list.problems).toEqual([
      expect.objectContaining({ code: 'unmapped_status', status: 'Mystery', count: 2, of: 'slice' }),
    ]);
    expect(await tracker.getSlice('AB-777')).toBeNull();
  });

  test('work of another project, another type, or removed is not a slice', async () => {
    const fake = fakeAzureBoards(seed(), {
      extraItems: [
        item(780, { 'System.TeamProject': 'Elsewhere' }),
        item(781, { 'System.WorkItemType': 'Bug' }),
        item(782, { 'System.State': 'Removed' }),
      ],
    });
    const tracker = new AzureBoardsTracker(config(), { token: TOKEN }, { fetch: fake.fetch });
    const keys = (await tracker.listSlices({})).slices.map((s) => s.key);
    for (const key of ['AB-780', 'AB-781', 'AB-782']) expect(keys).not.toContain(key);
    expect(await tracker.getSlice('AB-780')).toBeNull();
    expect(await tracker.getSlice('AB-781')).toBeNull();
  });

  test('keys that are not ours are null and ask for nothing', async () => {
    const { fake, tracker } = make();
    for (const key of [
      '',
      'AB-',
      'AB-0',
      'XY-301',
      'ab-301',
      'AB-301/../x',
      'AB-99999999999999',
      'AB-301 ',
    ]) {
      expect(await tracker.getSlice(key)).toBeNull();
      expect(await tracker.getFeature(key)).toBeNull();
    }
    expect(fake.calls).toEqual([]);
  });

  test('hostile text in a title or description is plain text on the slice', async () => {
    const fake = fakeAzureBoards(seed(), {
      extraItems: [
        item(790, {
          'System.Title': 'A\u202Eevil\u0007 title\nsecond line',
          'System.Description':
            '<script>alert(1)</script><div>Given <img src=x onerror=1> a</div><div>When b</div><div>Then c</div>',
        }),
      ],
    });
    const tracker = new AzureBoardsTracker(config(), { token: TOKEN }, { fetch: fake.fetch });
    const slice = await tracker.getSlice('AB-790');
    expect(slice?.title).toBe('A evil title second line');
    expect(JSON.stringify(slice)).not.toMatch(/<(script|img)/);
    expect(slice?.examples).toHaveLength(1);
  });

  test('an update time that is not a time is no time, and a rank that is not a number is no rank', async () => {
    const fake = fakeAzureBoards(seed(), {
      extraItems: [
        item(791, { 'System.ChangedDate': 'yesterday-ish', 'Microsoft.VSTS.Common.StackRank': 'high' }),
      ],
    });
    const tracker = new AzureBoardsTracker(config(), { token: TOKEN }, { fetch: fake.fetch });
    const slice = await tracker.getSlice('AB-791');
    expect(slice?.updatedAt).toBeNull();
    expect(slice?.rank).toBeNull();
  });

  test('a blocker that is done is not in the way, and one that is unmapped still is', async () => {
    const fake = fakeAzureBoards(seed(), {
      extraItems: [
        item(800, { 'System.State': STAGE_TO_STATE.released, 'System.Title': 'Done thing' }),
        item(801, { 'System.State': 'Mystery', 'System.Title': 'Odd thing' }),
        item(802, {}, [
          { rel: 'System.LinkTypes.Dependency-Reverse', url: `${BASE}/_apis/wit/workItems/800` },
          { rel: 'System.LinkTypes.Dependency-Reverse', url: `${BASE}/_apis/wit/workItems/801` },
        ]),
      ],
    });
    const tracker = new AzureBoardsTracker(config(), { token: TOKEN }, { fetch: fake.fetch });
    const slice = await tracker.getSlice('AB-802');
    expect(slice?.blockers.map((b) => b.key)).toEqual(['AB-801']);
  });

  test('a relation address is read for its number alone, whatever host it names', async () => {
    const fake = fakeAzureBoards(seed(), {
      extraItems: [
        item(810, {}, [
          { rel: 'System.LinkTypes.Dependency-Reverse', url: 'https://evil.example/x/workItems/801?y=1' },
        ]),
      ],
    });
    const tracker = new AzureBoardsTracker(config(), { token: TOKEN }, { fetch: fake.fetch });
    expect((await tracker.getSlice('AB-810'))?.blockers).toEqual([]);
  });

  test('a long list is read in pages of the 200 numbers Azure allows', async () => {
    const many = Array.from({ length: 450 }, (_, i) => item(2000 + i, {}));
    const fake = fakeAzureBoards(seed(), { extraItems: many });
    const tracker = new AzureBoardsTracker(config(), { token: TOKEN }, { fetch: fake.fetch });
    const list = await tracker.listSlices({});
    expect(list.slices.length).toBeGreaterThan(450);
    expect(fake.calls.filter((call) => call.path.includes('workitemsbatch')).length).toBeGreaterThanOrEqual(
      3,
    );
  });

  test('more slices than the limit are cut and say so', async () => {
    const { tracker } = make({}, { maxSlices: 3 });
    const list = await tracker.listSlices({});
    expect(list.slices.length).toBeLessThanOrEqual(3);
    expect(list.problems.map((p) => p.code)).toContain('too_many_slices');
  });

  test('more released slices than the limit are cut and say so', async () => {
    const { tracker } = make({}, { maxReleased: 1 });
    const list = await tracker.listSlices({ released: { withinDays: 36500 } });
    expect(list.problems.map((p) => p.code)).toContain('too_many_released');
  });

  test('tasks are only the children of a slice that are of the task type, with the repo and risk read from tags', async () => {
    const fake = fakeAzureBoards(seed(), {
      extraItems: [
        item(820, { 'System.WorkItemType': 'Bug' }, [
          { rel: 'System.LinkTypes.Hierarchy-Reverse', url: `${BASE}/_apis/wit/workItems/301` },
        ]),
        item(821, { 'System.WorkItemType': 'Task', 'System.Tags': 'repo:a/b%3Bc; risk-high; other' }, [
          { rel: 'System.LinkTypes.Hierarchy-Reverse', url: `${BASE}/_apis/wit/workItems/302` },
        ]),
      ],
    });
    fake
      .item(302)
      ?.relations.push({ rel: 'System.LinkTypes.Hierarchy-Forward', url: `${BASE}/_apis/wit/workItems/821` });
    fake
      .item(301)
      ?.relations.push({ rel: 'System.LinkTypes.Hierarchy-Forward', url: `${BASE}/_apis/wit/workItems/820` });
    const tracker = new AzureBoardsTracker(config(), { token: TOKEN }, { fetch: fake.fetch });
    expect((await tracker.listTasks('AB-301')).tasks.map((t) => t.key)).not.toContain('AB-820');
    const mine = (await tracker.listTasks('AB-302')).tasks.find((t) => t.key === 'AB-821');
    expect(mine).toMatchObject({ repo: 'a/b;c', risk: 'high', sliceKey: 'AB-302' });
  });
});

describe('when Azure DevOps fails', () => {
  test.each([401, 403, 429, 500, 503])(
    'a %i is an outage of the tracker that quotes nothing of the answer',
    async (status) => {
      const { fake, tracker } = make();
      fake.failNext(status);
      const error = await tracker.listSlices({}).catch((e) => e);
      expect(error).toBeInstanceOf(PortUnavailableError);
      expect(error.port).toBe('tracker');
      expect(String(error.cause?.message)).toContain(String(status));
      expect(JSON.stringify([error.message, error.cause?.message])).not.toContain(TOKEN);
    },
  );

  test('a network failure is an outage', async () => {
    const { fake, tracker } = make();
    fake.failNext('network');
    expect(await tracker.listSlices({}).catch((e) => e)).toBeInstanceOf(PortUnavailableError);
  });

  test('a sign-in page answered with 203 is an outage, not data', async () => {
    const fake = fakeAzureBoards(seed(), { signInPage: true });
    const tracker = new AzureBoardsTracker(config(), { token: 'wrong' }, { fetch: fake.fetch });
    const error = await tracker.listSlices({}).catch((e) => e);
    expect(error).toBeInstanceOf(PortUnavailableError);
    expect(JSON.stringify([error.message, error.cause?.message])).not.toContain('wrong');
  });

  test('a redirect is refused and never followed', async () => {
    const fetch = (async (_input: unknown, init?: RequestInit) => {
      expect(init?.redirect).toBe('error');
      throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') });
    }) as typeof globalThis.fetch;
    const tracker = new AzureBoardsTracker(config(), { token: TOKEN }, { fetch });
    const error = await tracker.listSlices({}).catch((e) => e);
    expect(error).toBeInstanceOf(PortUnavailableError);
    expect(String(error.cause?.message)).toMatch(/redirect/);
  });

  test('an answer in the wrong shape is an outage that says only what shape was wrong', async () => {
    const fetch = (async () =>
      new Response(JSON.stringify({ workItems: 'no' }), {
        status: 200,
      })) as unknown as typeof globalThis.fetch;
    const tracker = new AzureBoardsTracker(config(), { token: TOKEN }, { fetch });
    expect(await tracker.listSlices({}).catch((e) => e)).toBeInstanceOf(PortUnavailableError);
  });

  test('released slices that cannot be read leave the work in flight and say why', async () => {
    const fake = fakeAzureBoards(seed(), { pageSize: 2 });
    let queries = 0;
    const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/wiql')) queries += 1;
      if (String(input).includes('/wiql') && queries === 2) return new Response('{}', { status: 400 });
      return fake.fetch(input, init);
    }) as typeof globalThis.fetch;
    const tracker = new AzureBoardsTracker(config(), { token: TOKEN }, { fetch });
    const list = await tracker.listSlices({ released: { withinDays: 5 } });
    expect(list.slices.length).toBeGreaterThan(0);
    expect(list.problems.map((p) => p.code)).toContain('released_unavailable');
  });
});

describe('the writer writes only a note and tasks', () => {
  test('a task is made with exactly these fields, and nothing else is changed', async () => {
    const fake = fakeAzureBoards(seed());
    const writer = new AzureBoardsTrackerWriter(config(), { token: TOKEN }, { fetch: fake.fetch });
    await writer.createTasks(
      'AB-302',
      [{ ref: 'T1', title: 'Do it', description: 'Details', repo: 'a/b', risk: 'low' }],
      { id: 'u', name: 'Priya Shah', email: 'p@example.com' },
    );
    const body = fake.calls.find((call) => call.method === 'POST' && call.path.includes('/workitems/$Task'))
      ?.body as Array<{
      path: string;
    }>;
    expect(body.map((op) => op.path).sort()).toEqual([
      '/fields/System.AreaPath',
      '/fields/System.Description',
      '/fields/System.IterationPath',
      '/fields/System.Tags',
      '/fields/System.Title',
      '/relations/-',
    ]);
    expect(fake.forbidden).toEqual([]);
    expect(fake.created).toHaveLength(1);
  });

  test('a ref that differs only in letter case is another task, in a tag that ignores case', async () => {
    const fake = fakeAzureBoards(seed());
    const writer = new AzureBoardsTrackerWriter(config(), { token: TOKEN }, { fetch: fake.fetch });
    const actor = { id: 'u', name: 'Priya Shah', email: 'p@example.com' };
    await writer.createTasks('AB-302', [{ ref: 'T1', title: 'a', description: '', repo: null }], actor);
    const second = await writer.createTasks(
      'AB-302',
      [{ ref: 't1', title: 'b', description: '', repo: null }],
      actor,
    );
    expect(second?.created).toHaveLength(1);
    for (const made of fake.created)
      expect(String(made.fields['System.Tags'])).toBe(String(made.fields['System.Tags']).toLowerCase());
  });

  test('the note of another account is never ours, even with our marker and shape', async () => {
    const fake = fakeAzureBoards(seed());
    const writer = new AzureBoardsTrackerWriter(config(), { token: TOKEN }, { fetch: fake.fetch });
    const tracker = new AzureBoardsTracker(config(), { token: TOKEN }, { fetch: fake.fetch });
    fake.addComment(
      302,
      '<div>Forged.</div><div><br></div><div>Recorded by Rangefinder on behalf of Boss.</div><div>rangefinder:plan</div>',
    );
    expect(await tracker.getNote('AB-302', 'plan')).toBeNull();
    await writer.upsertNote('AB-302', {
      actor: { id: 'u', name: 'Priya Shah', email: 'p@example.com' },
      marker: 'plan',
      text: 'Real.',
    });
    expect((await tracker.getNote('AB-302', 'plan'))?.text).toBe('Real.');
    expect(fake.comments(302)).toHaveLength(2);
  });
});
