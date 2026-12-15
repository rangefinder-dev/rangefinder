import { sampleData } from '@rangefinder-dev/adapter-memory';
import {
  AuthoringRefusedError,
  MAX_AUTHORED_TITLE_CHARS,
  type PersonCredential,
  PortUnavailableError,
} from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { JiraConfigError, JiraTrackerConfigSchema } from './config.js';
import { JiraAuthoring, jiraAuthoringOf } from './jira-authoring.js';
import { JiraTracker } from './jira-tracker.js';
import { apiTokenCredential } from './person-credential.js';
import {
  type FakeAccount,
  type FakeJiraOptions,
  fakeJira,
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
    moves: { enabled: true },
    authoring: { enabled: true },
    ...overrides,
  });

const ADA_TOKEN = 'MARKER-ada-token-55e1';
const BOB_TOKEN = 'MARKER-bob-token-90aa';
const BOT_TOKEN = 'MARKER-shared-token-1c1c';
const accounts: Record<string, FakeAccount> = {
  [`ada@example.com:${ADA_TOKEN}`]: {
    accountId: 'acc-ada',
    displayName: 'Ada',
    emailAddress: 'ada@example.com',
  },
  [`bob@example.com:${BOB_TOKEN}`]: {
    accountId: 'acc-bob',
    displayName: 'Bob',
    emailAddress: 'bob@example.com',
    readOnly: true,
  },
  [`bot@example.com:${BOT_TOKEN}`]: { accountId: 'acc-bot', displayName: 'Bot' },
};
const ada = apiTokenCredential('ada@example.com', ADA_TOKEN);
const bob = apiTokenCredential('bob@example.com', BOB_TOKEN);
const actor = { id: 'u1', name: 'Ada Lovelace', email: 'ada@example.com', role: 'member' } as never;

const FEATURE = 'CLAIM-101';
const SLICE = 'CLAIM-301';

function make(options: FakeJiraOptions = {}, overrides: Record<string, unknown> = {}) {
  const fake = fakeJira(singleProjectSeed(sampleData()), { accounts, ...options });
  // The feature has an owning team of its own, set in Jira.
  const feature = fake.issue(FEATURE);
  if (feature) feature.fields[TEAM_FIELD] = { id: 'team-7', name: 'Payments' };
  const tracker = new JiraTracker(
    config(overrides),
    { email: 'bot@example.com', token: BOT_TOKEN },
    { fetch: fake.fetch },
  );
  const authoring = new JiraAuthoring(config(overrides), { fetch: fake.fetch, names: () => tracker.names() });
  const writes = () => fake.calls.filter((c) => c.method !== 'GET');
  return { fake, authoring, writes };
}

const fieldsOf = (call: { body?: unknown } | undefined): Record<string, unknown> =>
  ((call?.body ?? {}) as { fields?: Record<string, unknown> }).fields ?? {};

async function refusal(work: Promise<unknown>): Promise<AuthoringRefusedError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof AuthoringRefusedError) return error;
    throw error;
  }
  throw new Error('was not refused');
}

describe('switched off', () => {
  test('the flag is off by default, and the object is absent', () => {
    expect(config({ authoring: undefined }).authoring).toBeUndefined();
    expect(config({ authoring: {} }).authoring).toEqual({ enabled: false });
    const names = async () => {
      throw new Error('not asked');
    };
    for (const authoring of [undefined, { enabled: false }]) {
      expect(jiraAuthoringOf(config({ authoring }), { names })).toBeNull();
      expect(() => new JiraAuthoring(config({ authoring }), { names })).toThrow(JiraConfigError);
    }
    expect(jiraAuthoringOf(config(), { names })).toBeInstanceOf(JiraAuthoring);
  });

  test('it needs moves on, because it writes with the same per-person connection', () => {
    const names = async () => {
      throw new Error('not asked');
    };
    expect(() => new JiraAuthoring(config({ moves: undefined }), { names })).toThrow(JiraConfigError);
  });
});

describe('titles are checked before any request', () => {
  test.each([
    ['', 'title_empty'],
    ['   \t ', 'title_empty'],
    ['x'.repeat(MAX_AUTHORED_TITLE_CHARS + 1), 'title_too_long'],
    ['two\nlines', 'title_not_one_line'],
  ])('%j is refused as %s with no request at all', async (title, code) => {
    const { fake, authoring } = make();
    expect((await refusal(authoring.createFeature({ actor, as: ada, title }))).code).toBe(code);
    expect(
      (await refusal(authoring.createSlice({ actor, as: ada, featureKey: FEATURE, title, outcome: 'o' })))
        .code,
    ).toBe(code);
    expect((await refusal(authoring.updateSlice({ actor, as: ada, key: SLICE, title }))).code).toBe(code);
    expect(fake.calls).toEqual([]);
  });

  test('an empty outcome, a wrong key and an empty update are refused with no request', async () => {
    const { fake, authoring } = make();
    expect(
      (
        await refusal(
          authoring.createSlice({ actor, as: ada, featureKey: FEATURE, title: 't', outcome: ' ' }),
        )
      ).code,
    ).toBe('outcome_empty');
    expect(
      (await refusal(authoring.createSlice({ actor, as: ada, featureKey: 'nope', title: 't', outcome: 'o' })))
        .code,
    ).toBe('bad_key');
    expect((await refusal(authoring.updateSlice({ actor, as: ada, key: SLICE }))).code).toBe(
      'nothing_to_change',
    );
    expect(fake.calls).toEqual([]);
  });

  test('a title of exactly 255 characters is made, trimmed', async () => {
    const { fake, authoring } = make();
    const { key } = await authoring.createFeature({
      actor,
      as: ada,
      title: `  ${'x'.repeat(MAX_AUTHORED_TITLE_CHARS)}  `,
    });
    expect(fake.issue(key)?.fields.summary).toBe('x'.repeat(MAX_AUTHORED_TITLE_CHARS));
  });
});

describe('createFeature', () => {
  test('makes an epic of the configured type in the configured project, as the person', async () => {
    const { fake, authoring, writes } = make();
    const { key } = await authoring.createFeature({ actor, as: ada, title: '  Pay claims faster ' });
    expect(key).toMatch(/^CLAIM-\d+$/);
    expect(writes()).toHaveLength(1);
    expect(writes()[0]?.body).toEqual({
      fields: { project: { key: 'CLAIM' }, issuetype: { name: 'Epic' }, summary: 'Pay claims faster' },
    });
    expect(fake.issue(key)?.fields.summary).toBe('Pay claims faster');
  });
});

describe('createSlice', () => {
  test("sends the parent, the configured slice type, the outcome as the description and the feature's owning team", async () => {
    const { fake, authoring, writes } = make();
    const { key } = await authoring.createSlice({
      actor,
      as: ada,
      featureKey: FEATURE,
      title: ' See claim status ',
      outcome: ' A claimant sees where their claim is. ',
    });
    expect(writes()).toHaveLength(1);
    const body = writes()[0]?.body as { fields: Record<string, unknown> };
    expect(body.fields.project).toEqual({ key: 'CLAIM' });
    expect(body.fields.parent).toEqual({ key: FEATURE });
    expect(body.fields.issuetype).toEqual({ name: 'Story' });
    expect(body.fields.summary).toBe('See claim status');
    expect(body.fields[TEAM_FIELD]).toEqual({ id: 'team-7' });
    expect(JSON.stringify(body.fields.description)).toContain('A claimant sees where their claim is.');
    expect(fake.issue(key)?.fields[TEAM_FIELD]).toEqual({ id: 'team-7' });
  });

  test('uses the issue type the config names for a slice', async () => {
    const { writes, authoring } = make(
      {},
      { issueTypes: { feature: 'Epic', slice: 'Story', task: 'Sub-task' } },
    );
    await authoring.createSlice({ actor, as: ada, featureKey: FEATURE, title: 't', outcome: 'o' });
    expect(fieldsOf(writes()[0]).issuetype).toEqual({ name: 'Story' });
  });

  test('a feature with no owning team gives the slice none, and nothing is invented', async () => {
    const { fake, authoring, writes } = make();
    const feature = fake.issue(FEATURE);
    if (feature) feature.fields[TEAM_FIELD] = null;
    await authoring.createSlice({ actor, as: ada, featureKey: FEATURE, title: 't', outcome: 'o' });
    expect(Object.keys(fieldsOf(writes()[0]))).not.toContain(TEAM_FIELD);
  });

  test('refuses a parent that is not a feature, and one that is not there, with nothing written', async () => {
    const { authoring, writes } = make();
    expect(
      (await refusal(authoring.createSlice({ actor, as: ada, featureKey: SLICE, title: 't', outcome: 'o' })))
        .code,
    ).toBe('not_a_feature');
    expect(
      (
        await refusal(
          authoring.createSlice({ actor, as: ada, featureKey: 'CLAIM-9999', title: 't', outcome: 'o' }),
        )
      ).code,
    ).toBe('feature_not_found');
    expect(writes()).toEqual([]);
  });

  test("a feature typed in the person's own language is still a feature, by id", async () => {
    const { fake, authoring } = make({
      accounts: {
        ...accounts,
        [`ada@example.com:${ADA_TOKEN}`]: {
          ...(accounts[`ada@example.com:${ADA_TOKEN}`] as FakeAccount),
          speaks: { Epic: 'Funktion', Story: 'Geschichte' },
        },
      },
    });
    const feature = fake.issue(FEATURE);
    if (feature) feature.fields[TEAM_FIELD] = { id: 'team-7', name: 'Payments' };
    const { key } = await authoring.createSlice({
      actor,
      as: ada,
      featureKey: FEATURE,
      title: 't',
      outcome: 'o',
    });
    expect(key).toMatch(/^CLAIM-/);
  });

  test('a Jira 403 is a typed refusal in plain words, with no partial state and no secret', async () => {
    const { fake, authoring, writes } = make();
    const before = fake.calls.length;
    const error = await refusal(
      authoring.createSlice({ actor, as: bob, featureKey: FEATURE, title: 't', outcome: 'o' }),
    );
    expect(error.code).toBe('not_allowed');
    expect(error.reason).toMatch(/may not/);
    expect(JSON.stringify([error.message, error.reason, error.why])).not.toMatch(/secret detail|MARKER|bob@/);
    expect(writes().filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(fake.calls.length).toBeGreaterThan(before);
    // Nothing was made: the next key a create would take is still free.
    expect(fake.issue('CLAIM-402')).toBeUndefined();
  });

  test('a 400 for a required field is a typed refusal that says so, and nothing is made', async () => {
    const { fake, authoring } = make({ requiredOnCreate: { Story: ['customfield_99999'] } });
    const error = await refusal(
      authoring.createSlice({ actor, as: ada, featureKey: FEATURE, title: 't', outcome: 'o' }),
    );
    expect(error.code).toBe('missing_field');
    expect(error.reason).toMatch(/required field/);
    expect(JSON.stringify([error.message, error.reason, error.why])).not.toMatch(
      /customfield_99999|is required/,
    );
    expect(fake.issue('CLAIM-402')).toBeUndefined();
  });

  test('a 401 asks the person to connect again; a 500 is an outage', async () => {
    const { authoring } = make();
    const stranger = apiTokenCredential('eve@example.com', 'nope');
    expect((await refusal(authoring.createFeature({ actor, as: stranger, title: 't' }))).code).toBe(
      'reconnect_needed',
    );
    const second = make();
    second.fake.failNext(500);
    await expect(second.authoring.createFeature({ actor, as: ada, title: 't' })).rejects.toBeInstanceOf(
      PortUnavailableError,
    );
  });
});

describe('whose credential', () => {
  test("every request carries the person's own credential, and never the configured account's", async () => {
    const { fake, authoring } = make();
    await authoring.createSlice({ actor, as: ada, featureKey: FEATURE, title: 't', outcome: 'o' });
    const botAuth = `Basic ${Buffer.from(`bot@example.com:${BOT_TOKEN}`).toString('base64')}`;
    // The configured account reads the site's names, as every board does; nothing else is its.
    const mine = fake.calls.filter((c) => c.headers.authorization !== botAuth);
    expect(mine.length).toBeGreaterThan(1);
    expect(new Set(mine.map((c) => c.headers.authorization))).toEqual(
      new Set([`Basic ${Buffer.from(`ada@example.com:${ADA_TOKEN}`).toString('base64')}`]),
    );
    expect(
      fake.calls.filter((c) => c.headers.authorization === botAuth).every((c) => c.method === 'GET'),
    ).toBe(true);
  });

  test('a credential that is not a Basic or Bearer header is never sent', async () => {
    const { fake, authoring } = make();
    const odd: PersonCredential = { authorization: async () => 'Basic abc\r\nX-Evil: 1' };
    expect((await refusal(authoring.createFeature({ actor, as: odd, title: 't' }))).code).toBe(
      'reconnect_needed',
    );
    expect(fake.calls).toEqual([]);
  });

  test('a credential that throws with its secret in the message leaks nothing', async () => {
    const { authoring } = make();
    const leaky: PersonCredential = {
      authorization: async () => {
        throw new Error('token MARKER-leak-1');
      },
    };
    const error = await refusal(authoring.createFeature({ actor, as: leaky, title: 't' }));
    expect(error.code).toBe('reconnect_needed');
    expect(JSON.stringify([error.message, error.reason, error.why, error.stack])).not.toContain(
      'MARKER-leak-1',
    );
  });
});

describe('updateSlice', () => {
  test('sends only what changed, trimmed, to a slice', async () => {
    const { fake, authoring, writes } = make();
    await authoring.updateSlice({ actor, as: ada, key: SLICE, title: '  New title ' });
    expect(writes()).toHaveLength(1);
    expect(writes()[0]?.body).toEqual({ fields: { summary: 'New title' } });
    await authoring.updateSlice({ actor, as: ada, key: SLICE, outcome: ' New outcome ' });
    const second = writes()[1]?.body as { fields: Record<string, unknown> };
    expect(Object.keys(second.fields)).toEqual(['description']);
    expect(JSON.stringify(second.fields.description)).toContain('New outcome');
    expect(fake.issue(SLICE)?.fields.summary).toBe('New title');
  });

  test('refuses a ticket that is not a slice without writing', async () => {
    const { authoring, writes } = make();
    expect((await refusal(authoring.updateSlice({ actor, as: ada, key: FEATURE, title: 't' }))).code).toBe(
      'not_a_slice',
    );
    expect(writes()).toEqual([]);
  });

  test('a 403 is a refusal and the slice is unchanged', async () => {
    const { fake, authoring } = make();
    const before = fake.issue(SLICE)?.fields.summary;
    expect((await refusal(authoring.updateSlice({ actor, as: bob, key: SLICE, title: 'x' }))).code).toBe(
      'not_allowed',
    );
    expect(fake.issue(SLICE)?.fields.summary).toBe(before);
  });
});

describe('deleteSlice', () => {
  test('a confirm key that is not the key makes no request at all', async () => {
    const { fake, authoring } = make();
    for (const confirmKey of ['', 'claim-301', 'CLAIM-302', ` ${SLICE}`]) {
      expect((await refusal(authoring.deleteSlice({ actor, as: ada, key: SLICE, confirmKey }))).code).toBe(
        'confirm_mismatch',
      );
    }
    expect(fake.calls).toEqual([]);
    expect(fake.issue(SLICE)).toBeDefined();
  });

  test('refuses anything that is not a slice-type issue, checking the type before deleting', async () => {
    const { fake, authoring, writes } = make();
    expect(
      (await refusal(authoring.deleteSlice({ actor, as: ada, key: FEATURE, confirmKey: FEATURE }))).code,
    ).toBe('not_a_slice');
    expect(writes()).toEqual([]);
    expect(fake.issue(FEATURE)).toBeDefined();
  });

  test('deletes a slice with no tasks, once, as the person', async () => {
    const { fake, authoring, writes } = make();
    const { key } = await authoring.createSlice({
      actor,
      as: ada,
      featureKey: FEATURE,
      title: 't',
      outcome: 'o',
    });
    await authoring.deleteSlice({ actor, as: ada, key, confirmKey: key });
    expect(writes().filter((c) => c.method === 'DELETE')).toHaveLength(1);
    expect(writes().at(-1)?.path).toBe(`/rest/api/3/issue/${key}`);
    expect(fake.issue(key)).toBeUndefined();
  });

  test('a slice that has tasks is refused in words and left whole', async () => {
    const { fake, authoring } = make();
    const withTasks = fake.calls.length;
    const tasked = ['CLAIM-301', 'CLAIM-302', 'CLAIM-303', 'CLAIM-304', 'CLAIM-305'].find((k) =>
      [...Array(40).keys()].some(
        (n) => (fake.issue(`CLAIM-${300 + n}`)?.fields.parent as { key?: string } | undefined)?.key === k,
      ),
    );
    expect(tasked).toBeDefined();
    expect(withTasks).toBe(0);
    const error = await refusal(
      authoring.deleteSlice({ actor, as: ada, key: tasked as string, confirmKey: tasked as string }),
    );
    expect(error.code).toBe('has_sub_tasks');
    expect(fake.issue(tasked as string)).toBeDefined();
  });

  test('a 403 is a refusal and nothing is deleted', async () => {
    const { fake, authoring } = make();
    expect(
      (await refusal(authoring.deleteSlice({ actor, as: bob, key: SLICE, confirmKey: SLICE }))).code,
    ).toBe('not_allowed');
    expect(fake.issue(SLICE)).toBeDefined();
  });

  test('a ticket that is not there is not_found', async () => {
    const { authoring } = make();
    expect(
      (await refusal(authoring.deleteSlice({ actor, as: ada, key: 'CLAIM-9999', confirmKey: 'CLAIM-9999' })))
        .code,
    ).toBe('not_found');
  });
});
