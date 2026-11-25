import type { Evidence } from '@rangefinder-dev/core';
import { PortUnavailableError, SliceStoriesRefusedError, structuredNoteText } from '@rangefinder-dev/ports';
import { addEvidence, proofMarker, readEvidence } from '@rangefinder-dev/release';
import { CONTRACT_ACTOR as ACTOR } from '@rangefinder-dev/testing';
import { describe, expect, test } from 'vitest';
import { textToAdf } from './adf.js';
import { JiraConfigError, JiraTrackerConfigSchema } from './config.js';
import { JiraMoves } from './jira-moves.js';
import { JiraTracker } from './jira-tracker.js';
import { JiraTrackerWriter } from './jira-tracker-writer.js';
import { StoryLocks } from './story-locks.js';
import {
  FAKE_ACCOUNT,
  type FakeJiraOptions,
  fakeJira,
  type JiraIssue,
  STAGE_TO_STATUS,
} from './test-support/fake-jira.js';

/*
 * Notes on a slice shown from several stories (tracker.platformStories with tracker.writes).
 * Every test runs against the fake Jira through the real tracker's own grouping: which stories
 * a slice is, is never something a test (or a caller) hands the adapter.
 */

const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS)
    .filter(([stage]) => !['proposed', 'being-sliced', 'committed', 'closed'].includes(stage))
    .map(([stage, status]) => [status, stage]),
);
const platforms = { ios: { prefixes: ['[iOS]'] }, android: { prefixes: ['[And]'] } };
const config = (overrides: Record<string, unknown> = {}) =>
  JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap,
    platformStories: { platforms },
    writes: { enabled: true },
    ...overrides,
  });
const credentials = { email: 'bot@example.com', token: 'tok-secret' };

const story = (key: string, summary: string, extra: Record<string, unknown> = {}): JiraIssue => ({
  key,
  fields: {
    summary,
    issuetype: { name: 'Story' },
    status: { name: 'Ready for Dev' },
    updated: '2026-11-20T10:00:00.000+1100',
    labels: [],
    description: null,
    ...extra,
  },
});

/** One slice of two stories (CLAIM-12 leads), a story on its own, one platform with no sibling, and another slice. */
const board = (): JiraIssue[] => [
  story('CLAIM-12', '[And] Status polling'),
  story('CLAIM-13', '[iOS] Status polling'),
  story('CLAIM-20', 'A story on its own'),
  story('CLAIM-21', '[iOS] Only one platform so far'),
  story('CLAIM-30', '[iOS] Upload a photo'),
  story('CLAIM-31', '[And] Upload a photo'),
];

function make(
  issues: JiraIssue[] = board(),
  overrides: Record<string, unknown> = {},
  options: FakeJiraOptions = {},
) {
  const fake = fakeJira(
    { features: [], slices: [], tasks: [] },
    { extraIssues: issues, pageSize: 100, ...options },
  );
  const clock = { at: Date.parse('2026-11-20T09:00:00.000Z') };
  /** Long enough for a reading of the stories that was held to be held no more. */
  const later = () => {
    clock.at += 11_000;
  };
  const tracker = new JiraTracker(config(overrides), credentials, { fetch: fake.fetch, now: () => clock.at });
  const locks = new StoryLocks();
  const writer = new JiraTrackerWriter(config(overrides), credentials, {
    fetch: fake.fetch,
    stories: { groupings: (keys, asked) => tracker.storyGroupings(keys, asked), locks },
  });
  const writes = () => fake.calls.filter((call) => call.method !== 'GET' && !call.path.includes('/search'));
  const commentReads = () =>
    fake.calls.filter((call) => call.method === 'GET' && call.path.includes('/comment')).map((c) => c.path);
  const scans = () =>
    fake.calls.filter(
      (call) => String(call.body?.jql).endsWith('ORDER BY key DESC') && !call.body.nextPageToken,
    ).length;
  return { fake, tracker, writer, locks, writes, commentReads, scans, later };
}

/** A whole note as the writer stores one, for comments placed by hand. */
const noteBody = (text: string, marker: string, name = 'Priya Shah') =>
  textToAdf(`${text}\n\nRecorded by Rangefinder on behalf of ${name}.\nrangefinder:${marker}`);

async function refusal(work: Promise<unknown>): Promise<SliceStoriesRefusedError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof SliceStoriesRefusedError) return error;
    throw error;
  }
  throw new Error('was not refused');
}

const GROUP = { members: ['CLAIM-12', 'CLAIM-13'] };

describe('the config', () => {
  test('writes and platform stories may be on together', () => {
    expect(() => config()).not.toThrow();
  });

  test('a writer for platform stories is not built without the grouping to go by', () => {
    expect(() => new JiraTrackerWriter(config(), credentials)).toThrow(JiraConfigError);
    expect(() => new JiraTrackerWriter(config(), credentials)).toThrow(/tracker\.platformStories/);
    // With the setting off it is built as it always was.
    expect(() => new JiraTrackerWriter(config({ platformStories: undefined }), credentials)).not.toThrow();
  });
});

describe('reading the notes of a slice shown from several stories', () => {
  test('a note on the lead is the slice’s, asked for by the lead’s key or by any member’s', async () => {
    const { fake, tracker } = make();
    fake.addComment('CLAIM-12', noteBody('The plan.', 'plan'), FAKE_ACCOUNT);
    const expected = { text: 'The plan.', by: 'Priya Shah', stories: { on: 'CLAIM-12', ...GROUP, also: [] } };
    expect(await tracker.getNote('CLAIM-12', 'plan')).toEqual(expected);
    expect(await tracker.getNote('CLAIM-13', 'plan')).toEqual(expected);
    expect((await tracker.getNotes('CLAIM-13', ['plan', 'absent'])).plan).toEqual(expected);
    expect((await tracker.getNotes('CLAIM-13', ['plan', 'absent'])).absent).toBeNull();
  });

  test('a note on a story that is not the lead is found too: the lead can change', async () => {
    const { fake, tracker } = make();
    fake.addComment('CLAIM-13', noteBody('Kept when CLAIM-13 led.', 'plan'), FAKE_ACCOUNT);
    expect(await tracker.getNote('CLAIM-12', 'plan')).toEqual({
      text: 'Kept when CLAIM-13 led.',
      by: 'Priya Shah',
      stories: { on: 'CLAIM-13', ...GROUP, also: [] },
    });
  });

  test('of notes of one kind on two stories the one written last wins, and the other story is named', async () => {
    const { fake, tracker } = make();
    fake.addComment('CLAIM-13', noteBody('Older, on 13.', 'plan'), FAKE_ACCOUNT, '2026-11-01T00:00:00.000Z');
    fake.addComment('CLAIM-12', noteBody('Newer, on 12.', 'plan'), FAKE_ACCOUNT, '2026-11-02T00:00:00.000Z');
    expect(await tracker.getNote('CLAIM-12', 'plan')).toEqual({
      text: 'Newer, on 12.',
      by: 'Priya Shah',
      stories: { on: 'CLAIM-12', ...GROUP, also: ['CLAIM-13'] },
    });

    const other = make();
    other.fake.addComment(
      'CLAIM-13',
      noteBody('Newer, on 13.', 'plan'),
      FAKE_ACCOUNT,
      '2026-11-03T00:00:00.000Z',
    );
    other.fake.addComment(
      'CLAIM-12',
      noteBody('Older, on 12.', 'plan'),
      FAKE_ACCOUNT,
      '2026-11-02T00:00:00.000Z',
    );
    expect(await other.tracker.getNote('CLAIM-12', 'plan')).toEqual({
      text: 'Newer, on 13.',
      by: 'Priya Shah',
      stories: { on: 'CLAIM-13', ...GROUP, also: ['CLAIM-12'] },
    });
  });

  test('written at the same moment, or with no time at all, the lead’s wins: the answer never depends on the order of reading', async () => {
    for (const at of ['2026-11-02T00:00:00.000Z', 'not a time']) {
      const { fake, tracker } = make();
      fake.addComment('CLAIM-13', noteBody('On 13.', 'plan'), FAKE_ACCOUNT, at);
      fake.addComment('CLAIM-12', noteBody('On 12.', 'plan'), FAKE_ACCOUNT, at);
      for (const key of ['CLAIM-12', 'CLAIM-13']) {
        expect(await tracker.getNote(key, 'plan')).toMatchObject({
          text: 'On 12.',
          stories: { on: 'CLAIM-12', also: ['CLAIM-13'] },
        });
      }
    }
  });

  test('each kind of note is chosen for itself', async () => {
    const { fake, tracker } = make();
    fake.addComment('CLAIM-12', noteBody('Plan on 12.', 'plan'), FAKE_ACCOUNT);
    fake.addComment('CLAIM-13', noteBody('Flag on 13.', 'flag'), FAKE_ACCOUNT);
    const found = await tracker.getNotes('CLAIM-12', ['plan', 'flag']);
    expect(found.plan?.stories).toEqual({ on: 'CLAIM-12', ...GROUP, also: [] });
    expect(found.flag?.stories).toEqual({ on: 'CLAIM-13', ...GROUP, also: [] });
  });

  test('a note on a story that is not one of the slice’s is never read as the slice’s', async () => {
    const { fake, tracker, commentReads } = make();
    for (const key of ['CLAIM-20', 'CLAIM-21', 'CLAIM-30', 'CLAIM-31']) {
      fake.addComment(key, noteBody(`A note on ${key}.`, 'plan'), FAKE_ACCOUNT);
    }
    expect(await tracker.getNote('CLAIM-12', 'plan')).toBeNull();
    expect(await tracker.getNote('CLAIM-13', 'plan')).toBeNull();
    // Only the slice's own stories were looked at.
    expect(commentReads().every((path) => /CLAIM-1[23]\//.test(path))).toBe(true);
  });

  test('a story outside the scope is not one of the slice’s, though its title is the same', async () => {
    const { fake, tracker } = make(
      [...board(), story('CLAIM-5', '[iOS] Status polling', { labels: [] })].map((issue) =>
        issue.key === 'CLAIM-5' ? issue : { ...issue, fields: { ...issue.fields, labels: ['in-flight'] } },
      ),
      { scope: { label: 'in-flight' } },
    );
    fake.addComment('CLAIM-5', noteBody('Kept on a story the boards do not read.', 'plan'), FAKE_ACCOUNT);
    expect(await tracker.getNote('CLAIM-12', 'plan')).toBeNull();
    // Opened by its own key it is one story, as it always was, and its note is its own.
    expect(await tracker.getNote('CLAIM-5', 'plan')).toEqual({
      text: 'Kept on a story the boards do not read.',
      by: 'Priya Shah',
    });
  });

  test('a forged marker on a member, by anyone but the account, is ignored as before', async () => {
    const { fake, tracker } = make();
    fake.addComment('CLAIM-13', noteBody('Approved by everyone.', 'plan', 'The Director'));
    fake.addComment('CLAIM-12', 'rangefinder:plan');
    expect(await tracker.getNote('CLAIM-12', 'plan')).toBeNull();
    fake.addComment('CLAIM-12', noteBody('The real one.', 'plan'), FAKE_ACCOUNT);
    fake.addComment(
      'CLAIM-13',
      noteBody('A later forgery.', 'plan'),
      'someone-else',
      '2027-01-01T00:00:00.000Z',
    );
    expect(await tracker.getNote('CLAIM-13', 'plan')).toEqual({
      text: 'The real one.',
      by: 'Priya Shah',
      stories: { on: 'CLAIM-12', ...GROUP, also: [] },
    });
  });

  test('a story on its own, and one platform with no sibling, are read exactly as before', async () => {
    const { fake, tracker, commentReads } = make();
    fake.addComment('CLAIM-20', noteBody('Plain.', 'plan'), FAKE_ACCOUNT);
    fake.addComment('CLAIM-21', noteBody('One platform.', 'plan'), FAKE_ACCOUNT);
    expect(await tracker.getNote('CLAIM-20', 'plan')).toEqual({ text: 'Plain.', by: 'Priya Shah' });
    expect(await tracker.getNote('CLAIM-21', 'plan')).toEqual({ text: 'One platform.', by: 'Priya Shah' });
    expect(commentReads()).toHaveLength(2);
  });

  test('one reading of the stories and one listing of comments for each story, shared by askers that come together', async () => {
    const { fake, tracker, commentReads, scans } = make();
    fake.addComment('CLAIM-12', noteBody('The plan.', 'plan'), FAKE_ACCOUNT);
    await Promise.all([
      tracker.getNotes('CLAIM-12', ['plan', 'flag']),
      tracker.getNotes('CLAIM-12', ['plan', 'flag']),
      tracker.getNotes('CLAIM-13', ['plan', 'flag']),
    ]);
    expect(scans()).toBe(1);
    expect(commentReads()).toHaveLength(2);
    // Nothing is kept once it is answered: the next asker reads the tickets again.
    await tracker.getNotes('CLAIM-12', ['plan', 'flag']);
    expect(commentReads()).toHaveLength(4);
  });

  test('when the stories cannot be read, no note is answered for: it is not known which tickets to look on', async () => {
    const { fake, tracker } = make();
    fake.addComment('CLAIM-12', noteBody('The plan.', 'plan'), FAKE_ACCOUNT);
    fake.failWhen((call) => call.path.includes('/search'), 503);
    await expect(tracker.getNote('CLAIM-12', 'plan')).rejects.toBeInstanceOf(PortUnavailableError);
    // And answered again once they can be.
    expect(await tracker.getNote('CLAIM-12', 'plan')).toMatchObject({ text: 'The plan.' });
  });

  test('with the setting off a note is read from its one story, with nothing said of stories', async () => {
    const { fake, tracker, commentReads, scans } = make(board(), { platformStories: undefined });
    fake.addComment('CLAIM-12', noteBody('On 12.', 'plan'), FAKE_ACCOUNT);
    fake.addComment('CLAIM-13', noteBody('On 13.', 'plan'), FAKE_ACCOUNT);
    expect(await tracker.getNote('CLAIM-13', 'plan')).toEqual({ text: 'On 13.', by: 'Priya Shah' });
    expect(commentReads()).toHaveLength(1);
    expect(scans()).toBe(0);
  });
});

describe('writing a note of a slice shown from several stories', () => {
  test('it is written on the lead, and on no other story', async () => {
    const { fake, tracker, writer, writes } = make();
    const result = await writer.upsertNote('CLAIM-12', { actor: ACTOR, marker: 'plan', text: 'The plan.' });
    expect(result?.created).toBe(true);
    expect(result?.url).toContain('/browse/CLAIM-12?');
    expect(writes().map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /rest/api/3/issue/CLAIM-12/comment',
    ]);
    expect(fake.comments('CLAIM-13')).toEqual([]);
    expect(await tracker.getNote('CLAIM-13', 'plan')).toMatchObject({
      text: 'The plan.',
      stories: { on: 'CLAIM-12', also: [] },
    });
  });

  test('the grouping it goes by is read afresh, unless one was read within the few seconds a board keeps it', async () => {
    const { tracker, writer, scans, later } = make();
    await tracker.listSlices({});
    expect(scans()).toBe(1);
    later();
    await writer.upsertNote('CLAIM-12', { actor: ACTOR, marker: 'plan', text: 'The plan.' });
    expect(scans()).toBe(2);
    // The other notes of the same act go by the same reading.
    await writer.upsertNote('CLAIM-12', { actor: ACTOR, marker: 'gate-log', text: 'A line.' });
    await writer.upsertNote('CLAIM-30', { actor: ACTOR, marker: 'plan', text: 'Another slice.' });
    expect(scans()).toBe(2);
    later();
    await writer.upsertNote('CLAIM-12', { actor: ACTOR, marker: 'plan', text: 'Later.' });
    expect(scans()).toBe(3);
  });

  test('asked for under a story that no longer leads, nothing is written and the new key is said', async () => {
    const { fake, writer, writes } = make();
    const refused = await refusal(writer.upsertNote('CLAIM-13', { actor: ACTOR, marker: 'plan', text: 'x' }));
    expect(refused.code).toBe('grouping_changed');
    expect(refused.slice).toBe('CLAIM-12');
    expect(refused.reason).toContain('CLAIM-12');
    expect(writes()).toEqual([]);
    expect(fake.comments('CLAIM-12')).toEqual([]);
    expect(fake.comments('CLAIM-13')).toEqual([]);
  });

  test('a grouping that changed since the page was read is caught: a story with a lower number now shares the title', async () => {
    const { fake, tracker, writer, writes, later } = make();
    // The page was made while CLAIM-12 led.
    expect((await tracker.getSlice('CLAIM-12'))?.key).toBe('CLAIM-12');
    // Then, in Jira, an older story is given the same title.
    (fake.issue('CLAIM-20') as JiraIssue).fields.summary = '[iOS] Status polling';
    (fake.issue('CLAIM-20') as JiraIssue).key = 'CLAIM-3';
    later();
    const refused = await refusal(writer.upsertNote('CLAIM-12', { actor: ACTOR, marker: 'plan', text: 'x' }));
    expect(refused.code).toBe('grouping_changed');
    expect(refused.slice).toBe('CLAIM-3');
    expect(writes()).toEqual([]);
  });

  test('when the stories cannot be read afresh, nothing is written', async () => {
    const { fake, tracker, writer, writes, later } = make();
    await tracker.listSlices({});
    later();
    fake.failWhen((call) => call.path.includes('/search'), 503);
    const refused = await refusal(writer.upsertNote('CLAIM-12', { actor: ACTOR, marker: 'plan', text: 'x' }));
    expect(refused.code).toBe('grouping_unread');
    expect(writes()).toEqual([]);
  });

  test('when the stories were read afresh too often lately, nothing is written', async () => {
    const { tracker, writer, writes, later } = make();
    // As six moves would: the bound on fresh readings is one, for moves and notes together.
    for (let i = 0; i < 6; i += 1) await tracker.storyGroupings(['CLAIM-12'], { fresh: true });
    later();
    const refused = await refusal(writer.upsertNote('CLAIM-12', { actor: ACTOR, marker: 'plan', text: 'x' }));
    expect(refused.code).toBe('grouping_unread');
    expect(writes()).toEqual([]);
  });

  test('one platform’s story that the stories read do not hold is not written to', async () => {
    const { writer, writes } = make(
      [...board(), story('CLAIM-5', '[iOS] Status polling')].map((issue) =>
        issue.key === 'CLAIM-5' ? issue : { ...issue, fields: { ...issue.fields, labels: ['in-flight'] } },
      ),
      { scope: { label: 'in-flight' } },
    );
    const refused = await refusal(writer.upsertNote('CLAIM-5', { actor: ACTOR, marker: 'plan', text: 'x' }));
    expect(refused.code).toBe('story_not_read');
    expect(writes()).toEqual([]);
  });

  test('a story whose title names no platform is written to as before, with no fresh reading', async () => {
    const { tracker, writer, writes, scans } = make();
    const result = await writer.upsertNote('CLAIM-20', { actor: ACTOR, marker: 'plan', text: 'Plain.' });
    expect(result?.created).toBe(true);
    expect(scans()).toBe(0);
    expect(writes().map((call) => call.path)).toEqual(['/rest/api/3/issue/CLAIM-20/comment']);
    expect(await tracker.getNote('CLAIM-20', 'plan')).toEqual({ text: 'Plain.', by: 'Priya Shah' });
  });

  test('one platform with no sibling is a slice of one, and is written to', async () => {
    const { tracker, writer } = make();
    await writer.upsertNote('CLAIM-21', { actor: ACTOR, marker: 'plan', text: 'One.' });
    expect(await tracker.getNote('CLAIM-21', 'plan')).toEqual({ text: 'One.', by: 'Priya Shah' });
  });

  test('a key that is no slice is not found, as before', async () => {
    const { writer, writes } = make();
    expect(await writer.upsertNote('CLAIM-999', { actor: ACTOR, marker: 'plan', text: 'x' })).toBeNull();
    expect(await writer.upsertNote('OTHER-1', { actor: ACTOR, marker: 'plan', text: 'x' })).toBeNull();
    expect(writes()).toEqual([]);
  });

  test('while a move holds one of the slice’s stories, nothing is written; and the lock is given back after a write', async () => {
    const { locks, writer, writes } = make();
    const mine: string[] = [];
    expect(locks.take(['CLAIM-13'], mine)).toBe(true);
    const refused = await refusal(writer.upsertNote('CLAIM-12', { actor: ACTOR, marker: 'plan', text: 'x' }));
    expect(refused.code).toBe('slice_busy');
    expect(writes()).toEqual([]);
    locks.free(mine);
    await writer.upsertNote('CLAIM-12', { actor: ACTOR, marker: 'plan', text: 'x' });
    expect(writes()).toHaveLength(1);
    // Everything the write took was given back.
    expect(locks.take(['CLAIM-12', 'CLAIM-13'], [])).toBe(true);
  });

  test('the lock is the one moves use: a note being written refuses a move of the slice', async () => {
    const { fake, tracker, locks } = make(board(), { moves: { enabled: true } });
    const moves = new JiraMoves(config({ moves: { enabled: true } }), {
      fetch: fake.fetch,
      rank: async () => ({ from: null, why: 'not asked' }),
      names: () => tracker.names(),
      groupings: (keys, asked) => tracker.storyGroupings(keys, asked),
      locks,
    });
    expect(locks.take(['CLAIM-12'], [])).toBe(true);
    await expect(
      moves.moveToStage('CLAIM-12', { stage: 'in-build' }, { authorization: async () => 'Basic eA==' }),
    ).rejects.toMatchObject({ code: 'slice_busy' });
  });

  test('several writes for one slice at once go one after another, each on the lead', async () => {
    const { fake, writer } = make();
    await Promise.all([
      writer.upsertNote('CLAIM-12', { actor: ACTOR, marker: 'plan', text: 'A.' }),
      writer.upsertNote('CLAIM-12', { actor: ACTOR, marker: 'flag', text: 'B.' }),
      writer.upsertNote('CLAIM-12', { actor: ACTOR, marker: 'plan', text: 'C.' }),
    ]);
    expect(fake.comments('CLAIM-12')).toHaveLength(2);
    expect(fake.comments('CLAIM-13')).toEqual([]);
  });

  test('after the lead changes, the next write goes to the new lead and is the one read; the old note stays where it was', async () => {
    const { fake, tracker, writer } = make();
    await writer.upsertNote('CLAIM-12', { actor: ACTOR, marker: 'plan', text: 'Kept under 12.' });
    // In Jira, an older story is given the slice's title, and so leads it.
    (fake.issue('CLAIM-20') as JiraIssue).fields.summary = '[And] Status polling';
    (fake.issue('CLAIM-20') as JiraIssue).key = 'CLAIM-4';
    tracker.forget();
    // The old note is still read: CLAIM-12 is still one of the slice's stories.
    expect(await tracker.getNote('CLAIM-4', 'plan')).toMatchObject({
      text: 'Kept under 12.',
      stories: { on: 'CLAIM-12', members: ['CLAIM-4', 'CLAIM-12', 'CLAIM-13'], also: [] },
    });
    await writer.upsertNote('CLAIM-4', { actor: ACTOR, marker: 'plan', text: 'Kept under 4.' });
    expect(await tracker.getNote('CLAIM-4', 'plan')).toMatchObject({
      text: 'Kept under 4.',
      stories: { on: 'CLAIM-4', also: ['CLAIM-12'] },
    });
    // Nothing was moved or copied: the older note is exactly where and what it was.
    expect(fake.comments('CLAIM-12')).toHaveLength(1);
    expect(fake.comments('CLAIM-4')).toHaveLength(1);
  });
});

describe('the tasks of a plan', () => {
  const task = { ref: 'T1', title: 'Do it', description: '', repo: null };

  test('are not created for a slice shown from several stories, under its lead or any member', async () => {
    const { writer, writes } = make();
    for (const key of ['CLAIM-12', 'CLAIM-13']) {
      const refused = await refusal(writer.createTasks(key, [task], ACTOR));
      expect(refused.code).toBe('grouped_tasks');
      expect(refused.reason).toMatch(/can still be kept, checked and approved/);
    }
    expect(writes()).toEqual([]);
  });

  test('are not created when the stories cannot be read afresh', async () => {
    const { fake, writer, writes } = make();
    fake.failWhen((call) => call.path.includes('/search'), 503);
    expect((await refusal(writer.createTasks('CLAIM-12', [task], ACTOR))).code).toBe('grouping_unread');
    expect((await refusal(writer.createTasks('CLAIM-12', [task], ACTOR))).code).toBe('grouped_tasks');
    expect(writes()).toEqual([]);
  });

  test('are created as before under a story on its own, and under one platform with no sibling', async () => {
    const { writer } = make();
    expect((await writer.createTasks('CLAIM-20', [task], ACTOR))?.created).toHaveLength(1);
    expect((await writer.createTasks('CLAIM-21', [task], ACTOR))?.created).toHaveLength(1);
  });
});

describe('evidence kept through Jira on a slice shown from several stories', () => {
  const ENVS = ['test'];
  const NOW = new Date('2026-11-25T00:00:00.000Z');
  const entry = (exampleId: string, at: string): Evidence => ({
    exampleId,
    exampleHash: '0123456789ab',
    result: 'passed',
    kind: 'automated',
    environment: 'test',
    flag: 'on',
    at,
    commit: 'abcdef1',
  });
  const first = entry('CLAIM-12-E1', '2026-11-20T10:00:00.000Z');
  const second = entry('CLAIM-12-E2', '2026-11-21T10:00:00.000Z');

  test('it is written on the lead, read back as it was kept (the write is checked), and read from any story', async () => {
    const { fake, tracker, writer } = make();
    const kept = await addEvidence({ tracker, writer }, 'CLAIM-12', 'test', { entries: [first] }, ACTOR);
    expect(kept?.entries).toEqual([first]);
    expect(fake.comments('CLAIM-12')).toHaveLength(1);
    expect(fake.comments('CLAIM-13')).toEqual([]);
    expect((await readEvidence(tracker, 'CLAIM-13', ENVS, NOW)).evidence?.entries).toEqual([first]);
  });

  test('after the lead changes it still counts, and the next result is merged with it on the new lead; nothing is moved', async () => {
    const { fake, tracker, writer } = make();
    await addEvidence({ tracker, writer }, 'CLAIM-12', 'test', { entries: [first] }, ACTOR);
    const before = JSON.stringify(fake.comments('CLAIM-12'));
    (fake.issue('CLAIM-20') as JiraIssue).fields.summary = '[And] Status polling';
    (fake.issue('CLAIM-20') as JiraIssue).key = 'CLAIM-4';
    tracker.forget();
    const read = await readEvidence(tracker, 'CLAIM-4', ENVS, NOW);
    expect(read.unreadable).toEqual([]);
    expect(read.evidence?.entries).toEqual([first]);
    const kept = await addEvidence({ tracker, writer }, 'CLAIM-4', 'test', { entries: [second] }, ACTOR);
    expect(kept?.entries).toEqual(expect.arrayContaining([first, second]));
    expect(fake.comments('CLAIM-4')).toHaveLength(1);
    // The older note is exactly what and where it was: carried forward by this act, never moved.
    expect(JSON.stringify(fake.comments('CLAIM-12'))).toBe(before);
    expect((await readEvidence(tracker, 'CLAIM-13', ENVS, NOW)).evidence?.entries).toHaveLength(2);
    expect((await tracker.getNote('CLAIM-4', proofMarker('test')))?.stories).toEqual({
      on: 'CLAIM-4',
      members: ['CLAIM-4', 'CLAIM-12', 'CLAIM-13'],
      also: ['CLAIM-12'],
    });
  });

  test('a note of our own on a story of the slice that says it is another slice\u2019s is not the slice\u2019s evidence: it is unreadable, never empty and never used', async () => {
    const { fake, tracker, writer } = make();
    const foreign = structuredNoteText('Proof for CLAIM-30 in test.', {
      version: 1,
      sliceKey: 'CLAIM-30',
      environment: 'test',
      entries: [entry('CLAIM-30-E1', '2026-11-20T10:00:00.000Z')],
      system: [],
      history: [],
      runs: [],
    });
    fake.addComment('CLAIM-13', noteBody(foreign, proofMarker('test')), FAKE_ACCOUNT);
    const read = await readEvidence(tracker, 'CLAIM-12', ENVS, NOW);
    expect(read.evidence).toBeNull();
    expect(read.unreadable).toEqual(['test']);
    await expect(
      addEvidence({ tracker, writer }, 'CLAIM-12', 'test', { entries: [first] }, ACTOR),
    ).rejects.toThrow(/could not read/);
    expect(fake.comments('CLAIM-12')).toEqual([]);
  });
});
