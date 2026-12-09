import { GROUP_MOVE_CAP } from '@rangefinder-dev/core';
import { type CallBudget, type MoveMember, MoveRefusedError, type MoveTo } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraMoves } from './jira-moves.js';
import { JiraTracker } from './jira-tracker.js';
import { apiTokenCredential } from './person-credential.js';
import {
  type FakeAccount,
  type FakeJiraOptions,
  type FakeTransition,
  fakeJira,
  type JiraIssue,
  RANK_FIELD,
  STAGE_TO_STATUS,
  TEAM_FIELD,
} from './test-support/fake-jira.js';

/*
 * A slice shown from several stories (tracker.platformStories) moves and is ranked as all its
 * stories together. Every test here runs against the fake Jira, through the real tracker's own
 * grouping: which stories a slice is, is never something a test (or a caller) hands the adapter.
 */

const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS)
    .filter(([stage]) => !['proposed', 'being-sliced', 'sliced', 'committed', 'closed'].includes(stage))
    .map(([stage, status]) => [status, stage]),
);
const platforms = {
  ios: { prefixes: ['[iOS]'] },
  android: { prefixes: ['[And]'] },
  web: { prefixes: ['[Web]'] },
};
const config = (overrides: Record<string, unknown> = {}) =>
  JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap,
    rankField: RANK_FIELD,
    platformStories: { platforms },
    moves: { enabled: true },
    ...overrides,
  });

const ADA_TOKEN = 'MARKER-ada-token-55e1';
const BOT_TOKEN = 'MARKER-shared-token-1c1c';
const BOT_AUTH = `Basic ${Buffer.from(`bot@example.com:${BOT_TOKEN}`).toString('base64')}`;
const ADA_AUTH = `Basic ${Buffer.from(`ada@example.com:${ADA_TOKEN}`).toString('base64')}`;
const accounts: Record<string, FakeAccount> = {
  [`ada@example.com:${ADA_TOKEN}`]: {
    accountId: 'acc-ada',
    displayName: 'Ada',
    emailAddress: 'ada@example.com',
  },
  [`bot@example.com:${BOT_TOKEN}`]: {
    accountId: 'acc-bot',
    displayName: 'Bot',
    emailAddress: 'bot@example.com',
  },
  'cy@example.com:MARKER-cy-token-7777': {
    accountId: 'acc-cy',
    displayName: 'Cy',
    emailAddress: 'cy@example.com',
    cannotSee: ['CLAIM-13'],
  },
};
const ada = apiTokenCredential('ada@example.com', ADA_TOKEN);
const cy = apiTokenCredential('cy@example.com', 'MARKER-cy-token-7777');

const open: FakeTransition[] = Object.values(STAGE_TO_STATUS).map((status, at) => ({
  id: String(100 + at),
  name: `To ${status}`,
  to: status,
}));
const idTo = (status: string): string => open.find((t) => t.to === status)?.id ?? '';

const story = (
  key: string,
  summary: string,
  status = 'Planning',
  extra: Record<string, unknown> = {},
): JiraIssue => ({
  key,
  fields: {
    summary,
    issuetype: { name: 'Story' },
    status: { name: status },
    updated: '2026-11-20T10:00:00.000+1100',
    labels: [],
    description: null,
    [RANK_FIELD]: `0|r${key.replace(/\D/g, '').padStart(5, '0')}:`,
    ...extra,
  },
});
const subtask = (key: string, parent: string, status = 'In Dev'): JiraIssue => ({
  key,
  fields: {
    summary: `Task ${key}`,
    issuetype: { name: 'Sub-task' },
    status: { name: status },
    parent: { key: parent },
    labels: [],
  },
});

/** One slice of three stories, one of two, a story on its own, and a sub-task. */
const board = (): JiraIssue[] => [
  story('CLAIM-12', '[And] Status polling'),
  story('CLAIM-13', '[iOS] Status polling'),
  story('CLAIM-14', '[Web] Status polling'),
  story('CLAIM-20', 'A story on its own'),
  story('CLAIM-21', '[iOS] Only one platform so far'),
  story('CLAIM-30', '[iOS] Upload a photo'),
  story('CLAIM-31', '[And] Upload a photo'),
  subtask('CLAIM-40', 'CLAIM-12'),
];

function make(
  issues: JiraIssue[] = board(),
  options: FakeJiraOptions = {},
  overrides: Record<string, unknown> = {},
) {
  const fake = fakeJira(
    { features: [], slices: [], tasks: [] },
    { extraIssues: issues, accounts, transitions: open, pageSize: 100, ...options },
  );
  const tracker = new JiraTracker(
    config(overrides),
    { email: 'bot@example.com', token: BOT_TOKEN },
    { fetch: fake.fetch },
  );
  const moves = new JiraMoves(config(overrides), {
    fetch: fake.fetch,
    rank: async () => ({ from: RANK_FIELD }),
    names: () => tracker.names(),
    groupings: (keys, options) => tracker.storyGroupings(keys, options),
  });
  /** What was asked of Jira as a person; the configured account's own reads are `shared`. */
  const asPerson = () => fake.calls.filter((call) => call.headers.authorization !== BOT_AUTH);
  const shared = () => fake.calls.filter((call) => call.headers.authorization === BOT_AUTH);
  const writes = () => asPerson().filter((call) => call.method !== 'GET');
  const scans = () =>
    shared().filter(
      (call) => String(call.body?.jql).endsWith('ORDER BY key DESC') && !call.body.nextPageToken,
    ).length;
  const statusOf = (key: string) => (fake.issue(key)?.fields.status as { name: string } | undefined)?.name;
  /** Moves as a person who was shown the list and confirmed exactly it. */
  const confirmed = async (key: string, to: MoveTo, as = ada, budget?: CallBudget) => {
    const asked = await refusal(moves.moveToStage(key, to, as, budget));
    if (asked.code !== 'confirm_group') throw asked;
    return moves.moveToStage(
      key,
      { ...to, confirmMembers: asked.members.map((m) => m.key), confirmPlan: asked.plan ?? '' },
      as,
      budget,
    );
  };
  return { fake, moves, tracker, asPerson, shared, writes, scans, statusOf, confirmed };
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

const brief = (members: readonly MoveMember[]) =>
  members.map((m) => [m.key, m.platform, m.from, m.to, m.outcome, m.reason]);
const budgetOf = (calls: number) => {
  const held = {
    left: calls,
    take: (n: number): boolean => {
      if (n > held.left) return false;
      held.left -= n;
      return true;
    },
    giveBack: (n: number): void => {
      held.left += n;
    },
  };
  return held;
};

describe('which stories move', () => {
  test('unconfirmed, nothing is written: the answer lists every ticket and what would change', async () => {
    const { moves, writes } = make();
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    expect(asked.code).toBe('confirm_group');
    expect(asked.wrote).toBe(false);
    expect(brief(asked.members)).toEqual([
      ['CLAIM-12', 'android', 'planning', 'in-build', 'will_move', null],
      ['CLAIM-13', 'ios', 'planning', 'in-build', 'will_move', null],
      ['CLAIM-14', 'web', 'planning', 'in-build', 'will_move', null],
    ]);
    expect(asked.plan).toMatch(/^[a-f0-9]{64}$/);
    expect(writes()).toEqual([]);
  });

  test('confirmed, every story is moved, one at a time in key order, each as the person', async () => {
    const { confirmed, writes, asPerson, statusOf } = make();
    const done = await confirmed('CLAIM-12', { stage: 'in-build' });
    expect(writes().map((call) => [call.method, call.path])).toEqual([
      ['POST', '/rest/api/3/issue/CLAIM-12/transitions'],
      ['POST', '/rest/api/3/issue/CLAIM-13/transitions'],
      ['POST', '/rest/api/3/issue/CLAIM-14/transitions'],
    ]);
    // Every request about a ticket, read or write, carried the person's credential and no other.
    expect(asPerson().length).toBeGreaterThan(0);
    for (const call of asPerson()) expect(call.headers.authorization).toBe(ADA_AUTH);
    expect(['CLAIM-12', 'CLAIM-13', 'CLAIM-14'].map(statusOf)).toEqual(['In Dev', 'In Dev', 'In Dev']);
    expect(brief(done.members ?? []).map((m) => [m[0], m[4]])).toEqual([
      ['CLAIM-12', 'moved'],
      ['CLAIM-13', 'moved'],
      ['CLAIM-14', 'moved'],
    ]);
    // What is said of the slice is where the least advanced of its stories now stands.
    expect(done.now).toMatchObject({ key: 'CLAIM-12', stage: 'in-build' });
  });

  test('the shared credential is never used for a ticket of the move, only to read which stories there are', async () => {
    const { confirmed, shared } = make();
    await confirmed('CLAIM-12', { stage: 'in-build' });
    for (const call of shared()) {
      expect(call.method === 'GET' || call.path === '/rest/api/3/search/jql').toBe(true);
      expect(call.path).not.toMatch(/transitions|\/rank/);
    }
  });

  test('the stories are read afresh for every request, whatever is still held', async () => {
    const { moves, tracker, scans } = make();
    await tracker.listSlices({});
    const before = scans();
    await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    expect(scans()).toBe(before + 1);
    await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    expect(scans()).toBe(before + 2);
  });

  test('a story that is one of a slice is not moved on its own: the slice is', async () => {
    const { moves, writes } = make();
    const refused = await refusal(moves.moveToStage('CLAIM-13', { stage: 'in-build' }, ada));
    expect(refused.code).toBe('move_the_slice');
    expect(writes()).toEqual([]);
    // Even with a confirmation made up for it.
    const forced = await refusal(
      moves.moveToStage('CLAIM-13', { stage: 'in-build', confirmMembers: ['CLAIM-13'] }, ada),
    );
    expect(forced.code).toBe('move_the_slice');
    expect(writes()).toEqual([]);
  });

  test('a slice of one story moves as any story does, with nothing to confirm; so does a sub-task', async () => {
    const { moves, statusOf } = make();
    expect((await moves.moveToStage('CLAIM-20', { stage: 'in-build' }, ada)).now?.stage).toBe('in-build');
    expect((await moves.moveToStage('CLAIM-21', { stage: 'in-build' }, ada)).now?.stage).toBe('in-build');
    expect((await moves.moveToStage('CLAIM-40', { stage: 'in-review' }, ada)).now?.stage).toBe('in-review');
    expect(statusOf('CLAIM-20')).toBe('In Dev');
  });

  test('a confirmation never adds a ticket: a key the tracker did not find is not moved and not asked for', async () => {
    const { moves, fake, writes } = make();
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    const before = fake.calls.length;
    for (const confirmMembers of [
      ['CLAIM-12', 'CLAIM-13', 'CLAIM-14', 'CLAIM-20'],
      ['CLAIM-12', 'CLAIM-13', 'CLAIM-14', 'OTHER-1'],
      ['CLAIM-20'],
    ]) {
      const refused = await refusal(
        moves.moveToStage(
          'CLAIM-12',
          { stage: 'in-build', confirmMembers, confirmPlan: asked.plan ?? '' },
          ada,
        ),
      );
      expect(refused.code).toBe('confirm_group');
      // The list to confirm is the tracker's own, again: never what was sent.
      expect(refused.members.map((m) => m.key)).toEqual(['CLAIM-12', 'CLAIM-13', 'CLAIM-14']);
    }
    expect(writes()).toEqual([]);
    const since = fake.calls.slice(before).filter((call) => call.headers.authorization === ADA_AUTH);
    expect(since.some((call) => /CLAIM-20|OTHER-1/.test(call.path))).toBe(false);
  });

  test('nor does it take one away: confirming fewer than there are moves none', async () => {
    const { moves, writes } = make();
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    const refused = await refusal(
      moves.moveToStage(
        'CLAIM-12',
        { stage: 'in-build', confirmMembers: ['CLAIM-12', 'CLAIM-13'], confirmPlan: asked.plan ?? '' },
        ada,
      ),
    );
    expect(refused.code).toBe('confirm_group');
    expect(writes()).toEqual([]);
  });

  test('a slice whose stories change between the confirmation and the move is refused, not half applied', async () => {
    const { moves, fake, writes } = make();
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    const confirmation = { confirmMembers: asked.members.map((m) => m.key), confirmPlan: asked.plan ?? '' };
    // Another story is retitled into the slice in Jira.
    (fake.issue('CLAIM-20') as JiraIssue).fields.summary = '[iOS] Status polling';
    const grown = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build', ...confirmation }, ada));
    expect(grown.code).toBe('confirm_group');
    expect(grown.members.map((m) => m.key)).toEqual(['CLAIM-12', 'CLAIM-13', 'CLAIM-14', 'CLAIM-20']);
    expect(writes()).toEqual([]);
    // And one leaves it: what was confirmed is again not what there is.
    (fake.issue('CLAIM-20') as JiraIssue).fields.summary = 'A story on its own';
    (fake.issue('CLAIM-14') as JiraIssue).fields.summary = 'Now something else';
    const shrunk = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build', ...confirmation }, ada));
    expect(shrunk.code).toBe('confirm_group');
    expect(shrunk.members.map((m) => m.key)).toEqual(['CLAIM-12', 'CLAIM-13']);
    expect(writes()).toEqual([]);
  });

  test('a slice that became one story since it was confirmed is not moved on the old confirmation', async () => {
    const { moves, fake, writes } = make();
    const asked = await refusal(moves.moveToStage('CLAIM-30', { stage: 'in-build' }, ada));
    (fake.issue('CLAIM-31') as JiraIssue).fields.summary = 'Now something else';
    const refused = await refusal(
      moves.moveToStage(
        'CLAIM-30',
        { stage: 'in-build', confirmMembers: ['CLAIM-30', 'CLAIM-31'], confirmPlan: asked.plan ?? '' },
        ada,
      ),
    );
    expect(refused.code).toBe('confirm_group');
    expect(refused.members.map((m) => m.key)).toEqual(['CLAIM-30']);
    expect(writes()).toEqual([]);
  });

  test('the same stories, but no longer the same changes: confirmed again before anything is written', async () => {
    const { moves, fake, writes } = make();
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    // Somebody moves one of the stories in Jira in the meantime.
    (fake.issue('CLAIM-13') as JiraIssue).fields.status = { name: 'In QA' };
    const again = await refusal(
      moves.moveToStage(
        'CLAIM-12',
        { stage: 'in-build', confirmMembers: asked.members.map((m) => m.key), confirmPlan: asked.plan ?? '' },
        ada,
      ),
    );
    expect(again.code).toBe('confirm_group');
    expect(again.plan).not.toBe(asked.plan);
    expect(again.members.find((m) => m.key === 'CLAIM-13')?.from).toBe('in-testing');
    expect(writes()).toEqual([]);
  });

  test('when the stories cannot be read, nothing is moved', async () => {
    const { moves, fake, writes } = make();
    fake.failWhen((call) => call.path === '/rest/api/3/search/jql', 503);
    const refused = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    expect(refused.code).toBe('grouping_unavailable');
    expect(writes()).toEqual([]);
  });

  test('a story the reading of the stories does not hold is not moved', async () => {
    // Out of the tracker's scope: the boards do not show it, so there is no card to move it from.
    const { moves, writes } = make(
      board(),
      { scopeClauses: { 'labels = "ours"': () => false } },
      {
        scope: { jql: 'labels = "ours"' },
      },
    );
    expect((await refusal(moves.moveToStage('CLAIM-20', { stage: 'in-build' }, ada))).code).toBe(
      'not_movable',
    );
    expect(writes()).toEqual([]);
  });

  test('without the tracker to say which stories a slice is, no story is moved', async () => {
    const { fake, tracker } = make();
    const blind = new JiraMoves(config(), {
      fetch: fake.fetch,
      rank: async () => ({ from: RANK_FIELD }),
      names: () => tracker.names(),
    });
    expect((await refusal(blind.moveToStage('CLAIM-20', { stage: 'in-build' }, ada))).code).toBe(
      'not_movable',
    );
    expect((await refusal(blind.rank('CLAIM-20', { before: 'CLAIM-30' }, ada))).code).toBe('not_movable');
  });
});

describe('whatever says which stories a slice is, is not trusted with keys', () => {
  const lying = (members: string[]) => {
    const { fake, tracker } = make();
    const moves = new JiraMoves(config(), {
      fetch: fake.fetch,
      rank: async () => ({ from: RANK_FIELD }),
      names: () => tracker.names(),
      groupings: async (keys) => ({
        requests: 0,
        groupings: keys.map((key) =>
          key === 'CLAIM-12'
            ? {
                kind: 'group',
                slice: key,
                members: members.map((member) => ({ key: member, platform: 'ios' })),
              }
            : { kind: 'single' },
        ),
      }),
    });
    const asPerson = () => fake.calls.filter((call) => call.headers.authorization === ADA_AUTH);
    return { moves, asPerson };
  };

  test('a key of another project, or one that is no key, never reaches Jira and nothing is written', async () => {
    for (const bad of ['OTHER-5', 'CLAIM-13/../../x', '']) {
      const { moves, asPerson } = lying(['CLAIM-12', bad]);
      expect((await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada))).code).toBe(
        'bad_issue_key',
      );
      expect((await refusal(moves.rank('CLAIM-12', { before: 'CLAIM-20' }, ada))).code).toBe('bad_issue_key');
      expect(
        asPerson().every((call) => call.method === 'GET' && /\/issue\/CLAIM-(12|20)\?/.test(call.path)),
      ).toBe(true);
    }
  });

  test('an answer of the wrong length is not gone by', async () => {
    const { fake, tracker } = make();
    const moves = new JiraMoves(config(), {
      fetch: fake.fetch,
      rank: async () => ({ from: RANK_FIELD }),
      names: () => tracker.names(),
      groupings: async () => ({ groupings: [], requests: 0 }),
    });
    expect((await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada))).code).toBe(
      'grouping_unavailable',
    );
    expect((await refusal(moves.rank('CLAIM-12', { before: 'CLAIM-20' }, ada))).code).toBe(
      'grouping_unavailable',
    );
  });
});

describe('the cap', () => {
  const wide = (count: number) =>
    Array.from({ length: count }, (_, at) =>
      story(`CLAIM-${100 + at}`, `${at % 2 ? '[iOS]' : '[And]'} Wide`),
    );

  test('a slice of exactly the cap is moved', async () => {
    const { confirmed, writes } = make(wide(GROUP_MOVE_CAP));
    const done = await confirmed('CLAIM-100', { stage: 'in-build' });
    expect(done.members).toHaveLength(GROUP_MOVE_CAP);
    expect(writes()).toHaveLength(GROUP_MOVE_CAP);
  });

  test('one more is refused before any of its stories is asked for, and nothing is written', async () => {
    const { moves, asPerson, writes } = make([...wide(GROUP_MOVE_CAP + 1), story('CLAIM-20', 'On its own')]);
    const refused = await refusal(moves.moveToStage('CLAIM-100', { stage: 'in-build' }, ada));
    expect(refused.code).toBe('group_too_large');
    expect(writes()).toEqual([]);
    // Only the story that was named was read as the person.
    expect(asPerson().filter((call) => !call.path.includes('CLAIM-100?'))).toEqual([]);
    const ranked = await refusal(moves.rank('CLAIM-100', { before: 'CLAIM-20' }, ada));
    expect(ranked.code).toBe('group_too_large');
    expect(writes()).toEqual([]);
    // Nor for a reordering: only the two that were named were read.
    expect(asPerson().filter((call) => !/CLAIM-(100|20)\?/.test(call.path))).toEqual([]);
  });
});

describe('no ticket is changed unless every one can make the move', () => {
  test('a story with no such transition refuses them all, each listed with its reason', async () => {
    const transitions = open.map((t) =>
      ['In Dev', 'Code Review'].includes(t.to) ? { ...t, onlyIssues: ['CLAIM-12', 'CLAIM-14'] } : t,
    );
    const { moves, writes } = make(board(), { transitions });
    const refused = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    expect(refused.code).toBe('group_refused');
    expect(refused.wrote).toBe(false);
    expect(brief(refused.members)).toEqual([
      ['CLAIM-12', 'android', 'planning', 'in-build', 'will_move', null],
      ['CLAIM-13', 'ios', 'planning', 'in-build', 'refused', 'no_such_move'],
      ['CLAIM-14', 'web', 'planning', 'in-build', 'will_move', null],
    ]);
    expect(refused.members[1]?.url).toBe('https://example.atlassian.net/browse/CLAIM-13');
    expect(writes()).toEqual([]);
  });

  test('a confirmation does not get round it', async () => {
    const transitions = open.map((t) =>
      ['In Dev', 'Code Review'].includes(t.to) ? { ...t, onlyIssues: ['CLAIM-12', 'CLAIM-14'] } : t,
    );
    const { moves, writes } = make(board(), { transitions });
    const refused = await refusal(
      moves.moveToStage(
        'CLAIM-12',
        {
          stage: 'in-build',
          confirmMembers: ['CLAIM-12', 'CLAIM-13', 'CLAIM-14'],
          confirmPlan: 'a'.repeat(64),
        },
        ada,
      ),
    );
    expect(refused.code).toBe('group_refused');
    expect(writes()).toEqual([]);
  });

  test('a story the person cannot see refuses them all before any write', async () => {
    const { moves, writes } = make();
    const refused = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, cy));
    expect(refused.code).toBe('group_refused');
    expect(brief(refused.members).map((m) => [m[0], m[4], m[5]])).toEqual([
      ['CLAIM-12', 'will_move', null],
      ['CLAIM-13', 'refused', 'issue_not_found'],
      ['CLAIM-14', 'will_move', null],
    ]);
    expect(writes()).toEqual([]);
  });

  test('so does one whose transition needs a screen, and one in a status with no stage', async () => {
    const screened = open.map((t) =>
      t.to === 'In Dev'
        ? [
            { ...t, onlyIssues: ['CLAIM-12', 'CLAIM-13'] },
            { ...t, id: '900', hasScreen: true, onlyIssues: ['CLAIM-14'] },
          ]
        : [t],
    );
    const first = make(board(), { transitions: screened.flat() });
    const needs = await refusal(first.moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    expect([needs.code, needs.members[2]?.reason]).toEqual(['group_refused', 'move_in_jira']);
    expect(first.writes()).toEqual([]);

    const issues = board();
    (issues[1] as JiraIssue).fields.status = { name: 'Somewhere Else' };
    const second = make(issues, { statuses: ['Somewhere Else'] });
    const unmapped = await refusal(second.moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    expect([unmapped.code, unmapped.members[1]?.reason]).toEqual(['group_refused', 'unmapped_stage']);
    expect(second.writes()).toEqual([]);
  });

  test('a story retyped in Jira since the list was shown is no longer one of the slice', async () => {
    const issues = board();
    const { moves, fake, writes } = make(issues);
    // Its type is changed in Jira after the stories were read: the reading still holds it.
    const asked = moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada);
    await refusal(asked);
    (fake.issue('CLAIM-14') as JiraIssue).fields.issuetype = { name: 'Epic' };
    const refused = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    // The fresh reading no longer has it as a story at all: the list to confirm is the two left.
    expect(refused.code).toBe('confirm_group');
    expect(refused.members.map((m) => m.key)).toEqual(['CLAIM-12', 'CLAIM-13']);
    expect(writes()).toEqual([]);
  });

  test('stories already at the stage are left alone, and said to be', async () => {
    const issues = board();
    (issues[1] as JiraIssue).fields.status = { name: 'In Dev' };
    const { moves, confirmed, writes } = make(issues);
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    expect(brief(asked.members).map((m) => [m[0], m[2], m[4]])).toEqual([
      ['CLAIM-12', 'planning', 'will_move'],
      ['CLAIM-13', 'in-build', 'already'],
      ['CLAIM-14', 'planning', 'will_move'],
    ]);
    const done = await confirmed('CLAIM-12', { stage: 'in-build' });
    expect(writes().map((call) => call.path)).toEqual([
      '/rest/api/3/issue/CLAIM-12/transitions',
      '/rest/api/3/issue/CLAIM-14/transitions',
    ]);
    expect(done.members?.map((m) => m.outcome)).toEqual(['moved', 'already', 'moved']);
  });

  test('with every story already there, there is no move to make', async () => {
    const issues = board().map((issue) =>
      /Status polling/.test(String(issue.fields.summary))
        ? { ...issue, fields: { ...issue.fields, status: { name: 'In Dev' } } }
        : issue,
    );
    const { moves, writes } = make(issues);
    const nothing = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    expect(nothing.code).toBe('nothing_to_move');
    expect(nothing.members.map((m) => m.outcome)).toEqual(['already', 'already', 'already']);
    expect(writes()).toEqual([]);
  });

  test('a stage no board moves a slice to, from where the slice stands, is refused for the slice', async () => {
    const { moves, writes } = make();
    const refused = await refusal(moves.moveToStage('CLAIM-12', { stage: 'released' }, ada));
    expect(refused.code).toBe('stage_not_on_board');
    expect(writes()).toEqual([]);
  });

  test('a credential Jira no longer takes stops the move as it does any other', async () => {
    const { moves, fake, writes } = make();
    fake.failWhen((call) => call.path.includes('/issue/CLAIM-13?'), 401);
    expect((await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada))).code).toBe(
      'reconnect_needed',
    );
    expect(writes()).toEqual([]);
  });
});

describe('several ways to make the move', () => {
  const two: FakeTransition[] = [
    ...open,
    { id: '777', name: 'Start again', to: 'In Dev', onlyIssues: ['CLAIM-12', 'CLAIM-13'] },
  ];

  test('each story is answered with its own choices, and nothing is written', async () => {
    const { moves, writes } = make(board(), { transitions: two });
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    expect(asked.code).toBe('choose_transition');
    expect(asked.members.map((m) => [m.key, m.reason, m.choices.map((c) => c.id)])).toEqual([
      ['CLAIM-12', 'choose_transition', [idTo('In Dev'), '777']],
      ['CLAIM-13', 'choose_transition', [idTo('In Dev'), '777']],
      ['CLAIM-14', null, []],
    ]);
    expect(writes()).toEqual([]);
  });

  test('the choices made, by story, are then confirmed and made', async () => {
    const { confirmed, writes } = make(board(), { transitions: two });
    await confirmed('CLAIM-12', {
      stage: 'in-build',
      transitions: { 'CLAIM-12': '777', 'CLAIM-13': idTo('In Dev') },
    });
    expect(writes().map((call) => [call.path.split('/')[5], call.body.transition.id])).toEqual([
      ['CLAIM-12', '777'],
      ['CLAIM-13', idTo('In Dev')],
      ['CLAIM-14', idTo('In Dev')],
    ]);
  });

  test("a choice that is not one of that story's ways refuses them all", async () => {
    const { moves, writes } = make(board(), { transitions: two });
    const refused = await refusal(
      moves.moveToStage(
        'CLAIM-12',
        { stage: 'in-build', transitions: { 'CLAIM-12': '777', 'CLAIM-13': '104' } },
        ada,
      ),
    );
    expect([refused.code, refused.members[1]?.reason]).toEqual(['group_refused', 'no_such_move']);
    expect(writes()).toEqual([]);
  });

  test('a choice for a ticket that is not one of the slice is refused, and that ticket is never asked for', async () => {
    const { moves, fake, writes } = make(board(), { transitions: two });
    const refused = await refusal(
      moves.moveToStage(
        'CLAIM-12',
        { stage: 'in-build', transitions: { 'CLAIM-12': '777', 'CLAIM-13': '777', 'CLAIM-20': '777' } },
        ada,
      ),
    );
    expect(refused.code).toBe('bad_issue_key');
    expect(writes()).toEqual([]);
    expect(
      fake.calls.some((call) => call.headers.authorization === ADA_AUTH && call.path.includes('CLAIM-20')),
    ).toBe(false);
  });

  test('one choice for a lone issue does not choose for the stories of a slice', async () => {
    const { moves, writes } = make(board(), { transitions: two });
    const asked = await refusal(
      moves.moveToStage('CLAIM-12', { stage: 'in-build', transitionId: '777' }, ada),
    );
    expect(asked.code).toBe('choose_transition');
    expect(writes()).toEqual([]);
  });
});

describe('the changes are made one at a time, and a failure stops them', () => {
  test('the answer says which were moved, which was refused and why, and which were not attempted', async () => {
    const { moves, fake, writes, statusOf } = make();
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    fake.failWhen((call) => call.method === 'POST' && call.path.includes('CLAIM-13'), 403);
    const partial = await refusal(
      moves.moveToStage(
        'CLAIM-12',
        { stage: 'in-build', confirmMembers: asked.members.map((m) => m.key), confirmPlan: asked.plan ?? '' },
        ada,
      ),
    );
    expect([partial.code, partial.wrote]).toEqual(['move_partial', true]);
    expect(brief(partial.members).map((m) => [m[0], m[4], m[5]])).toEqual([
      ['CLAIM-12', 'moved', null],
      ['CLAIM-13', 'failed', 'not_allowed_by_jira'],
      ['CLAIM-14', 'not_attempted', null],
    ]);
    expect(partial.members[0]?.written).toBe('The status was changed to "In Dev".');
    // Nothing is rolled back, and nothing after the failure is tried.
    expect(writes().map((call) => call.path)).toEqual([
      '/rest/api/3/issue/CLAIM-12/transitions',
      '/rest/api/3/issue/CLAIM-13/transitions',
    ]);
    expect(['CLAIM-12', 'CLAIM-13', 'CLAIM-14'].map(statusOf)).toEqual(['In Dev', 'Planning', 'Planning']);
    expect(JSON.stringify(partial.members)).not.toContain('secret');
  });

  test('making the move again moves only those not yet there', async () => {
    const { moves, fake, confirmed, writes, statusOf } = make();
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    fake.failWhen((call) => call.method === 'POST' && call.path.includes('CLAIM-13'), 403);
    await refusal(
      moves.moveToStage(
        'CLAIM-12',
        { stage: 'in-build', confirmMembers: asked.members.map((m) => m.key), confirmPlan: asked.plan ?? '' },
        ada,
      ),
    );
    const before = writes().length;
    const done = await confirmed('CLAIM-12', { stage: 'in-build' });
    expect(done.members?.map((m) => m.outcome)).toEqual(['already', 'moved', 'moved']);
    expect(
      writes()
        .slice(before)
        .map((call) => call.path),
    ).toEqual(['/rest/api/3/issue/CLAIM-13/transitions', '/rest/api/3/issue/CLAIM-14/transitions']);
    expect(['CLAIM-12', 'CLAIM-13', 'CLAIM-14'].map(statusOf)).toEqual(['In Dev', 'In Dev', 'In Dev']);
  });

  test('the first write refused: none was moved, and it is said as that', async () => {
    const { moves, fake, writes } = make();
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    fake.failWhen((call) => call.method === 'POST' && call.path.endsWith('/transitions'), 400);
    const refused = await refusal(
      moves.moveToStage(
        'CLAIM-12',
        { stage: 'in-build', confirmMembers: asked.members.map((m) => m.key), confirmPlan: asked.plan ?? '' },
        ada,
      ),
    );
    expect([refused.code, refused.wrote]).toEqual(['group_refused', false]);
    expect(refused.members.map((m) => [m.outcome, m.reason])).toEqual([
      ['failed', 'workflow_refused'],
      ['not_attempted', null],
      ['not_attempted', null],
    ]);
    expect(writes()).toHaveLength(1);
  });

  test('a write Jira did not answer: it is not known whether it was made, and it is said so', async () => {
    const { moves, fake, writes } = make();
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    fake.failWhen((call) => call.method === 'POST' && call.path.includes('CLAIM-13'), 'network');
    const partial = await refusal(
      moves.moveToStage(
        'CLAIM-12',
        { stage: 'in-build', confirmMembers: asked.members.map((m) => m.key), confirmPlan: asked.plan ?? '' },
        ada,
      ),
    );
    expect([partial.code, partial.wrote]).toEqual(['move_partial', true]);
    expect(partial.members.map((m) => m.outcome)).toEqual(['moved', 'unknown', 'not_attempted']);
    expect(writes()).toHaveLength(2);
    // And when it is the very first: nothing is known to have moved, but something may have.
    const other = make();
    const again = await refusal(other.moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    other.fake.failWhen((call) => call.method === 'POST' && call.path.endsWith('/transitions'), 'network');
    const unknown = await refusal(
      other.moves.moveToStage(
        'CLAIM-12',
        { stage: 'in-build', confirmMembers: again.members.map((m) => m.key), confirmPlan: again.plan ?? '' },
        ada,
      ),
    );
    expect([unknown.code, unknown.wrote]).toEqual(['move_partial', true]);
    expect(unknown.members.map((m) => m.outcome)).toEqual(['unknown', 'not_attempted', 'not_attempted']);
  });

  test('moves Jira accepted are never reported as refused when they cannot be read back', async () => {
    const { moves, fake, statusOf } = make();
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    let written = 0;
    fake.failWhen((call) => {
      if (call.method === 'POST' && call.path.includes('/transitions')) written += 1;
      return written === 3 && call.method === 'GET' && call.path.includes('/issue/CLAIM-13?');
    }, 503);
    const done = await moves.moveToStage(
      'CLAIM-12',
      { stage: 'in-build', confirmMembers: asked.members.map((m) => m.key), confirmPlan: asked.plan ?? '' },
      ada,
    );
    expect(done.members?.map((m) => m.outcome)).toEqual(['moved', 'moved', 'moved']);
    // Not all could be read back, so where the slice now stands is not said: what was written is.
    expect(done.now).toBeNull();
    expect(done.written).toContain('CLAIM-12, CLAIM-13 and CLAIM-14');
    expect(['CLAIM-12', 'CLAIM-13', 'CLAIM-14'].map(statusOf)).toEqual(['In Dev', 'In Dev', 'In Dev']);
  });
});

describe('a stage said by a label, for each story', () => {
  const stageLabels = { committed: 'rf-committed', proposed: 'rf-proposed' };
  const upstream = () => [
    story('CLAIM-12', '[And] Status polling', 'Backlog', { labels: ['rf-proposed'] }),
    story('CLAIM-13', '[iOS] Status polling', 'Backlog', { labels: ['rf-proposed', 'other'] }),
    story('CLAIM-14', '[Web] Status polling', 'Backlog', { labels: [] }),
  ];

  test('the list to confirm says exactly which labels each ticket gains and loses', async () => {
    const { moves, writes } = make(upstream(), {}, { stageLabels });
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'committed' }, ada));
    expect(asked.code).toBe('confirm_group');
    expect(asked.members.map((m) => [m.key, m.from, m.labels])).toEqual([
      ['CLAIM-12', 'proposed', { add: ['rf-committed'], remove: ['rf-proposed'] }],
      ['CLAIM-13', 'proposed', { add: ['rf-committed'], remove: ['rf-proposed'] }],
      ['CLAIM-14', 'backlog', { add: ['rf-committed'], remove: [] }],
    ]);
    expect(writes()).toEqual([]);
  });

  test('confirmed, each ticket is given its labels, as the person', async () => {
    const { confirmed, writes, fake } = make(upstream(), {}, { stageLabels });
    const done = await confirmed('CLAIM-12', { stage: 'committed' });
    expect(writes().map((call) => [call.method, call.path])).toEqual([
      ['PUT', '/rest/api/3/issue/CLAIM-12'],
      ['PUT', '/rest/api/3/issue/CLAIM-13'],
      ['PUT', '/rest/api/3/issue/CLAIM-14'],
    ]);
    expect(fake.issue('CLAIM-13')?.fields.labels).toEqual(['other', 'rf-committed']);
    expect(done.now?.stage).toBe('committed');
  });

  test('labels that are no longer the ones confirmed are confirmed again', async () => {
    const { moves, fake, writes } = make(upstream(), {}, { stageLabels });
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'committed' }, ada));
    (fake.issue('CLAIM-14') as JiraIssue).fields.labels = ['rf-proposed'];
    const again = await refusal(
      moves.moveToStage(
        'CLAIM-12',
        {
          stage: 'committed',
          confirmMembers: asked.members.map((m) => m.key),
          confirmPlan: asked.plan ?? '',
        },
        ada,
      ),
    );
    expect(again.code).toBe('confirm_group');
    expect(again.members[2]?.labels).toEqual({ add: ['rf-committed'], remove: ['rf-proposed'] });
    expect(writes()).toEqual([]);
  });

  test('a label that fails after the status changed stops the move and says what was done to that ticket', async () => {
    const issues = upstream().map((issue) => ({
      ...issue,
      fields: { ...issue.fields, status: { name: 'Planning' }, labels: [] },
    }));
    const { moves, fake, writes } = make(issues, {}, { stageLabels });
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'committed' }, ada));
    fake.failWhen((call) => call.method === 'PUT' && call.path.endsWith('CLAIM-13'), 403);
    const partial = await refusal(
      moves.moveToStage(
        'CLAIM-12',
        {
          stage: 'committed',
          confirmMembers: asked.members.map((m) => m.key),
          confirmPlan: asked.plan ?? '',
        },
        ada,
      ),
    );
    expect([partial.code, partial.wrote]).toEqual(['move_partial', true]);
    expect(partial.members.map((m) => m.outcome)).toEqual(['moved', 'partial', 'not_attempted']);
    expect(partial.members[1]?.written).toBe('The status was changed to "Backlog".');
    expect(writes().some((call) => call.path.includes('CLAIM-14'))).toBe(false);
  });
});

describe('a bound on what one person asks of Jira', () => {
  test('every request made as the person is counted, and reading the stories costs the pages it took', async () => {
    const { confirmed, asPerson, shared } = make();
    const budget = budgetOf(1000);
    await confirmed('CLAIM-12', { stage: 'in-build' }, ada, budget);
    const pages = shared().filter((call) => call.path === '/rest/api/3/search/jql').length;
    // Two requests (the list, then the move): each read the stories once, in one page here.
    expect(pages).toBe(2);
    expect(1000 - budget.left).toBe(asPerson().length + pages);
  });

  test('a reading of many pages costs every one of them', async () => {
    const { moves, shared } = make(board(), { pageSize: 2 });
    const budget = budgetOf(1000);
    await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada, budget));
    const pages = shared().filter((call) => call.path === '/rest/api/3/search/jql').length;
    expect(pages).toBeGreaterThan(2);
    // The story named, then each of the others and each one's transitions: six as the person.
    expect(1000 - budget.left).toBe(6 + pages);
  });

  test('past it, nothing more is asked and nothing is written', async () => {
    const { moves, writes, asPerson } = make();
    const refused = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada, budgetOf(4)));
    expect(refused.code).toBe('too_many_requests');
    expect(writes()).toEqual([]);
    expect(asPerson().length).toBeLessThanOrEqual(4);
  });

  test('what the writes need is taken whole before the first of them, so a move is never cut short by it', async () => {
    const { moves, writes, statusOf } = make();
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    // The dry pass takes seven (one page of stories and six as the person). Each ticket's write
    // then needs three: read it again, change it, read it back. Eight is one short of all three.
    const budget = budgetOf(7 + 8);
    const refused = await refusal(
      moves.moveToStage(
        'CLAIM-12',
        { stage: 'in-build', confirmMembers: asked.members.map((m) => m.key), confirmPlan: asked.plan ?? '' },
        ada,
        budget,
      ),
    );
    expect([refused.code, refused.wrote]).toEqual(['too_many_requests', false]);
    expect(writes()).toEqual([]);
    expect(statusOf('CLAIM-12')).toBe('Planning');
    expect(budget.left).toBe(8);
  });

  test('what was taken for writes that were then not made is given back', async () => {
    const { moves, fake, asPerson, shared } = make();
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    const before = asPerson().length + shared().filter((c) => c.path === '/rest/api/3/search/jql').length;
    fake.failWhen((call) => call.method === 'POST' && call.path.includes('CLAIM-12/transitions'), 403);
    const budget = budgetOf(1000);
    await refusal(
      moves.moveToStage(
        'CLAIM-12',
        { stage: 'in-build', confirmMembers: asked.members.map((m) => m.key), confirmPlan: asked.plan ?? '' },
        ada,
        budget,
      ),
    );
    const made =
      asPerson().length + shared().filter((c) => c.path === '/rest/api/3/search/jql').length - before;
    // Stopped at the first ticket: what the other two would have needed is not counted.
    expect(1000 - budget.left).toBe(made);
  });

  test('a slice of one story is counted too, and never cut short between its status and its label', async () => {
    const stageLabels = { committed: 'rf-committed' };
    const { moves, writes } = make([story('CLAIM-20', 'On its own', 'Planning')], {}, { stageLabels });
    // One page of stories, the story and its transitions: three. Its writes need three more.
    const refused = await refusal(
      moves.moveToStage('CLAIM-20', { stage: 'committed', confirmLabels: true }, ada, budgetOf(3 + 2)),
    );
    expect([refused.code, refused.wrote]).toEqual(['too_many_requests', false]);
    expect(writes()).toEqual([]);
  });
});

describe('a story whose title names no platform', () => {
  test('is moved with no fresh reading of the stories: what the boards already share says whether they show it', async () => {
    const { moves, tracker, scans, statusOf } = make();
    await tracker.listSlices({});
    const before = scans();
    await moves.moveToStage('CLAIM-20', { stage: 'in-build' }, ada);
    expect(scans()).toBe(before);
    expect(statusOf('CLAIM-20')).toBe('In Dev');
  });

  test('with nothing held, the stories are read once as a board would read them, and that reading is then shared', async () => {
    const { moves, scans } = make([story('CLAIM-20', 'On its own'), story('CLAIM-22', 'Another on its own')]);
    await moves.moveToStage('CLAIM-20', { stage: 'in-build' }, ada);
    expect(scans()).toBe(1);
    await moves.moveToStage('CLAIM-22', { stage: 'in-build' }, ada);
    expect(scans()).toBe(1);
  });

  test('never uses up the fresh readings that slices of several stories need', async () => {
    const { moves, statusOf } = make();
    for (let i = 0; i < 8; i += 1) {
      await moves.moveToStage('CLAIM-20', { stage: i % 2 ? 'planning' : 'in-build' }, ada);
    }
    expect((await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada))).code).toBe(
      'confirm_group',
    );
    expect(statusOf('CLAIM-20')).toBe('Planning');
  });

  test('a title that does name one is never taken for one that does not: it is asked about afresh', async () => {
    const { moves, tracker, scans } = make();
    await tracker.listSlices({});
    const before = scans();
    await moves.moveToStage('CLAIM-21', { stage: 'in-build' }, ada);
    expect(scans()).toBe(before + 1);
  });
});

describe('too many fresh readings', () => {
  test('past the bound for everyone together, a move is refused in fixed words with nothing read or written', async () => {
    const { moves, scans, writes } = make();
    for (let i = 0; i < 6; i += 1) {
      expect((await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada))).code).toBe(
        'confirm_group',
      );
    }
    const before = scans();
    const busy = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    expect([busy.code, busy.wrote]).toEqual(['grouping_busy', false]);
    expect((await refusal(moves.rank('CLAIM-12', { before: 'CLAIM-20' }, ada))).code).toBe('grouping_busy');
    expect(scans()).toBe(before);
    expect(writes()).toEqual([]);
  });
});

describe('one move of a slice at a time', () => {
  const confirmation = async (h: ReturnType<typeof make>) => {
    const asked = await refusal(h.moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    return { confirmMembers: asked.members.map((m) => m.key), confirmPlan: asked.plan ?? '' };
  };

  test('a second request for a slice that is being moved is refused at once, and writes nothing', async () => {
    const h = make();
    const confirmed = await confirmation(h);
    const first = h.moves.moveToStage('CLAIM-12', { stage: 'in-build', ...confirmed }, ada);
    const second = await refusal(h.moves.moveToStage('CLAIM-12', { stage: 'in-build', ...confirmed }, ada));
    expect([second.code, second.wrote]).toEqual(['slice_busy', false]);
    const done = await first;
    expect(done.members?.map((m) => m.outcome)).toEqual(['moved', 'moved', 'moved']);
    // Each ticket was changed once, by the first.
    expect(h.writes().map((call) => call.path)).toEqual([
      '/rest/api/3/issue/CLAIM-12/transitions',
      '/rest/api/3/issue/CLAIM-13/transitions',
      '/rest/api/3/issue/CLAIM-14/transitions',
    ]);
  });

  test('so is a reordering of it, or one against it, while it is being moved', async () => {
    const h = make();
    const confirmed = await confirmation(h);
    const first = h.moves.moveToStage('CLAIM-12', { stage: 'in-build', ...confirmed }, ada);
    expect((await refusal(h.moves.rank('CLAIM-12', { before: 'CLAIM-20' }, ada))).code).toBe('slice_busy');
    expect((await refusal(h.moves.rank('CLAIM-20', { before: 'CLAIM-12' }, ada))).code).toBe('slice_busy');
    await first;
    expect(h.writes().some((call) => call.path.includes('/rank'))).toBe(false);
  });

  test('it is free again once the move has ended, however it ended', async () => {
    const h = make();
    const confirmed = await confirmation(h);
    h.fake.failWhen((call) => call.method === 'POST' && call.path.includes('CLAIM-12/transitions'), 403);
    expect(
      (await refusal(h.moves.moveToStage('CLAIM-12', { stage: 'in-build', ...confirmed }, ada))).code,
    ).toBe('group_refused');
    const done = await h.moves.moveToStage('CLAIM-12', { stage: 'in-build', ...confirmed }, ada);
    expect(done.members?.map((m) => m.outcome)).toEqual(['moved', 'moved', 'moved']);
    await h.moves.rank('CLAIM-12', { before: 'CLAIM-20' }, ada);
  });

  /** Runs `change` at the moment the first ticket's transition is asked for. */
  const meanwhile = (h: ReturnType<typeof make>, change: () => void) =>
    h.fake.failWhen((call) => {
      if (call.method === 'POST' && call.path.includes('CLAIM-12/transitions')) change();
      return false;
    }, 500);

  test('a ticket somebody moved to the stage in the meantime counts as done, and is not sent again', async () => {
    const h = make();
    const confirmed = await confirmation(h);
    meanwhile(h, () => {
      (h.fake.issue('CLAIM-13') as JiraIssue).fields.status = { name: 'In Dev' };
    });
    const done = await h.moves.moveToStage('CLAIM-12', { stage: 'in-build', ...confirmed }, ada);
    expect(done.members?.map((m) => [m.key, m.outcome])).toEqual([
      ['CLAIM-12', 'moved'],
      ['CLAIM-13', 'already'],
      ['CLAIM-14', 'moved'],
    ]);
    expect(h.writes().map((call) => call.path)).toEqual([
      '/rest/api/3/issue/CLAIM-12/transitions',
      '/rest/api/3/issue/CLAIM-14/transitions',
    ]);
  });

  test('a ticket changed to something the list did not expect stops the move, with the truthful account', async () => {
    const h = make();
    const confirmed = await confirmation(h);
    meanwhile(h, () => {
      (h.fake.issue('CLAIM-13') as JiraIssue).fields.status = { name: 'In QA' };
    });
    const partial = await refusal(h.moves.moveToStage('CLAIM-12', { stage: 'in-build', ...confirmed }, ada));
    expect([partial.code, partial.wrote]).toEqual(['move_partial', true]);
    expect(partial.members.map((m) => [m.key, m.outcome, m.reason])).toEqual([
      ['CLAIM-12', 'moved', null],
      ['CLAIM-13', 'failed', 'changed_meanwhile'],
      ['CLAIM-14', 'not_attempted', null],
    ]);
    expect(h.writes().map((call) => call.path)).toEqual(['/rest/api/3/issue/CLAIM-12/transitions']);
    expect(h.statusOf('CLAIM-13')).toBe('In QA');
  });

  test('a ticket that can no longer be read just before its turn is not changed, and the move stops', async () => {
    const h = make();
    const confirmed = await confirmation(h);
    let reads = 0;
    h.fake.failWhen((call) => {
      if (call.method === 'GET' && call.path.includes('/issue/CLAIM-13?')) reads += 1;
      // Its first reading is the dry pass; its second is the one just before its write.
      return reads === 2;
    }, 404);
    const partial = await refusal(h.moves.moveToStage('CLAIM-12', { stage: 'in-build', ...confirmed }, ada));
    expect(partial.members.map((m) => [m.outcome, m.reason])).toEqual([
      ['moved', null],
      ['failed', 'issue_not_found'],
      ['not_attempted', null],
    ]);
    expect(h.statusOf('CLAIM-13')).toBe('Planning');
  });
});

describe('Jira too busy to make a change', () => {
  test('a 429 on a write is a change not made: said as refused for now, never as perhaps made', async () => {
    const h = make();
    const asked = await refusal(h.moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    h.fake.failWhen((call) => call.method === 'POST' && call.path.includes('CLAIM-13/transitions'), 429);
    const partial = await refusal(
      h.moves.moveToStage(
        'CLAIM-12',
        { stage: 'in-build', confirmMembers: asked.members.map((m) => m.key), confirmPlan: asked.plan ?? '' },
        ada,
      ),
    );
    expect(partial.members.map((m) => [m.outcome, m.reason])).toEqual([
      ['moved', null],
      ['failed', 'jira_busy'],
      ['not_attempted', null],
    ]);
    expect(h.statusOf('CLAIM-13')).toBe('Planning');
    // And for one issue on its own: refused, with nothing written.
    const single = make();
    single.fake.failWhen((call) => call.method === 'POST' && call.path.endsWith('/transitions'), 429);
    const refused = await refusal(single.moves.moveToStage('CLAIM-20', { stage: 'in-build' }, ada));
    expect([refused.code, refused.wrote]).toEqual(['jira_busy', false]);
  });
});

describe('stories are never moved against the direction of the move', () => {
  const at = (statuses: Record<string, string>) =>
    board().map((issue) =>
      statuses[issue.key]
        ? { ...issue, fields: { ...issue.fields, status: { name: statuses[issue.key] } } }
        : issue,
    );

  test('forward: a story beyond the stage is left as it is, listed with why, and never written', async () => {
    const { moves, confirmed, writes, statusOf } = make(at({ 'CLAIM-13': 'In QA', 'CLAIM-14': 'Released' }));
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    expect(asked.code).toBe('confirm_group');
    expect(brief(asked.members).map((m) => [m[0], m[2], m[4], m[5]])).toEqual([
      ['CLAIM-12', 'planning', 'will_move', null],
      ['CLAIM-13', 'in-testing', 'left', null],
      ['CLAIM-14', 'released', 'left', null],
    ]);
    const done = await confirmed('CLAIM-12', { stage: 'in-build' });
    expect(writes().map((call) => call.path)).toEqual(['/rest/api/3/issue/CLAIM-12/transitions']);
    expect(done.members?.map((m) => m.outcome)).toEqual(['moved', 'left', 'left']);
    expect(['CLAIM-13', 'CLAIM-14'].map(statusOf)).toEqual(['In QA', 'Released']);
    // The slice now stands where the least advanced of its stories does.
    expect(done.now?.stage).toBe('in-build');
  });

  test('backward: only the stories ahead of the stage move; one already there is left', async () => {
    const { moves, confirmed, writes } = make(
      at({ 'CLAIM-12': 'In QA', 'CLAIM-13': 'Proved', 'CLAIM-14': 'In QA' }),
    );
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    expect(asked.members.map((m) => [m.from, m.outcome])).toEqual([
      ['in-testing', 'will_move'],
      ['proved', 'will_move'],
      ['in-testing', 'will_move'],
    ]);
    await confirmed('CLAIM-12', { stage: 'in-build' });
    expect(writes()).toHaveLength(3);
  });

  test('a story where this board does not move a slice from is skipped, and does not stop the rest', async () => {
    const { moves, confirmed, writes, statusOf } = make(
      at({ 'CLAIM-12': 'In QA', 'CLAIM-13': 'Released', 'CLAIM-14': 'In QA' }),
    );
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    expect(asked.code).toBe('confirm_group');
    expect(asked.members.map((m) => [m.key, m.from, m.outcome])).toEqual([
      ['CLAIM-12', 'in-testing', 'will_move'],
      ['CLAIM-13', 'released', 'skipped'],
      ['CLAIM-14', 'in-testing', 'will_move'],
    ]);
    const done = await confirmed('CLAIM-12', { stage: 'in-build' });
    expect(done.members?.map((m) => m.outcome)).toEqual(['moved', 'skipped', 'moved']);
    expect(statusOf('CLAIM-13')).toBe('Released');
    expect(writes().some((call) => call.path.includes('CLAIM-13'))).toBe(false);
  });

  test('which are left and skipped is part of what was confirmed', async () => {
    const { moves, fake, writes } = make(at({ 'CLAIM-13': 'In QA' }));
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    // The story that was to be left is moved back behind the stage by somebody: it would now move too.
    (fake.issue('CLAIM-13') as JiraIssue).fields.status = { name: 'Planning' };
    const again = await refusal(
      moves.moveToStage(
        'CLAIM-12',
        { stage: 'in-build', confirmMembers: asked.members.map((m) => m.key), confirmPlan: asked.plan ?? '' },
        ada,
      ),
    );
    expect(again.code).toBe('confirm_group');
    expect(again.members[1]?.outcome).toBe('will_move');
    expect(writes()).toEqual([]);
  });

  test('with no story to move, it is said that every ticket is there or left, and nothing is written', async () => {
    const { moves, writes } = make(at({ 'CLAIM-12': 'In Dev', 'CLAIM-13': 'In QA', 'CLAIM-14': 'Released' }));
    const nothing = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    expect([nothing.code, nothing.wrote]).toEqual(['nothing_to_move', false]);
    expect(nothing.members.map((m) => m.outcome)).toEqual(['already', 'left', 'left']);
    expect(writes()).toEqual([]);
  });

  test('a story that should move and cannot still refuses them all before any write', async () => {
    const transitions = open.map((t) =>
      ['In Dev', 'Code Review'].includes(t.to) ? { ...t, onlyIssues: ['CLAIM-12'] } : t,
    );
    const { moves, writes } = make(at({ 'CLAIM-13': 'In QA' }), { transitions });
    const refused = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    expect(refused.code).toBe('group_refused');
    expect(refused.members.map((m) => [m.outcome, m.reason])).toEqual([
      ['will_move', null],
      ['left', null],
      ['refused', 'no_such_move'],
    ]);
    expect(writes()).toEqual([]);
  });

  test('a story left as it is is not asked about beyond being read: no transitions are looked up for it', async () => {
    const { moves, asPerson } = make(at({ 'CLAIM-13': 'In QA' }));
    await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    expect(asPerson().some((call) => call.path.includes('CLAIM-13/transitions'))).toBe(false);
  });
});

describe('each ticket is listed with what it is', () => {
  test('its title and its status in Jira, as one bounded line of text each', async () => {
    const issues = board();
    (issues[1] as JiraIssue).fields.summary = `[iOS] Status polling\n${'x'.repeat(400)}`;
    // The grouping goes by the title, so the long one is a slice of its own here: ask about the two left.
    const { moves } = make(issues);
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build' }, ada));
    expect(asked.members.map((m) => [m.key, m.title, m.status])).toEqual([
      ['CLAIM-12', '[And] Status polling', 'Planning'],
      ['CLAIM-14', '[Web] Status polling', 'Planning'],
    ]);
    const long = await refusal(
      moves.moveToStage('CLAIM-13', { stage: 'in-build', confirmMembers: ['CLAIM-99'] }, ada),
    );
    expect(long.members[0]?.title).toHaveLength(300);
    expect(long.members[0]?.title).not.toContain('\n');
  });
});

describe('rank, together', () => {
  const rankOf = (fake: ReturnType<typeof make>['fake'], key: string) =>
    String(fake.issue(key)?.fields[RANK_FIELD]);
  const order = (fake: ReturnType<typeof make>['fake'], keys: string[]) =>
    [...keys].sort((a, b) => (rankOf(fake, a) < rankOf(fake, b) ? -1 : 1));
  const all = ['CLAIM-12', 'CLAIM-13', 'CLAIM-14', 'CLAIM-20', 'CLAIM-21', 'CLAIM-30', 'CLAIM-31'];

  test('a slice of several stories is ranked as one block, in one call, in their own order', async () => {
    const issues = board();
    // Their order in Jira is not their key order: 14 is ranked above 12, and 13 last.
    (issues[2] as JiraIssue).fields[RANK_FIELD] = '0|r00011:';
    (issues[1] as JiraIssue).fields[RANK_FIELD] = '0|r00029:';
    const { moves, fake, writes } = make(issues);
    const done = await moves.rank('CLAIM-12', { after: 'CLAIM-20' }, ada);
    expect(writes()).toHaveLength(1);
    expect(writes()[0]).toMatchObject({
      method: 'PUT',
      path: '/rest/agile/1.0/issue/rank',
      body: { issues: ['CLAIM-14', 'CLAIM-12', 'CLAIM-13'], rankAfterIssue: 'CLAIM-20' },
    });
    expect(writes()[0]?.headers.authorization).toBe(ADA_AUTH);
    expect(order(fake, all)).toEqual([
      'CLAIM-20',
      'CLAIM-14',
      'CLAIM-12',
      'CLAIM-13',
      'CLAIM-21',
      'CLAIM-30',
      'CLAIM-31',
    ]);
    expect(done.written).toBe(
      'CLAIM-14, CLAIM-12 and CLAIM-13 were put just after CLAIM-20 in the order of rank.',
    );
  });

  test('before a slice of several stories is before the best ranked of them; after, after the worst', async () => {
    const issues = board();
    // The anchor slice (30, 31) has 31 ranked above 30.
    (issues[6] as JiraIssue).fields[RANK_FIELD] = '0|r00025:';
    const first = make(issues.map((issue) => ({ ...issue, fields: { ...issue.fields } })));
    await first.moves.rank('CLAIM-12', { before: 'CLAIM-30' }, ada);
    expect(first.writes()[0]?.body).toMatchObject({ rankBeforeIssue: 'CLAIM-31' });
    const second = make(issues.map((issue) => ({ ...issue, fields: { ...issue.fields } })));
    await second.moves.rank('CLAIM-20', { after: 'CLAIM-30' }, ada);
    expect(second.writes()[0]?.body).toMatchObject({ issues: ['CLAIM-20'], rankAfterIssue: 'CLAIM-30' });
    // The whole block lands on the right side of every story of the anchor.
    expect(order(first.fake, ['CLAIM-12', 'CLAIM-13', 'CLAIM-14', 'CLAIM-31', 'CLAIM-30'])).toEqual([
      'CLAIM-12',
      'CLAIM-13',
      'CLAIM-14',
      'CLAIM-31',
      'CLAIM-30',
    ]);
  });

  test('every story of both is read as the person first; one they cannot see refuses it with nothing written', async () => {
    const { moves, asPerson, writes } = make();
    await moves.rank('CLAIM-30', { before: 'CLAIM-12' }, ada);
    const read = asPerson()
      .filter((call) => call.method === 'GET')
      .map((call) => call.path.match(/issue\/(CLAIM-\d+)\?/)?.[1]);
    for (const key of ['CLAIM-30', 'CLAIM-31', 'CLAIM-12', 'CLAIM-13', 'CLAIM-14'])
      expect(read).toContain(key);
    const hidden = make();
    expect((await refusal(hidden.moves.rank('CLAIM-12', { before: 'CLAIM-20' }, cy))).code).toBe(
      'issue_not_found',
    );
    expect((await refusal(hidden.moves.rank('CLAIM-20', { before: 'CLAIM-12' }, cy))).code).toBe(
      'issue_not_found',
    );
    expect(hidden.writes()).toEqual([]);
    expect(writes()).toHaveLength(1);
  });

  test('a story of a slice is neither ranked on its own nor ranked against; nor a slice against itself', async () => {
    const { moves, writes } = make();
    expect((await refusal(moves.rank('CLAIM-13', { before: 'CLAIM-20' }, ada))).code).toBe('move_the_slice');
    expect((await refusal(moves.rank('CLAIM-20', { before: 'CLAIM-13' }, ada))).code).toBe('move_the_slice');
    expect((await refusal(moves.rank('CLAIM-12', { before: 'CLAIM-12' }, ada))).code).toBe('bad_issue_key');
    expect(writes()).toEqual([]);
  });

  test('the stories are read afresh, and when they cannot be nothing is ranked', async () => {
    const { moves, fake, scans, writes } = make();
    const before = scans();
    await moves.rank('CLAIM-12', { before: 'CLAIM-20' }, ada);
    expect(scans()).toBe(before + 1);
    fake.failWhen((call) => call.path === '/rest/api/3/search/jql', 503);
    expect((await refusal(moves.rank('CLAIM-12', { after: 'CLAIM-20' }, ada))).code).toBe(
      'grouping_unavailable',
    );
    expect(writes()).toHaveLength(1);
  });

  test('a rank Jira accepted is made even when it cannot be read back', async () => {
    const { moves, fake } = make();
    let written = false;
    fake.failWhen((call) => {
      if (call.method === 'PUT') written = true;
      return written && call.method === 'GET';
    }, 503);
    const done = await moves.rank('CLAIM-12', { before: 'CLAIM-20' }, ada);
    expect(done.now).toBeNull();
    expect(done.written).toContain('just before CLAIM-20');
  });

  test('Jira ranking only some of the block: the stories it ranked and did not are named', async () => {
    const { moves, fake } = make(board(), { rankRefuses: ['CLAIM-13'] });
    const partial = await refusal(moves.rank('CLAIM-12', { before: 'CLAIM-20' }, ada));
    expect([partial.code, partial.wrote]).toEqual(['move_partial', true]);
    expect(partial.partial).toEqual({
      done: 'CLAIM-12 and CLAIM-14 were reordered.',
      notDone: 'CLAIM-13 was not.',
    });
    expect(JSON.stringify(partial.partial)).not.toContain('secret');
    // What it said is what it did: the two went before CLAIM-20, and the third stayed where it was.
    expect(order(fake, ['CLAIM-12', 'CLAIM-14', 'CLAIM-20', 'CLAIM-13'])).toEqual([
      'CLAIM-13',
      'CLAIM-12',
      'CLAIM-14',
      'CLAIM-20',
    ]);
  });

  test('when Jira says it ranked none of them, nothing was changed and it is a plain refusal', async () => {
    const { moves } = make(board(), { rankRefuses: ['CLAIM-12', 'CLAIM-13', 'CLAIM-14'] });
    const refused = await refusal(moves.rank('CLAIM-12', { before: 'CLAIM-20' }, ada));
    expect([refused.code, refused.wrote]).toEqual(['jira_conflict', false]);
  });

  test('an answer that does not say which is never guessed at: it is not known which, or whether any', async () => {
    for (const body of [
      undefined,
      { entries: [{ issueKey: 'CLAIM-12', status: 200 }] },
      { entries: [{ issueKey: 'CLAIM-99', status: 200 }, { issueKey: 'CLAIM-12' }, 7] },
      { entries: 'no' },
    ]) {
      const { moves, fake } = make();
      if (body === undefined) fake.failWhen((call) => call.method === 'PUT', 207);
      else fake.failNextRank(207, body);
      const partial = await refusal(moves.rank('CLAIM-12', { before: 'CLAIM-20' }, ada));
      expect([partial.code, partial.wrote]).toEqual(['move_partial', true]);
      expect(partial.partial).toEqual({
        done: 'Jira answered that it did not reorder every story of this slice.',
        notDone: 'It is not known which were reordered, or whether any was.',
      });
    }
  });

  test('its requests are counted against the bound, and past it nothing is written', async () => {
    const { moves, writes } = make();
    // One page of stories and five tickets read: six. The write and the reading back need two more.
    const budget = budgetOf(7);
    expect((await refusal(moves.rank('CLAIM-12', { before: 'CLAIM-30' }, ada, budget))).code).toBe(
      'too_many_requests',
    );
    expect(writes()).toEqual([]);
    expect(budget.left).toBe(1);
  });
});

describe('held: a move asked for only to know what it would come to', () => {
  test('a confirmed list that is held writes nothing, and says a comment is needed', async () => {
    const { moves, writes, statusOf } = make();
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'in-build', hold: true }, ada));
    // Not yet confirmed: the list comes first, as it does without the hold.
    expect(asked.code).toBe('confirm_group');
    const held = await refusal(
      moves.moveToStage(
        'CLAIM-12',
        {
          stage: 'in-build',
          hold: true,
          confirmMembers: asked.members.map((m) => m.key),
          confirmPlan: asked.plan ?? '',
        },
        ada,
      ),
    );
    expect(held.code).toBe('comment_needed');
    expect(held.wrote).toBe(false);
    expect(writes()).toEqual([]);
    expect(['CLAIM-12', 'CLAIM-13', 'CLAIM-14'].map(statusOf)).toEqual(['Planning', 'Planning', 'Planning']);
  });
});

describe('claiming a slice shown from several stories', () => {
  const teams = [
    { id: 'team-claims', name: 'claims' },
    { id: 'team-sales', name: 'sales' },
  ];
  const claim = { team: 'claims', owner: 'Ada Lovelace' };
  const make2 = () => {
    const made = make(
      board().map((issue) =>
        ['CLAIM-12', 'CLAIM-13', 'CLAIM-14'].includes(issue.key)
          ? { ...issue, fields: { ...issue.fields, status: { name: 'Committed' } } }
          : issue,
      ),
      { teams },
      {
        owningTeamField: TEAM_FIELD,
        sliceOwnerField: 'customfield_10077',
        statusMap: { ...statusMap, Committed: 'committed' },
      },
    );
    return made;
  };

  test('asks for the list first, writes nothing, and then writes every story as the person', async () => {
    const { moves, writes, confirmed, fake } = make2();
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'specifying', claim }, ada));
    expect(asked.code).toBe('confirm_group');
    expect(writes()).toEqual([]);
    await confirmed('CLAIM-12', { stage: 'specifying', claim });
    const sent = writes().map((call) => `${call.method} ${call.path}`);
    expect(sent).toEqual(
      ['CLAIM-12', 'CLAIM-13', 'CLAIM-14'].flatMap((key) => [
        `PUT /rest/api/3/issue/${key}`,
        `POST /rest/api/3/issue/${key}/transitions`,
      ]),
    );
    for (const key of ['CLAIM-12', 'CLAIM-13', 'CLAIM-14']) {
      expect(fake.issue(key)?.fields[TEAM_FIELD]).toEqual({ id: 'team-claims', name: 'claims' });
    }
  });

  test('one story that another team has stops the claim before anything is written', async () => {
    const { moves, writes, fake } = make2();
    const held = fake.issue('CLAIM-13');
    if (held) held.fields[TEAM_FIELD] = { id: 'team-sales', name: 'sales' };
    const asked = await refusal(moves.moveToStage('CLAIM-12', { stage: 'specifying', claim }, ada));
    expect(asked.code).toBe('group_refused');
    expect(asked.members.find((member) => member.key === 'CLAIM-13')?.reason).toBe('owning_team_taken');
    expect(writes()).toEqual([]);
  });

  test('a team another sets on a later story while the claim runs is not written over', async () => {
    const { fake, confirmed, writes } = make2();
    let set = false;
    fake.failWhen((call) => {
      if (!set && call.method === 'POST' && call.path.endsWith('/CLAIM-12/transitions')) {
        set = true;
        const later = fake.issue('CLAIM-13');
        if (later) later.fields[TEAM_FIELD] = { id: 'team-sales', name: 'sales' };
      }
      return false;
    }, 500);
    const stopped = await refusal(confirmed('CLAIM-12', { stage: 'specifying', claim }));
    expect(set).toBe(true);
    expect(stopped.code).toBe('move_partial');
    expect(fake.issue('CLAIM-13')?.fields[TEAM_FIELD]).toEqual({ id: 'team-sales', name: 'sales' });
    expect(writes().some((call) => call.path === '/rest/api/3/issue/CLAIM-13')).toBe(false);
  });

  test('a claim made again after a part of it was made claims only the stories left', async () => {
    const { fake, confirmed } = make2();
    let broken = true;
    fake.failWhen(
      (call) => broken && call.method === 'POST' && call.path.endsWith('/CLAIM-13/transitions'),
      500,
    );
    const partial = await refusal(confirmed('CLAIM-12', { stage: 'specifying', claim }));
    expect(partial.code).toBe('move_partial');
    broken = false;
    // CLAIM-12 is now started: the retry passes it over instead of refusing the whole claim.
    await confirmed('CLAIM-12', { stage: 'specifying', claim });
    for (const key of ['CLAIM-12', 'CLAIM-13', 'CLAIM-14']) {
      expect(fake.issue(key)?.fields[TEAM_FIELD]).toEqual({ id: 'team-claims', name: 'claims' });
      expect(fake.issue(key)?.fields.status).not.toEqual({ name: 'Committed' });
    }
  });

  test('a slice with some stories already started claims the ones that are not', async () => {
    const { fake, confirmed, writes } = make2();
    const ahead = fake.issue('CLAIM-12');
    if (ahead) ahead.fields.status = { name: 'In Dev' };
    await confirmed('CLAIM-12', { stage: 'specifying', claim });
    expect(fake.issue('CLAIM-13')?.fields[TEAM_FIELD]).toEqual({ id: 'team-claims', name: 'claims' });
    expect(fake.issue('CLAIM-14')?.fields[TEAM_FIELD]).toEqual({ id: 'team-claims', name: 'claims' });
    expect(writes().some((call) => call.path === '/rest/api/3/issue/CLAIM-12')).toBe(false);
  });
});
