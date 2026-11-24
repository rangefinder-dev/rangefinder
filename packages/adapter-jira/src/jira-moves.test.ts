import { sampleData } from '@rangefinder-dev/adapter-memory';
import { MOVE_REFUSALS } from '@rangefinder-dev/core';
import { MoveRefusedError, type PersonCredential, PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { JiraConfigError, JiraTrackerConfigSchema } from './config.js';
import { JiraMoves } from './jira-moves.js';
import { apiTokenCredential } from './person-credential.js';
import {
  type FakeAccount,
  type FakeJiraOptions,
  type FakeTransition,
  fakeJira,
  RANK_FIELD,
  STAGE_TO_STATUS,
  singleProjectSeed,
  TEAM_FIELD,
} from './test-support/fake-jira.js';

const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS)
    // A workflow with no status for the upstream stages or for closed: those are said by labels.
    .filter(([stage]) => !['proposed', 'being-sliced', 'committed', 'closed'].includes(stage))
    .map(([stage, status]) => [status, stage]),
);

const config = (overrides: Record<string, unknown> = {}) =>
  JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap,
    owningTeamField: TEAM_FIELD,
    defects: {},
    moves: { enabled: true },
    ...overrides,
  });

const ADA_TOKEN = 'MARKER-ada-token-55e1';
const BOB_TOKEN = 'MARKER-bob-token-90aa';
const accounts: Record<string, FakeAccount> = {
  [`ada@example.com:${ADA_TOKEN}`]: {
    accountId: 'acc-ada',
    displayName: 'Ada Lovelace',
    emailAddress: 'ada@example.com',
  },
  [`bob@example.com:${BOB_TOKEN}`]: {
    accountId: 'acc-bob',
    displayName: 'Bob Reader',
    emailAddress: 'bob@example.com',
    readOnly: true,
    cannotSee: ['CLAIM-5'],
  },
};
const ada = apiTokenCredential('ada@example.com', ADA_TOKEN);
const bob = apiTokenCredential('bob@example.com', BOB_TOKEN);

/** A workflow in which every status leads to every other, each by a transition of its own. */
const open: FakeTransition[] = Object.values(STAGE_TO_STATUS).map((status, at) => ({
  id: String(100 + at),
  name: `To ${status}`,
  to: status,
}));
const idTo = (status: string): string => open.find((t) => t.to === status)?.id ?? '';

function make(options: FakeJiraOptions = {}, overrides: Record<string, unknown> = {}) {
  const jira = fakeJira(singleProjectSeed(sampleData()), {
    accounts,
    transitions: open,
    priorities: ['Highest', 'High', 'Medium', 'Low'],
    ...options,
  });
  const moves = new JiraMoves(config(overrides), {
    fetch: jira.fetch,
    rank: async () => ({ from: RANK_FIELD }),
  });
  const writes = () => jira.calls.filter((call) => call.method !== 'GET');
  return { jira, moves, writes };
}

async function refusal(work: Promise<unknown>): Promise<MoveRefusedError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof MoveRefusedError) return error;
    throw error;
  }
  throw new Error('was not refused');
}

describe('building it', () => {
  test('is refused unless the config switches moves on', () => {
    for (const moves of [undefined, { enabled: false }]) {
      expect(() => new JiraMoves(config({ moves }), { rank: async () => ({ from: RANK_FIELD }) })).toThrow(
        JiraConfigError,
      );
    }
  });

  test('tracker.moves is strict, off by default, and generous in its rate', () => {
    expect(config({ moves: undefined }).moves).toBeUndefined();
    expect(config({ moves: {} }).moves).toEqual({
      enabled: false,
      allowOtherAccountEmail: false,
      useConfiguredAccount: false,
      perMinute: 60,
    });
    expect(
      JiraTrackerConfigSchema.safeParse({ ...config(), moves: { enabled: true, auto: true } }).success,
    ).toBe(false);
  });
});

describe('who a credential is', () => {
  test("is Jira's own answer for that credential", async () => {
    const { moves } = make();
    expect(await moves.whoAmI(ada)).toEqual({
      accountId: 'acc-ada',
      displayName: 'Ada Lovelace',
      email: 'ada@example.com',
    });
  });

  test('a credential Jira refuses needs reconnecting', async () => {
    const { moves } = make();
    const error = await refusal(moves.whoAmI(apiTokenCredential('ada@example.com', 'wrong')));
    expect(error.code).toBe('reconnect_needed');
    const { moves: other, jira } = make();
    jira.failNext(403);
    expect((await refusal(other.whoAmI(ada))).code).toBe('reconnect_needed');
  });

  test('an account that hides its address has none', async () => {
    const { moves } = make({
      accounts: { [`ada@example.com:${ADA_TOKEN}`]: { accountId: 'a', displayName: 'A' } },
    });
    expect((await moves.whoAmI(ada)).email).toBeNull();
  });
});

describe('moving to a stage', () => {
  test('one transition to a status of that stage is made, as the person, and Jira is read again', async () => {
    const { moves, jira, writes } = make();
    const now = await moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada);
    expect(now).toEqual({ key: 'CLAIM-2', stage: 'in-build', status: 'In Dev', priority: null, rank: null });
    expect(writes()).toEqual([
      expect.objectContaining({
        method: 'POST',
        path: '/rest/api/3/issue/CLAIM-2/transitions',
        body: { transition: { id: idTo('In Dev') } },
      }),
    ]);
    // The last thing asked is the issue itself, after the change.
    expect(jira.calls.at(-1)).toMatchObject({
      method: 'GET',
      path: expect.stringMatching(/^\/rest\/api\/3\/issue\/CLAIM-2\?/),
    });
    expect(jira.issue('CLAIM-2')?.fields.status).toEqual({ name: 'In Dev' });
  });

  test("every request carries the person's credential and no other", async () => {
    const { moves, jira } = make();
    await moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada);
    const expected = `Basic ${Buffer.from(`ada@example.com:${ADA_TOKEN}`).toString('base64')}`;
    expect(jira.calls.length).toBeGreaterThan(2);
    for (const call of jira.calls) expect(call.headers.authorization).toBe(expected);
  });

  test('a task and a defect are moved by their status alone', async () => {
    const { moves, jira } = make();
    expect((await moves.moveToStage('CLAIM-14', { stage: 'in-review' }, ada)).stage).toBe('in-review');
    expect((await moves.moveToStage('CLAIM-71', { stage: 'in-build' }, ada)).stage).toBe('in-build');
    expect(jira.calls.some((call) => call.method === 'PUT')).toBe(false);
  });

  test('several transitions to that stage are offered as choices, and the one chosen is made', async () => {
    const transitions: FakeTransition[] = [
      { id: '11', name: 'Start', to: 'In Dev' },
      { id: '12', name: 'Start pairing', to: 'Pairing' },
      { id: '13', name: 'Review', to: 'Code Review' },
    ];
    const withPairing = { statusMap: { ...statusMap, Pairing: 'in-build' } };
    const { moves, writes } = make({ transitions }, withPairing);
    const error = await refusal(moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada));
    expect(error.code).toBe('choose_transition');
    expect(error.choices).toEqual([
      { id: '11', name: 'Start', toStatus: 'In Dev' },
      { id: '12', name: 'Start pairing', toStatus: 'Pairing' },
    ]);
    expect(writes()).toEqual([]);
    const now = await moves.moveToStage('CLAIM-2', { stage: 'in-build', transitionId: '12' }, ada);
    expect(now).toMatchObject({ stage: 'in-build', status: 'Pairing' });
  });

  test('a chosen transition that is not one of those to that stage is not made', async () => {
    const { moves, writes } = make();
    const error = await refusal(
      moves.moveToStage('CLAIM-2', { stage: 'in-build', transitionId: idTo('Released') }, ada),
    );
    expect(error.code).toBe('no_such_move');
    expect(writes()).toEqual([]);
  });

  test("no transition to that stage: a fixed refusal with the issue's own link", async () => {
    const { moves, writes } = make({
      transitions: [{ id: '1', name: 'Start', to: 'In Dev', onlyFor: ['acc-bob'] }],
    });
    const error = await refusal(moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada));
    expect(error.code).toBe('no_such_move');
    expect(error.url).toBe('https://example.atlassian.net/browse/CLAIM-2');
    expect(writes()).toEqual([]);
  });

  test('a transition into a blocked status is never taken for a move to its stage', async () => {
    const { moves, writes } = make(
      { transitions: [{ id: '1', name: 'Block', to: 'Blocked' }] },
      { blockedStatuses: ['Blocked'], blockedStage: 'in-build' },
    );
    expect((await refusal(moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada))).code).toBe(
      'no_such_move',
    );
    expect(writes()).toEqual([]);
  });

  test('a transition that needs a screen or a field is not attempted', async () => {
    for (const needs of [{ hasScreen: true }, { fields: { resolution: { required: true } } }]) {
      const { moves, writes } = make({ transitions: [{ id: '1', name: 'Start', to: 'In Dev', ...needs }] });
      const error = await refusal(moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada));
      expect(error.code).toBe('move_in_jira');
      expect(error.url).toBe('https://example.atlassian.net/browse/CLAIM-2');
      expect(writes()).toEqual([]);
    }
  });

  test('of several, only those that need nothing more are offered or made', async () => {
    const { moves } = make({
      transitions: [
        { id: '1', name: 'Start', to: 'In Dev' },
        { id: '2', name: 'Start with form', to: 'In Dev', hasScreen: true },
      ],
    });
    expect(await moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada)).toMatchObject({
      stage: 'in-build',
    });
    const { moves: again } = make({
      transitions: [
        { id: '1', name: 'Start', to: 'In Dev' },
        { id: '2', name: 'Start with form', to: 'In Dev', hasScreen: true },
      ],
    });
    expect(
      (await refusal(again.moveToStage('CLAIM-2', { stage: 'in-build', transitionId: '2' }, ada))).code,
    ).toBe('move_in_jira');
  });

  test('only between two columns of one board', async () => {
    const { moves, jira } = make();
    for (const [key, stage] of [
      ['CLAIM-1', 'released'],
      ['CLAIM-1', 'in-build'],
      ['CLAIM-1', 'closed'],
      ['CLAIM-307', 'ready'],
    ] as const) {
      expect((await refusal(moves.moveToStage(key, { stage }, ada))).code).toBe('stage_not_on_board');
    }
    expect(jira.calls.every((call) => call.method === 'GET')).toBe(true);
    expect(jira.calls.some((call) => call.path.includes('/transitions'))).toBe(false);
  });

  test('never from a status that maps to no stage', async () => {
    const { moves, writes } = make({
      extraIssues: [
        {
          key: 'CLAIM-900',
          fields: { summary: 'Odd', issuetype: { name: 'Story' }, status: { name: 'Limbo' }, labels: [] },
        },
      ],
    });
    expect((await refusal(moves.moveToStage('CLAIM-900', { stage: 'ready' }, ada))).code).toBe(
      'unmapped_stage',
    );
    expect(writes()).toEqual([]);
  });

  test('an issue that is not a slice, a task or a defect is not moved', async () => {
    const { moves, writes } = make();
    expect((await refusal(moves.moveToStage('CLAIM-101', { stage: 'ready' }, ada))).code).toBe('not_movable');
    expect(writes()).toEqual([]);
  });

  test('stories shown together as one slice are not moved from here; their sub-tasks still are', async () => {
    const platformStories = { platforms: { ios: { prefixes: ['[iOS]'] } } };
    const { moves, writes } = make({}, { platformStories });
    expect((await refusal(moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada))).code).toBe(
      'not_movable',
    );
    expect(writes()).toEqual([]);
    expect((await moves.moveToStage('CLAIM-14', { stage: 'in-review' }, ada)).stage).toBe('in-review');
  });

  test('a key that is not one, or is of another project, never reaches Jira', async () => {
    const { moves, jira } = make();
    for (const key of [
      'OPS-7',
      'CLAIM',
      'CLAIM-1/../../myself',
      '../CLAIM-1',
      'CLAIM-1?expand=x',
      '',
      'CLAIM-1 ',
      'claimx-1',
      'CLAIM-1\n',
    ]) {
      expect((await refusal(moves.moveToStage(key, { stage: 'ready' }, ada))).code).toBe('bad_issue_key');
      expect((await refusal(moves.priorities(key, ada))).code).toBe('bad_issue_key');
      expect((await refusal(moves.setPriority(key, 'High', ada))).code).toBe('bad_issue_key');
      expect((await refusal(moves.rank(key, { before: 'CLAIM-2' }, ada))).code).toBe('bad_issue_key');
      expect((await refusal(moves.rank('CLAIM-2', { after: key }, ada))).code).toBe('bad_issue_key');
    }
    expect(jira.calls).toEqual([]);
  });

  test('an issue Jira answers for under another key (one that was moved) is not acted on', async () => {
    const { jira } = make();
    const real = jira.fetch;
    const lying: typeof fetch = async (input, init) => {
      const response = await real(input, init);
      if (!String(input).includes('/issue/CLAIM-2?')) return response;
      return new Response(JSON.stringify({ ...(await response.json()), key: 'OPS-44' }), { status: 200 });
    };
    const lied = new JiraMoves(config(), { fetch: lying, rank: async () => ({ from: RANK_FIELD }) });
    expect((await refusal(lied.moveToStage('CLAIM-2', { stage: 'in-build' }, ada))).code).toBe(
      'issue_not_found',
    );
    expect(jira.calls.every((call) => call.method === 'GET')).toBe(true);
  });
});

describe('a stage said by a label', () => {
  const stageLabels = {
    proposed: 'rf-proposed',
    'being-sliced': 'rf-slicing',
    committed: 'rf-committed',
    closed: 'rf-closed',
  };

  test('with the status already right, only the label is set, and the other stage labels removed', async () => {
    const { moves, jira, writes } = make({}, { stageLabels });
    const issue = jira.issue('CLAIM-303');
    if (issue) issue.fields.labels = ['keep-me', 'RF-Proposed'];
    const now = await moves.moveToStage('CLAIM-303', { stage: 'committed' }, ada);
    expect(now).toMatchObject({ key: 'CLAIM-303', stage: 'committed', status: 'Backlog' });
    expect(writes()).toEqual([
      expect.objectContaining({
        method: 'PUT',
        path: '/rest/api/3/issue/CLAIM-303',
        body: { update: { labels: [{ add: 'rf-committed' }, { remove: 'RF-Proposed' }] } },
      }),
    ]);
    expect(jira.issue('CLAIM-303')?.fields.labels).toEqual(['keep-me', 'rf-committed']);
  });

  test('a status transition is made first when one is needed, then the label', async () => {
    const { moves, jira, writes } = make({}, { stageLabels });
    // Ready for Dev is past every upstream stage: it has to go back to Backlog to be "committed".
    const now = await moves.moveToStage('CLAIM-2', { stage: 'committed' }, ada);
    expect(now).toMatchObject({ stage: 'committed', status: 'Backlog' });
    expect(writes().map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /rest/api/3/issue/CLAIM-2/transitions',
      'PUT /rest/api/3/issue/CLAIM-2',
    ]);
    expect(jira.issue('CLAIM-2')?.fields.labels).toEqual(['rf-committed']);
  });

  test('released to closed is the label alone; closed back to released takes it off', async () => {
    const { moves, jira, writes } = make({}, { stageLabels });
    expect((await moves.moveToStage('CLAIM-307', { stage: 'closed' }, ada)).stage).toBe('closed');
    expect(jira.issue('CLAIM-307')?.fields.labels).toEqual(['rf-closed']);
    expect((await moves.moveToStage('CLAIM-307', { stage: 'released' }, ada)).stage).toBe('released');
    expect(jira.issue('CLAIM-307')?.fields.labels).toEqual([]);
    expect(writes().every((call) => call.method === 'PUT')).toBe(true);
  });

  test('moving back to an earlier stage takes the later label off', async () => {
    const { moves, jira } = make({}, { stageLabels });
    const issue = jira.issue('CLAIM-303');
    if (issue) issue.fields.labels = ['rf-committed'];
    expect((await moves.moveToStage('CLAIM-303', { stage: 'backlog' }, ada)).stage).toBe('backlog');
    expect(jira.issue('CLAIM-303')?.fields.labels).toEqual([]);
  });

  test('a stage with neither a status nor a label has no move', async () => {
    const { moves, writes } = make({}, { stageLabels: { committed: 'rf-committed' } });
    expect((await refusal(moves.moveToStage('CLAIM-303', { stage: 'proposed' }, ada))).code).toBe(
      'no_such_move',
    );
    expect(writes()).toEqual([]);
  });

  test('the label failing after the status changed says exactly what was done and what was not', async () => {
    const { moves, jira } = make({}, { stageLabels });
    jira.failWhen((call) => call.method === 'PUT', 403);
    const error = await refusal(moves.moveToStage('CLAIM-2', { stage: 'committed' }, ada));
    expect(error.code).toBe('move_partial');
    expect(error.partial).toEqual({
      done: 'The status was changed to "Backlog".',
      notDone: 'The label that says Committed was not set, so the boards do not show it there yet.',
    });
    expect(error.why).toBe('Jira answered 403');
    expect(error.url).toBe('https://example.atlassian.net/browse/CLAIM-2');
    expect(jira.issue('CLAIM-2')?.fields.status).toEqual({ name: 'Backlog' });
    // Asked again, only what was left is done.
    const now = await moves.moveToStage('CLAIM-2', { stage: 'committed' }, ada);
    expect(now.stage).toBe('committed');
  });

  test('the label failing when nothing else was done is an ordinary refusal', async () => {
    const { moves, jira } = make({}, { stageLabels });
    jira.failWhen((call) => call.method === 'PUT', 403);
    expect((await refusal(moves.moveToStage('CLAIM-303', { stage: 'committed' }, ada))).code).toBe(
      'not_allowed_by_jira',
    );
  });

  test('a task is never given a stage label', async () => {
    const { moves, writes } = make({}, { stageLabels });
    // CLAIM-14 is in build; Backlog is a status, so it is a plain transition, with no label written.
    expect((await moves.moveToStage('CLAIM-14', { stage: 'backlog' }, ada)).stage).toBe('backlog');
    expect(writes().some((call) => call.method === 'PUT')).toBe(false);
    // And a stage only a label says is not one a task can be moved to: there is no status for it.
    expect((await refusal(moves.moveToStage('CLAIM-14', { stage: 'committed' }, ada))).code).toBe(
      'no_such_move',
    );
    expect(writes().some((call) => call.method === 'PUT')).toBe(false);
  });
});

describe("what Jira refuses is said in fixed words, never Jira's", () => {
  test('a person who may not write is told Jira did not allow it', async () => {
    const { moves, jira } = make();
    const error = await refusal(moves.moveToStage('CLAIM-2', { stage: 'in-build' }, bob));
    expect(error.code).toBe('not_allowed_by_jira');
    expect(error.why).toBe('Jira answered 403');
    expect(jira.issue('CLAIM-2')?.fields.status).toEqual({ name: 'Ready for Dev' });
  });

  test('an issue the person cannot see is not found', async () => {
    const { moves } = make();
    expect((await refusal(moves.moveToStage('CLAIM-5', { stage: 'in-testing' }, bob))).code).toBe(
      'issue_not_found',
    );
  });

  test('each failing status has its own word, and nothing Jira wrote is carried', async () => {
    for (const [status, code] of [
      [401, 'reconnect_needed'],
      [403, 'not_allowed_by_jira'],
      [404, 'issue_not_found'],
      [409, 'jira_conflict'],
      [400, 'jira_conflict'],
    ] as const) {
      const { moves, jira } = make();
      jira.failWhen((call) => call.method === 'POST', status);
      const error = await refusal(moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada));
      expect(error.code).toBe(code);
      expect(JSON.stringify({ ...error, message: error.message })).not.toContain('secret detail');
      expect(MOVE_REFUSALS).toContain(error.code);
    }
  });

  test('an outage, or an answer that is not understood, is the tracker being unavailable', async () => {
    for (const status of [500, 503, 'network'] as const) {
      const { moves, jira } = make();
      jira.failWhen((call) => call.method === 'POST', status);
      const failed = moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada);
      await expect(failed).rejects.toBeInstanceOf(PortUnavailableError);
      await failed.catch((error: PortUnavailableError) => {
        expect(String((error.cause as Error).message)).not.toContain('secret detail');
        expect(String((error.cause as Error).message)).not.toContain(ADA_TOKEN);
      });
    }
  });
});

describe('where the credential goes', () => {
  test('only to the configured site, never following a redirect, always with a timeout', async () => {
    const { moves, jira } = make({}, { stageLabels: { committed: 'rf-committed' } });
    await moves.whoAmI(ada);
    await moves.moveToStage('CLAIM-2', { stage: 'committed' }, ada);
    await moves.rank('CLAIM-2', { before: 'CLAIM-1' }, ada);
    await moves.priorities('CLAIM-71', ada);
    await moves.setPriority('CLAIM-71', 'High', ada);
    expect(jira.requests.length).toBeGreaterThan(8);
    for (const { url, init } of jira.requests) {
      expect(new URL(url).origin).toBe('https://example.atlassian.net');
      expect(init.redirect).toBe('error');
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
  });

  test('an address in what Jira sent is never asked for', async () => {
    // The fake puts "self" addresses on another host into its answers, as a hostile site might.
    const { moves, jira } = make();
    await moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada);
    await moves.setPriority('CLAIM-71', 'High', ada);
    expect(jira.requests.every(({ url }) => !url.includes('elsewhere.example'))).toBe(true);
  });

  test('a credential that fails to give a header sends nothing', async () => {
    const { moves, jira } = make();
    const broken: PersonCredential = {
      authorization: async () => {
        throw new Error(`could not refresh ${ADA_TOKEN}`);
      },
    };
    const failed = moves.moveToStage('CLAIM-2', { stage: 'in-build' }, broken);
    await expect(failed).rejects.toBeInstanceOf(MoveRefusedError);
    await failed.catch((error: MoveRefusedError) => {
      expect(error.code).toBe('reconnect_needed');
      expect(JSON.stringify({ ...error, m: error.message })).not.toContain(ADA_TOKEN);
    });
    expect(jira.calls).toEqual([]);
  });

  test('a header that is not one line of a known scheme is never sent', async () => {
    const { moves, jira } = make();
    for (const value of ['', 'Basic abc\r\nX-Evil: 1', 'Negotiate abc', 'x'.repeat(10_000)]) {
      const odd: PersonCredential = { authorization: async () => value };
      expect((await refusal(moves.whoAmI(odd))).code).toBe('reconnect_needed');
    }
    expect(jira.calls).toEqual([]);
  });
});

describe('rank', () => {
  test('puts the issue just before another, through the agile API, as the person', async () => {
    const { moves, jira, writes } = make();
    const now = await moves.rank('CLAIM-2', { before: 'CLAIM-1' }, ada);
    expect(writes()).toEqual([
      expect.objectContaining({
        method: 'PUT',
        path: '/rest/agile/1.0/issue/rank',
        body: { issues: ['CLAIM-2'], rankBeforeIssue: 'CLAIM-1', rankCustomFieldId: 10019 },
      }),
    ]);
    const rankOf = (key: string) => String(jira.issue(key)?.fields[RANK_FIELD]);
    expect(rankOf('CLAIM-2') < rankOf('CLAIM-1')).toBe(true);
    expect(now).toMatchObject({ key: 'CLAIM-2', rank: rankOf('CLAIM-2') });
  });

  test('or just after', async () => {
    const { moves, jira } = make();
    await moves.rank('CLAIM-1', { after: 'CLAIM-2' }, ada);
    const rankOf = (key: string) => String(jira.issue(key)?.fields[RANK_FIELD]);
    expect(rankOf('CLAIM-1') > rankOf('CLAIM-2')).toBe(true);
  });

  test('is refused, with nothing sent, while rank cannot be relied on', async () => {
    for (const source of [
      {
        from: null,
        why: 'Jira is rebalancing its ranks, so the board is in key order for now',
        settable: false as const,
      },
      { from: null, why: 'Jira lists no rank field on this site' },
      { from: 'summary' },
    ]) {
      const jira = fakeJira(singleProjectSeed(sampleData()), { accounts });
      const moves = new JiraMoves(config(), { fetch: jira.fetch, rank: async () => source });
      const error = await refusal(moves.rank('CLAIM-2', { before: 'CLAIM-1' }, ada));
      expect(error.code).toBe('rank_unavailable');
      expect(jira.calls).toEqual([]);
    }
  });

  test('an issue cannot be ranked against itself', async () => {
    const { moves, jira } = make();
    expect((await refusal(moves.rank('CLAIM-2', { before: 'claim-2' }, ada))).code).toBe('bad_issue_key');
    expect(jira.calls).toEqual([]);
  });

  test('a person who may not rank is told so', async () => {
    const { moves } = make();
    expect((await refusal(moves.rank('CLAIM-2', { before: 'CLAIM-1' }, bob))).code).toBe(
      'not_allowed_by_jira',
    );
  });
});

describe("a defect's priority", () => {
  test("the names allowed are Jira's own, for that issue and that person", async () => {
    const { moves } = make();
    expect(await moves.priorities('CLAIM-71', ada)).toEqual({
      current: 'Medium',
      allowed: ['Highest', 'High', 'Medium', 'Low'],
    });
    // A person who cannot edit it is offered nothing.
    expect(await moves.priorities('CLAIM-71', bob)).toEqual({ current: 'Medium', allowed: [] });
  });

  test('one of them is set, by its id, and Jira is read again', async () => {
    const { moves, writes } = make();
    const now = await moves.setPriority('CLAIM-71', 'Highest', ada);
    expect(now).toMatchObject({ key: 'CLAIM-71', priority: 'Highest', stage: 'ready' });
    expect(writes()).toEqual([
      expect.objectContaining({
        method: 'PUT',
        path: '/rest/api/3/issue/CLAIM-71',
        body: { fields: { priority: { id: '1' } } },
      }),
    ]);
  });

  test('anything else is refused, and nothing is written', async () => {
    const { moves, writes } = make();
    for (const name of ['Blocker', 'highest', '', '1', '__proto__']) {
      expect((await refusal(moves.setPriority('CLAIM-71', name, ada))).code).toBe('priority_not_allowed');
    }
    expect(writes()).toEqual([]);
  });

  test('only for an issue of the configured defect type', async () => {
    const { moves, writes } = make();
    expect((await refusal(moves.setPriority('CLAIM-2', 'High', ada))).code).toBe('not_a_defect');
    expect((await refusal(moves.priorities('CLAIM-14', ada))).code).toBe('not_a_defect');
    const { moves: without } = make({}, { defects: undefined });
    expect((await refusal(without.setPriority('CLAIM-71', 'High', ada))).code).toBe('not_a_defect');
    expect(writes()).toEqual([]);
  });
});

describe('what Jira sends back is not trusted', () => {
  test('a status name with control characters or of great length is shown as one short line', async () => {
    const long = `In${'‮'} Dev\n${'x'.repeat(500)}`;
    const { moves } = make(
      { transitions: [{ id: '1', name: 'Start', to: long }] },
      { statusMap: { ...statusMap, [long]: 'in-build' } },
    );
    const now = await moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada).catch((error) => error);
    // Either it is moved and named in a bounded line, or the name never matched a status: never raw.
    if (!(now instanceof Error)) {
      expect(now.status?.length).toBeLessThanOrEqual(100);
      expect(now.status).not.toMatch(/[\n‮]/);
    }
  });

  test('more transitions than could be real are not all carried', async () => {
    const many: FakeTransition[] = Array.from({ length: 300 }, (_, at) => ({
      id: String(at + 1),
      name: `Way ${at}`,
      to: 'In Dev',
    }));
    const { moves } = make({ transitions: many });
    const error = await refusal(moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada));
    expect(error.code).toBe('choose_transition');
    expect(error.choices.length).toBeLessThanOrEqual(20);
  });

  test('a transition id that is not shaped like one is passed over', async () => {
    const { moves } = make({
      transitions: [
        { id: '../../x', name: 'Odd', to: 'In Dev' },
        { id: '7', name: 'Start', to: 'In Dev' },
      ],
    });
    expect(await moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada)).toMatchObject({
      stage: 'in-build',
    });
  });
});
