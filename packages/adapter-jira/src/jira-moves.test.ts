import { sampleData } from '@rangefinder-dev/adapter-memory';
import { MOVE_REFUSALS } from '@rangefinder-dev/core';
import { MoveRefusedError, type PersonCredential, PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { JiraConfigError, JiraTrackerConfigSchema } from './config.js';
import { JiraMoves } from './jira-moves.js';
import { JiraTracker } from './jira-tracker.js';
import { apiTokenCredential } from './person-credential.js';
import {
  type FakeAccount,
  type FakeJiraOptions,
  type FakeTransition,
  fakeJira,
  priorityId,
  RANK_FIELD,
  STAGE_TO_STATUS,
  singleProjectSeed,
  TEAM_FIELD,
} from './test-support/fake-jira.js';

const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS)
    // A workflow with no status for the upstream stages or for closed: those are said by labels.
    .filter(([stage]) => !['proposed', 'being-sliced', 'sliced', 'committed', 'closed'].includes(stage))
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
const BOT_TOKEN = 'MARKER-shared-token-1c1c';
const BOT_AUTH = `Basic ${Buffer.from(`bot@example.com:${BOT_TOKEN}`).toString('base64')}`;
accounts[`bot@example.com:${BOT_TOKEN}`] = {
  accountId: 'acc-bot',
  displayName: 'The Bot',
  emailAddress: 'bot@example.com',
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

/** The three moves answering with the issue as Jira now has it, as most tests want it: `raw` is the adapter itself. */
function simply(raw: JiraMoves) {
  const read = async (work: Promise<{ now: unknown; written: string }>) => {
    const done = await work;
    if (done.now === null) throw new Error(`not read back: ${done.written}`);
    // biome-ignore lint/suspicious/noExplicitAny: each test says what it expects of the issue
    return done.now as any;
  };
  return {
    raw,
    whoAmI: raw.whoAmI.bind(raw),
    priorities: raw.priorities.bind(raw),
    // As a person who has been shown the labels a move changes and said to go ahead.
    moveToStage: (key: string, to: Parameters<JiraMoves['moveToStage']>[1], as: PersonCredential) =>
      read(raw.moveToStage(key, { confirmLabels: true, ...to }, as)),
    rank: (...args: Parameters<JiraMoves['rank']>) => read(raw.rank(...args)),
    setPriority: (...args: Parameters<JiraMoves['setPriority']>) => read(raw.setPriority(...args)),
  };
}

function make(options: FakeJiraOptions = {}, overrides: Record<string, unknown> = {}) {
  const fake = fakeJira(singleProjectSeed(sampleData()), {
    accounts,
    transitions: open,
    priorities: ['Highest', 'High', 'Medium', 'Low'],
    ...options,
  });
  // The site's own names and ids are read by the configured account, as every board is.
  const tracker = new JiraTracker(
    config(overrides),
    { email: 'bot@example.com', token: BOT_TOKEN },
    { fetch: fake.fetch },
  );
  const raw = new JiraMoves(config(overrides), {
    fetch: fake.fetch,
    rank: async () => ({ from: RANK_FIELD }),
    names: () => tracker.names(),
  });
  // What was asked of Jira as a person: the configured account's own reads are set apart.
  const jira = Object.create(fake, {
    calls: { get: () => fake.calls.filter((call) => call.headers.authorization !== BOT_AUTH) },
    shared: { get: () => fake.calls.filter((call) => call.headers.authorization === BOT_AUTH) },
  }) as typeof fake & { shared: typeof fake.calls };
  const writes = () => jira.calls.filter((call) => call.method !== 'GET');
  return { jira, moves: simply(raw), raw, writes, tracker };
}

const noNames = async () => {
  throw new Error('not asked');
};

async function refusal(work: Promise<unknown>): Promise<MoveRefusedError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof MoveRefusedError) return error;
    throw error;
  }
  throw new Error('was not refused');
}

describe('moving a feature', () => {
  // A workflow that has a status for Proposed and for Selected, as an epic's own.
  const withFeatureStatuses = {
    statusMap: {
      ...statusMap,
      [STAGE_TO_STATUS.proposed]: 'proposed',
      [STAGE_TO_STATUS['being-sliced']]: 'being-sliced',
    },
  };

  test('an epic is moved from Proposed to Selected by its status, and back, as the person', async () => {
    const { moves, jira, writes } = make({}, withFeatureStatuses);
    expect(jira.issue('CLAIM-104')?.fields.issuetype).toEqual({ name: 'Epic' });
    const there = await moves.moveToStage('CLAIM-104', { stage: 'being-sliced' }, ada);
    expect(there).toMatchObject({ key: 'CLAIM-104', stage: 'being-sliced' });
    expect(writes()).toEqual([
      expect.objectContaining({
        method: 'POST',
        path: '/rest/api/3/issue/CLAIM-104/transitions',
        body: { transition: { id: idTo('Being Sliced') } },
      }),
    ]);
    expect(jira.issue('CLAIM-104')?.fields.status).toEqual({ name: 'Being Sliced' });
    const back = await moves.moveToStage('CLAIM-104', { stage: 'proposed' }, ada);
    expect(back).toMatchObject({ key: 'CLAIM-104', stage: 'proposed' });
  });

  test('an epic is not moved to Sliced or into delivery, and is not claimed', async () => {
    const { moves, raw, writes } = make({}, withFeatureStatuses);
    expect((await refusal(raw.moveToStage('CLAIM-104', { stage: 'sliced' }, ada))).code).toBe(
      'stage_not_on_board',
    );
    expect((await refusal(raw.moveToStage('CLAIM-104', { stage: 'in-build' }, ada))).code).toBe(
      'stage_not_on_board',
    );
    expect(
      (
        await refusal(
          raw.moveToStage(
            'CLAIM-104',
            { stage: 'being-sliced', claim: { team: 'sales', owner: 'Ada' } },
            ada,
          ),
        )
      ).code,
    ).toBe('not_movable');
    expect(writes()).toEqual([]);
    void moves;
  });
});

describe('building it', () => {
  test('is refused unless the config switches moves on', () => {
    for (const moves of [undefined, { enabled: false }]) {
      expect(
        () => new JiraMoves(config({ moves }), { rank: async () => ({ from: RANK_FIELD }), names: noNames }),
      ).toThrow(JiraConfigError);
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

  test('with the starting map, where the only ready status is mapped to planning, a task and a defect are still moved to the Planning column (id ready)', async () => {
    // config/example.jira.yaml: "To Do" and "Ready for Dev" are planning; nothing is mapped to ready.
    const planningOnly = {
      statusMap: Object.fromEntries(
        Object.entries(statusMap)
          .filter(([, stage]) => stage !== 'planning')
          .map(([status, stage]) => [status, stage === 'ready' ? 'planning' : stage]),
      ),
    };
    expect(Object.values(planningOnly.statusMap)).not.toContain('ready');
    const { moves } = make({}, planningOnly);
    const defect = await moves.moveToStage('CLAIM-71', { stage: 'in-build' }, ada);
    expect(defect.stage).toBe('in-build');
    const back = await moves.moveToStage('CLAIM-71', { stage: 'ready' }, ada);
    expect(back).toMatchObject({ key: 'CLAIM-71', status: 'Ready for Dev' });
    const task = await moves.moveToStage('CLAIM-14', { stage: 'ready' }, ada);
    expect(task).toMatchObject({ key: 'CLAIM-14', status: 'Ready for Dev' });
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

  test('an epic whose status is mapped to no stage is not moved', async () => {
    const { moves, writes } = make();
    expect((await refusal(moves.moveToStage('CLAIM-101', { stage: 'ready' }, ada))).code).toBe(
      'unmapped_stage',
    );
    expect(writes()).toEqual([]);
  });

  test('an incident is moved as itself, by type or by label, to any stage; a toil item is not moved, also when it is a story by its type', async () => {
    const extra = (key: string, type: string, labels: string[]) => ({
      key,
      fields: {
        summary: `Ticket ${key}`,
        issuetype: { name: type, subtask: false },
        status: { name: STAGE_TO_STATUS['in-build'] },
        labels,
      },
    });
    const { moves, raw, writes, jira } = make(
      {
        extraIssues: [
          extra('CLAIM-900', 'Incident', []),
          extra('CLAIM-901', 'Story', ['incident']),
          extra('CLAIM-902', 'Story', ['toil']),
        ],
      },
      { incidents: { issueType: 'Incident', label: 'incident' }, toil: { label: 'toil' } },
    );
    expect((await moves.moveToStage('CLAIM-900', { stage: 'released' }, ada)).stage).toBe('released');
    expect(jira.issue('CLAIM-900')?.fields.status).toMatchObject({ name: STAGE_TO_STATUS.released });
    // A story labelled as an incident: moved as an incident (any stage), not as a slice.
    expect((await moves.moveToStage('CLAIM-901', { stage: 'released' }, ada)).stage).toBe('released');
    // Held, as a gate asks: every check made and nothing written.
    const before = writes().length;
    expect((await refusal(raw.moveToStage('CLAIM-900', { stage: 'in-build', hold: true }, ada))).code).toBe(
      'comment_needed',
    );
    expect((await refusal(moves.moveToStage('CLAIM-902', { stage: 'released' }, ada))).code).toBe(
      'not_movable',
    );
    expect(writes().length).toBe(before);
  });

  test('with stories shown together and nothing wired to say which stories a slice is, it fails closed: no story is moved; sub-tasks still are', async () => {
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
    const { jira, tracker } = make();
    const real = jira.fetch;
    const lying: typeof fetch = async (input, init) => {
      const response = await real(input, init);
      if (!String(input).includes('/issue/CLAIM-2?')) return response;
      return new Response(JSON.stringify({ ...(await response.json()), key: 'OPS-44' }), { status: 200 });
    };
    const lied = simply(
      new JiraMoves(config(), {
        fetch: lying,
        rank: async () => ({ from: RANK_FIELD }),
        names: () => tracker.names(),
      }),
    );
    expect((await refusal(lied.moveToStage('CLAIM-2', { stage: 'in-build' }, ada))).code).toBe(
      'issue_not_found',
    );
    expect(jira.calls.every((call) => call.method === 'GET')).toBe(true);
  });
});

describe('a stage said by a label', () => {
  const stageLabels = {
    proposed: 'rf-proposed',
    'being-sliced': 'rf-shaping',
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
    // And a stage only the Upstream board has is not one a task is moved to at all.
    expect((await refusal(moves.moveToStage('CLAIM-14', { stage: 'committed' }, ada))).code).toBe(
      'stage_not_on_board',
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
    expect(jira.issue('CLAIM-2')?.fields.status).toEqual({ name: 'Planning' });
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
      [400, 'workflow_refused'],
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
      const { jira, tracker } = make();
      const moves = simply(
        new JiraMoves(config(), {
          fetch: jira.fetch,
          rank: async () => source,
          names: () => tracker.names(),
        }),
      );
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
        body: { fields: { priority: { id: priorityId('Highest') } } },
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

describe('a move that Jira accepted is never reported as refused', () => {
  const readBackFails = (
    jira: ReturnType<typeof make>['jira'],
    after: (call: { method: string; path: string }) => boolean,
  ) => {
    // The first matching write goes through; the read of the issue that follows it fails.
    let written = false;
    jira.failWhen((call) => {
      if (after(call)) written = true;
      return written && call.method === 'GET' && /\/issue\/[A-Z]+-\d+\?/.test(call.path);
    }, 503);
  };

  test('a status change whose read-back fails is made, and says what was written', async () => {
    const { raw, jira } = make();
    readBackFails(jira, (call) => call.method === 'POST');
    const done = await raw.moveToStage('CLAIM-2', { stage: 'in-build' }, ada);
    expect(done).toEqual({ now: null, written: 'The status was changed to "In Dev".' });
    expect(jira.issue('CLAIM-2')?.fields.status).toEqual({ name: 'In Dev' });
  });

  test('so is a priority', async () => {
    const { raw, jira } = make();
    readBackFails(jira, (call) => call.method === 'PUT');
    expect(await raw.setPriority('CLAIM-71', 'High', ada)).toEqual({
      now: null,
      written: 'The priority was set to "High".',
    });
  });

  test('so is a rank', async () => {
    const { raw, jira } = make();
    readBackFails(jira, (call) => call.method === 'PUT');
    expect(await raw.rank('CLAIM-2', { before: 'CLAIM-1' }, ada)).toEqual({
      now: null,
      written: 'It was put just before CLAIM-1 in the order of rank.',
    });
  });

  test('so is the label step, with and without a transition before it', async () => {
    const stageLabels = { committed: 'rf-committed', proposed: 'rf-proposed' };
    const first = make({}, { stageLabels });
    readBackFails(first.jira, (call) => call.method === 'PUT');
    expect(
      await first.raw.moveToStage('CLAIM-303', { stage: 'committed', confirmLabels: true }, ada),
    ).toEqual({
      now: null,
      written: 'The label rf-committed was added.',
    });
    const second = make({}, { stageLabels });
    readBackFails(second.jira, (call) => call.method === 'PUT');
    expect(await second.raw.moveToStage('CLAIM-2', { stage: 'committed', confirmLabels: true }, ada)).toEqual(
      {
        now: null,
        written: 'The status was changed to "Backlog". The label rf-committed was added.',
      },
    );
  });

  test('a read-back Jira answers 404 or 401 to is still a move that was made', async () => {
    for (const status of [401, 404] as const) {
      const { raw, jira } = make();
      let written = false;
      jira.failWhen((call) => {
        if (call.method === 'POST') written = true;
        return written && call.method === 'GET';
      }, status);
      expect((await raw.moveToStage('CLAIM-2', { stage: 'in-build' }, ada)).now).toBeNull();
    }
  });

  test('a refusal after a write says that something was written; one before any write says nothing was', async () => {
    const { raw, jira } = make({}, { stageLabels: { committed: 'rf-committed' } });
    jira.failWhen((call) => call.method === 'PUT', 403);
    const partial = await refusal(
      raw.moveToStage('CLAIM-2', { stage: 'committed', confirmLabels: true }, ada),
    );
    expect([partial.code, partial.wrote]).toEqual(['move_partial', true]);
    const before = await refusal(raw.moveToStage('CLAIM-1', { stage: 'released' }, ada));
    expect([before.code, before.wrote]).toEqual(['stage_not_on_board', false]);
  });
});

describe('a move that will change labels says which, before anything is written', () => {
  const stageLabels = {
    proposed: 'rf-proposed',
    'being-sliced': 'rf-shaping',
    committed: 'rf-committed',
    closed: 'rf-closed',
  };

  test('unconfirmed, it is refused with exactly the labels it would add and take off', async () => {
    const { raw, jira, writes } = make({}, { stageLabels });
    const issue = jira.issue('CLAIM-303');
    if (issue) issue.fields.labels = ['keep-me', 'RF-Proposed'];
    const error = await refusal(raw.moveToStage('CLAIM-303', { stage: 'committed' }, ada));
    expect(error.code).toBe('confirm_labels');
    expect(error.labels).toEqual({ add: ['rf-committed'], remove: ['RF-Proposed'] });
    expect(writes()).toEqual([]);
    const done = await raw.moveToStage('CLAIM-303', { stage: 'committed', confirmLabels: true }, ada);
    expect(done.now?.stage).toBe('committed');
  });

  test('with a transition first, nothing is written until the labels are confirmed', async () => {
    const { raw, writes } = make({}, { stageLabels });
    const error = await refusal(raw.moveToStage('CLAIM-2', { stage: 'committed' }, ada));
    expect(error.code).toBe('confirm_labels');
    expect(error.labels).toEqual({ add: ['rf-committed'], remove: [] });
    expect(writes()).toEqual([]);
  });

  test('a move that changes no label asks nothing', async () => {
    const { raw } = make({}, { stageLabels });
    expect((await raw.moveToStage('CLAIM-2', { stage: 'in-build' }, ada)).now?.stage).toBe('in-build');
  });
});

describe('rank has the checks a status move has', () => {
  test('both issues are read as the person before anything is written', async () => {
    const { moves, jira } = make();
    await moves.rank('CLAIM-2', { before: 'CLAIM-1' }, ada);
    const order = jira.calls.map((call) => `${call.method} ${call.path.split('?')[0]}`);
    const put = order.indexOf('PUT /rest/agile/1.0/issue/rank');
    expect(order.slice(0, put)).toEqual(['GET /rest/api/3/issue/CLAIM-2', 'GET /rest/api/3/issue/CLAIM-1']);
  });

  test('only a slice is ranked, and only against a slice', async () => {
    const { moves, writes } = make();
    for (const [key, other] of [
      ['CLAIM-101', 'CLAIM-2'],
      ['CLAIM-71', 'CLAIM-2'],
      ['CLAIM-14', 'CLAIM-2'],
      ['CLAIM-2', 'CLAIM-101'],
      ['CLAIM-2', 'CLAIM-71'],
      ['CLAIM-2', 'CLAIM-14'],
    ] as const) {
      expect((await refusal(moves.rank(key, { before: other }, ada))).code).toBe('not_movable');
      expect((await refusal(moves.rank(key, { after: other }, ada))).code).toBe('not_movable');
    }
    expect(writes()).toEqual([]);
  });

  test('with stories shown together and nothing wired to say which stories a slice is, it fails closed: no story is ranked', async () => {
    const { moves, writes } = make({}, { platformStories: { platforms: { ios: { prefixes: ['[iOS]'] } } } });
    expect((await refusal(moves.rank('CLAIM-2', { before: 'CLAIM-1' }, ada))).code).toBe('not_movable');
    expect(writes()).toEqual([]);
  });

  test('an issue the person cannot see, either of the two, is not found and nothing is written', async () => {
    const { moves, writes } = make();
    expect((await refusal(moves.rank('CLAIM-5', { before: 'CLAIM-1' }, bob))).code).toBe('issue_not_found');
    expect((await refusal(moves.rank('CLAIM-1', { before: 'CLAIM-5' }, bob))).code).toBe('issue_not_found');
    expect(writes()).toEqual([]);
  });

  test('an issue Jira answers for under another key is not ranked', async () => {
    const { jira, tracker } = make();
    const lying: typeof fetch = async (input, init) => {
      const response = await jira.fetch(input, init);
      if (!String(input).includes('/issue/CLAIM-1?')) return response;
      return new Response(JSON.stringify({ ...(await response.json()), key: 'OPS-44' }), { status: 200 });
    };
    const lied = new JiraMoves(config(), {
      fetch: lying,
      rank: async () => ({ from: RANK_FIELD }),
      names: () => tracker.names(),
    });
    expect((await refusal(lied.rank('CLAIM-2', { before: 'CLAIM-1' }, ada))).code).toBe('issue_not_found');
    expect(jira.calls.every((call) => call.method === 'GET')).toBe(true);
  });
});

describe('tracker.scope, where it can be asked of one issue', () => {
  test('a story without the scope label, or under a feature that is not in scope, is not moved or ranked', async () => {
    const labelled = make({}, { scope: { label: 'team-claims' } });
    expect((await refusal(labelled.moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada))).code).toBe(
      'not_movable',
    );
    expect((await refusal(labelled.moves.rank('CLAIM-2', { before: 'CLAIM-1' }, ada))).code).toBe(
      'not_movable',
    );
    const issue = labelled.jira.issue('CLAIM-2');
    if (issue) issue.fields.labels = ['Team-Claims'];
    expect((await labelled.moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada)).stage).toBe('in-build');
    const featured = make({}, { scope: { features: ['CLAIM-103'] } });
    expect((await refusal(featured.moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada))).code).toBe(
      'not_movable',
    );
    expect((await featured.moves.moveToStage('CLAIM-308', { stage: 'in-build' }, ada)).stage).toBe(
      'in-build',
    );
    expect(labelled.writes().length + featured.writes().length).toBe(2);
  });

  test('a defect and a task are not narrowed by it, as the boards do not narrow them', async () => {
    const { moves } = make({}, { scope: { label: 'team-claims' } });
    expect((await moves.moveToStage('CLAIM-71', { stage: 'in-build' }, ada)).stage).toBe('in-build');
    expect((await moves.moveToStage('CLAIM-14', { stage: 'in-review' }, ada)).stage).toBe('in-review');
  });
});

describe('names read as the person are never matched', () => {
  // Ada's Jira is set to German: every name she is sent differs, and every id is the same.
  const german: Record<string, string> = {
    'Ready for Dev': 'Bereit',
    'In Dev': 'In Arbeit',
    'Code Review': 'Durchsicht',
    Backlog: 'Rückstand',
    Story: 'Geschichte',
    'Sub-task': 'Unteraufgabe',
    Bug: 'Fehler',
    Highest: 'Höchste',
    High: 'Hoch',
    Medium: 'Mittel',
    Low: 'Niedrig',
    'To In Dev': 'Nach In Arbeit',
  };
  const germanAccounts = {
    ...accounts,
    [`ada@example.com:${ADA_TOKEN}`]: {
      accountId: 'acc-ada',
      displayName: 'Ada',
      emailAddress: 'ada@example.com',
      speaks: german,
    },
  };

  test('a move is found by the id of the status it leads to, whatever the person is shown it as', async () => {
    const { moves, jira } = make({ accounts: germanAccounts });
    const now = await moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada);
    // What is said back is the site's own name for the status, the one the config maps.
    expect(now).toMatchObject({ stage: 'in-build', status: 'In Dev' });
    expect(jira.issue('CLAIM-2')?.fields.status).toEqual({ name: 'In Dev' });
  });

  test('the kind of issue is known by its type id', async () => {
    const { moves } = make({ accounts: germanAccounts });
    expect((await moves.moveToStage('CLAIM-14', { stage: 'in-review' }, ada)).stage).toBe('in-review');
    expect((await refusal(moves.setPriority('CLAIM-2', 'High', ada))).code).toBe('not_a_defect');
    // The epic is known as a feature by its type id, whatever the person's Jira calls the type:
    // its status is mapped to no stage, so there is nothing to move it from.
    expect((await refusal(moves.moveToStage('CLAIM-101', { stage: 'ready' }, ada))).code).toBe(
      'unmapped_stage',
    );
  });

  test("priorities are offered and set by the site's own names, and matched by id", async () => {
    const { moves, writes } = make({ accounts: germanAccounts });
    expect(await moves.priorities('CLAIM-71', ada)).toEqual({
      current: 'Medium',
      allowed: ['Highest', 'High', 'Medium', 'Low'],
    });
    expect(await moves.setPriority('CLAIM-71', 'High', ada)).toMatchObject({ priority: 'High' });
    expect(writes().at(-1)?.body).toEqual({ fields: { priority: { id: priorityId('High') } } });
    // The word she is shown is not a name that can be asked for.
    expect((await refusal(moves.setPriority('CLAIM-71', 'Hoch', ada))).code).toBe('priority_not_allowed');
  });

  test("a status the person's Jira names like another of ours is still told apart by its id", async () => {
    // Shown to this person, "Code Review" reads "In Dev": by name it would pass for a move to in build.
    const confusing = {
      ...accounts,
      [`ada@example.com:${ADA_TOKEN}`]: {
        accountId: 'acc-ada',
        displayName: 'Ada',
        speaks: { 'In QA': 'In Dev', 'In Dev': 'Elsewhere' },
      },
    };
    const { moves, jira } = make({
      accounts: confusing,
      transitions: [{ id: '5', name: 'Go', to: 'In QA' }],
    });
    expect((await refusal(moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada))).code).toBe(
      'no_such_move',
    );
    expect((await moves.moveToStage('CLAIM-2', { stage: 'in-testing' }, ada)).stage).toBe('in-testing');
    expect(jira.issue('CLAIM-2')?.fields.status).toEqual({ name: 'In QA' });
  });

  test("the site's names and ids are read with the configured account, once, and kept for a while", async () => {
    const { moves, jira } = make();
    await moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada);
    await moves.moveToStage('CLAIM-2', { stage: 'in-testing' }, ada);
    await moves.setPriority('CLAIM-71', 'High', ada);
    expect(jira.shared.map((call) => call.path).sort()).toEqual([
      '/rest/api/3/priority',
      '/rest/api/3/project/CLAIM/statuses',
    ]);
    expect(
      jira.calls.some((call) => call.path.includes('/statuses') || call.path === '/rest/api/3/priority'),
    ).toBe(false);
  });

  test('when they cannot be read, nothing is moved and the tracker is said to be unavailable', async () => {
    const { raw, jira, writes } = make();
    jira.failWhen((call) => call.path.includes('/statuses'), 503);
    await expect(raw.moveToStage('CLAIM-2', { stage: 'in-build' }, ada)).rejects.toBeInstanceOf(
      PortUnavailableError,
    );
    expect(writes()).toEqual([]);
  });
});

describe('small things the review asked for', () => {
  test('a transition Jira lists with neither hasScreen nor fields is not attempted', async () => {
    const { moves, writes } = make({ transitions: [{ id: '1', name: 'Start', to: 'In Dev', bare: true }] });
    expect((await refusal(moves.moveToStage('CLAIM-2', { stage: 'in-build' }, ada))).code).toBe(
      'move_in_jira',
    );
    expect(writes()).toEqual([]);
  });

  test('a task and a defect move only between the stages a board shows them at', async () => {
    const { moves, jira, writes } = make();
    const to = (key: string, status: string) => {
      const issue = jira.issue(key);
      if (issue) issue.fields.status = { name: status };
    };
    to('CLAIM-14', 'Proved');
    expect((await refusal(moves.moveToStage('CLAIM-14', { stage: 'deployed' }, ada))).code).toBe(
      'stage_not_on_board',
    );
    to('CLAIM-14', 'Released');
    expect((await refusal(moves.moveToStage('CLAIM-14', { stage: 'closed' }, ada))).code).toBe(
      'stage_not_on_board',
    );
    to('CLAIM-71', 'Deployed');
    expect((await refusal(moves.moveToStage('CLAIM-71', { stage: 'released' }, ada))).code).toBe(
      'stage_not_on_board',
    );
    to('CLAIM-71', 'Backlog');
    expect((await refusal(moves.moveToStage('CLAIM-71', { stage: 'committed' }, ada))).code).toBe(
      'stage_not_on_board',
    );
    expect(writes()).toEqual([]);
    to('CLAIM-71', 'Proved');
    expect((await moves.moveToStage('CLAIM-71', { stage: 'deployed' }, ada)).stage).toBe('deployed');
  });

  test("a transition Jira answers 400 to is the workflow's refusal, with the link, and nothing was written", async () => {
    const { raw, jira } = make();
    jira.failWhen((call) => call.method === 'POST', 400);
    const error = await refusal(raw.moveToStage('CLAIM-2', { stage: 'in-build' }, ada));
    expect([error.code, error.url, error.wrote]).toEqual([
      'workflow_refused',
      'https://example.atlassian.net/browse/CLAIM-2',
      false,
    ]);
  });
});

describe('held: a move asked for only to know what it would come to', () => {
  test('one issue that is held is not moved: a comment is needed, and nothing was written', async () => {
    const { raw, writes, jira } = make();
    const held = await refusal(raw.moveToStage('CLAIM-2', { stage: 'in-build', hold: true }, ada));
    expect(held.code).toBe('comment_needed');
    expect(held.wrote).toBe(false);
    expect(writes()).toEqual([]);
    expect((jira.issue('CLAIM-2')?.fields.status as { name: string } | undefined)?.name).toBe('Planning');
  });

  test('what would be asked first without the hold is still asked first', async () => {
    const { raw, writes } = make();
    // No such move for this person: said as it is, not as a comment to write.
    const none = await refusal(raw.moveToStage('CLAIM-2', { stage: 'released', hold: true }, ada));
    expect(none.code).toBe('stage_not_on_board');
    expect(writes()).toEqual([]);
  });
});

describe('a comment as the person', () => {
  test('is added to the ticket with their own credential, as plain paragraphs', async () => {
    const { raw, writes, jira } = make();
    await raw.addComment('CLAIM-2', 'Moved to Ready.\nWhy: the call is tomorrow.', ada);
    expect(writes().map((call) => [call.method, call.path])).toEqual([
      ['POST', '/rest/api/3/issue/CLAIM-2/comment'],
    ]);
    expect(writes()[0]?.headers.authorization).toBe(
      `Basic ${Buffer.from(`ada@example.com:${ADA_TOKEN}`).toString('base64')}`,
    );
    expect(JSON.stringify(jira.comments('CLAIM-2').at(-1)?.body)).toContain('Why: the call is tomorrow.');
  });

  test('a key of another project is refused before anything is sent', async () => {
    const { raw, jira } = make();
    expect((await refusal(raw.addComment('OTHER-1', 'x', ada))).code).toBe('bad_issue_key');
    expect(jira.calls).toEqual([]);
  });

  test("a person who may not write is told so, in fixed words and none of Jira's", async () => {
    const { raw } = make();
    const refused = await refusal(raw.addComment('CLAIM-2', 'x', bob));
    expect(refused.code).toBe('not_allowed_by_jira');
    expect(JSON.stringify(refused)).not.toContain('secret detail');
  });
});

describe("a gate note as the person: the gate-log line that goes with a person's own move", () => {
  const LINE = 'Gate comment [column-limit] on the move to In build: r. Comment: c';

  test('is written with their own credential, never the shared one, and is read back with who wrote it and when, as Jira says', async () => {
    const { raw, writes, jira, tracker } = make();
    await raw.addGateNote('CLAIM-2', LINE, ada);
    expect(writes().map((call) => [call.method, call.path])).toEqual([
      ['POST', '/rest/api/3/issue/CLAIM-2/comment'],
    ]);
    expect(writes()[0]?.headers.authorization).toBe(
      `Basic ${Buffer.from(`ada@example.com:${ADA_TOKEN}`).toString('base64')}`,
    );
    expect(jira.shared.filter((call) => call.method !== 'GET' && !call.path.includes('/search'))).toEqual([]);
    const read = await tracker.personGateNotes('CLAIM-2');
    // The author and the time are the comment's own, from Jira: nothing in the text says either.
    expect(read).toEqual([{ text: LINE, author: 'Ada Lovelace', at: expect.stringMatching(/^2026-11-20T/) }]);
    await raw.addGateNote('CLAIM-2', `${LINE} again`, ada);
    // What was listed is kept for a moment; whoever writes says so, as after every write.
    tracker.forgetNotes();
    expect((await tracker.personGateNotes('CLAIM-2')).map((note) => note.text)).toEqual([
      LINE,
      `${LINE} again`,
    ]);
  });

  test('only a comment that ends with the marker is one; an author Jira does not name is not known', async () => {
    const { raw, jira, tracker } = make();
    const doc = (text: string) => ({
      type: 'doc',
      version: 1,
      content: text
        .split('\n')
        .map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] })),
    });
    jira.addComment('CLAIM-2', doc('Just talking about rangefinder:gate-comment here.'));
    // Written by somebody the site gives no name for, claiming to be Ada in its text.
    jira.addComment('CLAIM-2', doc('by Ada Lovelace: anything\nrangefinder:gate-comment'));
    await raw.addGateNote('CLAIM-2', LINE, ada);
    expect((await tracker.personGateNotes('CLAIM-2')).map((note) => [note.text, note.author])).toEqual([
      ['by Ada Lovelace: anything', null],
      [LINE, 'Ada Lovelace'],
    ]);
    expect(await tracker.getNote('CLAIM-2', 'gate-log')).toBeNull();
    expect(await tracker.personGateNotes('CLAIM-999')).toEqual([]);
  });

  test('a person who may not write is told so, and nothing is written for them by anyone', async () => {
    const { raw, writes, jira } = make();
    expect((await refusal(raw.addGateNote('CLAIM-2', LINE, bob))).code).toBe('not_allowed_by_jira');
    expect(jira.comments('CLAIM-2')).toEqual([]);
    expect(writes().every((call) => call.headers.authorization !== BOT_AUTH)).toBe(true);
  });
});

/** A slice as a claim finds it: Committed, with no team. */
function started(jira: { issue(key: string): { fields: Record<string, unknown> } | undefined }, key: string) {
  const issue = jira.issue(key);
  if (!issue) throw new Error(`no ${key}`);
  issue.fields[TEAM_FIELD] = null;
  issue.fields.status = { name: 'Committed' };
}

describe('claiming a slice', () => {
  const teams = [
    { id: 'team-claims', name: 'claims' },
    { id: 'team-sales', name: 'sales' },
  ];
  const owner = 'Ada Lovelace';
  const claim = { team: 'claims', owner };
  const asClaim = (_key: string) => ({ stage: 'specifying' as const, claim });

  /** A slice that no team has, set up by hand on the fake so the tests do not depend on the sample. */
  function unowned(options: FakeJiraOptions = {}, overrides: Record<string, unknown> = {}) {
    const made = make(
      { teams, ...options },
      { statusMap: { ...statusMap, Committed: 'committed' }, ...overrides },
    );
    started(made.jira, 'CLAIM-2');
    return made;
  }

  test('writes the owning team as the person, after every question is answered, then the status', async () => {
    const { raw, jira, writes } = unowned({}, { sliceOwnerField: 'customfield_10077' });
    await raw.moveToStage('CLAIM-2', { ...asClaim('CLAIM-2'), confirmLabels: true }, ada);
    const sent = writes();
    expect(sent.map((call) => `${call.method} ${call.path}`)).toEqual([
      'PUT /rest/api/3/issue/CLAIM-2',
      'POST /rest/api/3/issue/CLAIM-2/transitions',
    ]);
    expect(sent[0]?.body).toEqual({
      fields: { [TEAM_FIELD]: { id: 'team-claims' }, customfield_10077: owner },
    });
    expect(sent.every((call) => call.headers.authorization !== BOT_AUTH)).toBe(true);
    expect(jira.issue('CLAIM-2')?.fields[TEAM_FIELD]).toEqual({ id: 'team-claims', name: 'claims' });
  });

  test("Jira's own Team field is written with the team's id from tracker.teamIds", async () => {
    const { raw, jira, writes } = unowned({ teamsUnlisted: true }, { teamIds: { Claims: 'team-claims' } });
    await raw.moveToStage('CLAIM-2', { ...asClaim('CLAIM-2'), confirmLabels: true }, ada);
    expect(writes()[0]?.body).toEqual({ fields: { [TEAM_FIELD]: 'team-claims' } });
    expect(jira.issue('CLAIM-2')?.fields[TEAM_FIELD]).toEqual({ id: 'team-claims', name: 'claims' });
  });

  test('a team with no id listed is written by name, as for a text field', async () => {
    const { raw, writes } = unowned({ teamsUnlisted: true });
    await refusal(raw.moveToStage('CLAIM-2', { ...asClaim('CLAIM-2'), confirmLabels: true }, ada));
    expect(writes()[0]?.body).toEqual({ fields: { [TEAM_FIELD]: 'claims' } });
  });

  test('with no owner field the owner is said in a comment as the person', async () => {
    const { raw, jira, writes } = unowned();
    await raw.moveToStage('CLAIM-2', { ...asClaim('CLAIM-2'), confirmLabels: true }, ada);
    expect(writes().map((call) => `${call.method} ${call.path}`)).toEqual([
      'PUT /rest/api/3/issue/CLAIM-2',
      'POST /rest/api/3/issue/CLAIM-2/comment',
      'POST /rest/api/3/issue/CLAIM-2/transitions',
    ]);
    expect(JSON.stringify(jira.comments('CLAIM-2'))).toContain(owner);
  });

  test('a team that is already set by another team is shown and nothing is written', async () => {
    const other = make({ teams }, { statusMap: { ...statusMap, Committed: 'committed' } });
    started(other.jira, 'CLAIM-2');
    const held = other.jira.issue('CLAIM-2');
    if (!held) throw new Error('no CLAIM-2');
    held.fields[TEAM_FIELD] = { id: 'team-sales', name: 'sales' };
    const error = await refusal(
      other.raw.moveToStage('CLAIM-2', { ...asClaim('CLAIM-2'), confirmLabels: true }, ada),
    );
    expect(error.code).toBe('owning_team_taken');
    expect(error.taken?.team).toBe('sales');
    expect(other.writes()).toEqual([]);
  });

  test('a slice that already has this team is not written over', async () => {
    const made = make({ teams }, { statusMap: { ...statusMap, Committed: 'committed' } });
    started(made.jira, 'CLAIM-2');
    const held = made.jira.issue('CLAIM-2');
    if (!held) throw new Error('no CLAIM-2');
    held.fields[TEAM_FIELD] = { id: 'team-claims', name: 'claims' };
    await made.raw.moveToStage('CLAIM-2', { ...asClaim('CLAIM-2'), confirmLabels: true }, ada);
    expect(made.writes().some((call) => call.method === 'PUT' && call.path.endsWith('CLAIM-2'))).toBe(false);
  });

  test('a comment by another account that says the slice is another team is ignored', async () => {
    const { raw, jira, writes } = unowned();
    jira.addComment(
      'CLAIM-2',
      {
        type: 'doc',
        version: 1,
        content: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Owning team: sales. rangefinder:slice-claim' }],
          },
        ],
      },
      'acc-bob',
    );
    await raw.moveToStage('CLAIM-2', { ...asClaim('CLAIM-2'), confirmLabels: true }, ada);
    expect(writes()[0]?.body).toEqual({ fields: { [TEAM_FIELD]: { id: 'team-claims' } } });
  });

  test('a held claim writes nothing', async () => {
    const { raw, writes } = unowned();
    const error = await refusal(
      raw.moveToStage('CLAIM-2', { ...asClaim('CLAIM-2'), confirmLabels: true, hold: true }, ada),
    );
    expect(error.code).toBe('comment_needed');
    expect(writes()).toEqual([]);
  });

  test('a team the field does not offer is not guessed', async () => {
    const { raw, writes } = unowned();
    const error = await refusal(
      raw.moveToStage(
        'CLAIM-2',
        { stage: 'specifying', claim: { team: 'nobody', owner }, confirmLabels: true },
        ada,
      ),
    );
    expect(error.code).toBe('not_movable');
    expect(writes()).toEqual([]);
  });

  test('when the status then fails, it says the team was written and the status was not', async () => {
    const { raw, jira } = unowned();
    jira.failWhen((call) => call.path.endsWith('/transitions'), 403);
    const error = await refusal(
      raw.moveToStage('CLAIM-2', { ...asClaim('CLAIM-2'), confirmLabels: true }, ada),
    );
    expect(error.code).toBe('move_partial');
    expect(error.partial?.notDone).toMatch(/status/);
    expect(jira.issue('CLAIM-2')?.fields[TEAM_FIELD]).toEqual({ id: 'team-claims', name: 'claims' });
  });

  test('a slice already started is not claimed again, and nothing is written', async () => {
    const { raw, jira, writes } = unowned();
    const issue = jira.issue('CLAIM-2');
    if (issue) issue.fields.status = { name: 'In Dev' };
    const error = await refusal(
      raw.moveToStage('CLAIM-2', { ...asClaim('CLAIM-2'), confirmLabels: true }, ada),
    );
    expect(error.code).toBe('not_claimable');
    expect(writes()).toEqual([]);
  });

  test('another team that sets the field after the first reading is not written over', async () => {
    const { raw, jira, writes } = unowned();
    let set = false;
    // The workflow's transitions are read after the first reading and before the writes.
    jira.failWhen((call) => {
      if (!set && call.method === 'GET' && call.path.includes('/transitions')) {
        set = true;
        const issue = jira.issue('CLAIM-2');
        if (issue) issue.fields[TEAM_FIELD] = { id: 'team-sales', name: 'sales' };
      }
      return false;
    }, 500);
    const error = await refusal(
      raw.moveToStage('CLAIM-2', { ...asClaim('CLAIM-2'), confirmLabels: true }, ada),
    );
    expect(set).toBe(true);
    expect(error.code).toBe('owning_team_taken');
    expect(error.taken?.team).toBe('sales');
    expect(writes()).toEqual([]);
    expect(jira.issue('CLAIM-2')?.fields[TEAM_FIELD]).toEqual({ id: 'team-sales', name: 'sales' });
  });

  test('an owner comment that fails after the team was set is a partial claim, saying what was done', async () => {
    const { raw, jira } = unowned();
    jira.failWhen((call) => call.method === 'POST' && call.path.endsWith('/comment'), 500);
    const error = await refusal(
      raw.moveToStage('CLAIM-2', { ...asClaim('CLAIM-2'), confirmLabels: true }, ada),
    );
    expect(error.code).toBe('move_partial');
    expect(error.wrote).toBe(true);
    expect(error.partial?.done).toContain('owning team was set to claims');
    expect(error.partial?.notDone).toMatch(/not said in a comment/);
    expect(jira.issue('CLAIM-2')?.fields[TEAM_FIELD]).toEqual({ id: 'team-claims', name: 'claims' });
  });

  test('an owner already named in the owner field is not written over', async () => {
    const { raw, jira, writes } = unowned({}, { sliceOwnerField: 'customfield_10077' });
    const issue = jira.issue('CLAIM-2');
    if (issue) issue.fields.customfield_10077 = 'Someone Earlier';
    await raw.moveToStage('CLAIM-2', { ...asClaim('CLAIM-2'), confirmLabels: true }, ada);
    expect(writes()[0]?.body).toEqual({ fields: { [TEAM_FIELD]: { id: 'team-claims' } } });
    expect(jira.issue('CLAIM-2')?.fields.customfield_10077).toBe('Someone Earlier');
  });

  test('a claim made again after the status failed does not say the owner in a second comment', async () => {
    const { raw, jira } = unowned();
    let broken = true;
    jira.failWhen((call) => broken && call.path.endsWith('/transitions') && call.method === 'POST', 500);
    const first = await refusal(
      raw.moveToStage('CLAIM-2', { ...asClaim('CLAIM-2'), confirmLabels: true }, ada),
    );
    expect(first.code).toBe('move_partial');
    expect(jira.comments('CLAIM-2')).toHaveLength(1);
    broken = false;
    await raw.moveToStage('CLAIM-2', { ...asClaim('CLAIM-2'), confirmLabels: true }, ada);
    expect(jira.comments('CLAIM-2')).toHaveLength(1);
  });

  test('a failure of any kind after the team was written is a partial claim', async () => {
    const { raw, jira } = unowned();
    jira.failWhen((call) => {
      if (call.method === 'POST' && call.path.endsWith('/transitions')) throw new TypeError('socket hang up');
      return false;
    }, 500);
    const error = await refusal(
      raw.moveToStage('CLAIM-2', { ...asClaim('CLAIM-2'), confirmLabels: true }, ada),
    );
    expect(error.code).toBe('move_partial');
    expect(error.wrote).toBe(true);
  });

  test('a started slice that another team holds names that team', async () => {
    const { raw, jira, writes } = unowned();
    const issue = jira.issue('CLAIM-2');
    if (!issue) throw new Error('no CLAIM-2');
    issue.fields.status = { name: 'In Dev' };
    issue.fields[TEAM_FIELD] = { id: 'team-sales', name: 'sales' };
    const error = await refusal(
      raw.moveToStage('CLAIM-2', { ...asClaim('CLAIM-2'), confirmLabels: true }, ada),
    );
    expect(error.code).toBe('not_claimable');
    expect(error.taken?.team).toBe('sales');
    expect(writes()).toEqual([]);
  });
});
