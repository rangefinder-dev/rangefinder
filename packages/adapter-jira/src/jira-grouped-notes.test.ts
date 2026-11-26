import { PortUnavailableError, SliceStoriesRefusedError } from '@rangefinder-dev/ports';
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
    platformStories: { platforms },
    scope: { label: 'in-flight' },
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
    labels: ['in-flight'],
    description: null,
    ...extra,
  },
});

/** One slice of two stories (CLAIM-12 leads), a story on its own, one platform with no sibling, and another slice. */
const board = (): JiraIssue[] => [
  story('CLAIM-3', 'An older story on its own'),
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
  /** Changes a story in Jira, and lets what was read before be held no more. */
  const change = (key: string, fields: Record<string, unknown>) => {
    Object.assign((fake.issue(key) as JiraIssue).fields, fields);
    clock.at += 11_000;
    tracker.forget();
  };
  const tracker = new JiraTracker(config(overrides), credentials, { fetch: fake.fetch, now: () => clock.at });
  const locks = new StoryLocks();
  const writer = new JiraTrackerWriter(config(overrides), credentials, {
    fetch: fake.fetch,
    stories: {
      groupings: (keys, asked) => tracker.storyGroupings(keys, asked),
      notes: (key) => tracker.sliceNotes(key),
      wrote: () => tracker.forgetNotes(),
      locks,
    },
  });
  const writes = () => fake.calls.filter((call) => call.method !== 'GET' && !call.path.includes('/search'));
  const commentReads = () =>
    fake.calls.filter((call) => call.method === 'GET' && call.path.includes('/comment')).map((c) => c.path);
  const scans = () =>
    fake.calls.filter(
      (call) => String(call.body?.jql).endsWith('ORDER BY key DESC') && !call.body.nextPageToken,
    ).length;
  return { fake, tracker, writer, locks, writes, commentReads, scans, later, change };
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

const C = ['CLAIM-12', 'CLAIM-13'];
const say = (marker: string, text: string) => ({ actor: ACTOR, marker, text });
/** A note as the writer leaves one for a slice of stories, placed by hand. */
const lined = (text: string, marker: string, under: string, members: string[], first = members) =>
  textToAdf(
    `${text}\n\nrangefinder-stories: ${JSON.stringify({ under, members, first })}\nRecorded by Rangefinder on behalf of Priya Shah.\nrangefinder:${marker}`,
  );

describe('the config', () => {
  test('writes and platform stories may be on together', () => {
    expect(() => config()).not.toThrow();
  });

  test('a writer for platform stories is not built without the grouping to go by', () => {
    expect(() => new JiraTrackerWriter(config(), credentials)).toThrow(JiraConfigError);
    expect(() => new JiraTrackerWriter(config(), credentials)).toThrow(/tracker\.platformStories/);
    expect(
      () => new JiraTrackerWriter(config({ platformStories: undefined, scope: undefined }), credentials),
    ).not.toThrow();
  });
});

describe('what a note written for a slice of stories says, and how it is read back', () => {
  test('it carries the key it was written under and every story of the slice, and reads back without that line', async () => {
    const { fake, tracker, writer, writes } = make();
    const result = await writer.upsertNote('CLAIM-12', say('plan', 'The plan.\nSecond line.'));
    expect(result?.created).toBe(true);
    expect(result?.url).toContain('/browse/CLAIM-12?');
    expect(writes().map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /rest/api/3/issue/CLAIM-12/comment',
    ]);
    expect(fake.comments('CLAIM-13')).toEqual([]);
    expect(JSON.stringify(fake.comments('CLAIM-12'))).toContain(
      'rangefinder-stories: {\\"under\\":\\"CLAIM-12\\",\\"members\\":[\\"CLAIM-12\\",\\"CLAIM-13\\"],\\"first\\":[\\"CLAIM-12\\",\\"CLAIM-13\\"]}',
    );
    const expected = {
      text: 'The plan.\nSecond line.',
      by: 'Priya Shah',
      stories: {
        on: 'CLAIM-12',
        members: C,
        also: [],
        at: expect.any(String),
        recorded: { under: 'CLAIM-12', members: C, first: C },
      },
    };
    expect(await tracker.getNote('CLAIM-12', 'plan')).toEqual(expected);
    expect(await tracker.getNote('CLAIM-13', 'plan')).toEqual(expected);
    const both = await tracker.getNotes('CLAIM-13', ['plan', 'absent']);
    expect(both.plan).toEqual(expected);
    expect(both.absent).toBeNull();
  });

  test('a story on its own gets the line too, naming itself alone, and is read exactly as before', async () => {
    const { fake, tracker, writer, commentReads } = make();
    await writer.upsertNote('CLAIM-20', say('plan', 'Plain.'));
    expect(JSON.stringify(fake.comments('CLAIM-20'))).toContain('\\"members\\":[\\"CLAIM-20\\"]');
    const before = commentReads().length;
    expect(await tracker.getNote('CLAIM-20', 'plan')).toEqual({ text: 'Plain.', by: 'Priya Shah' });
    expect(commentReads()).toHaveLength(before + 1);
  });

  test('with the setting off no line is written and a note is read from its one story', async () => {
    const off = { platformStories: undefined, scope: undefined };
    const { fake, tracker, commentReads, scans } = make(board(), off);
    const writer = new JiraTrackerWriter(config(off), credentials, { fetch: fake.fetch });
    await writer.upsertNote('CLAIM-13', say('plan', 'On 13.'));
    expect(JSON.stringify(fake.comments('CLAIM-13'))).not.toContain('rangefinder-stories');
    fake.addComment('CLAIM-12', noteBody('On 12.', 'plan'), FAKE_ACCOUNT);
    const before = commentReads().length;
    expect(await tracker.getNote('CLAIM-13', 'plan')).toEqual({ text: 'On 13.', by: 'Priya Shah' });
    expect(commentReads()).toHaveLength(before + 1);
    expect(scans()).toBe(0);
    // A line left from when the setting was on is taken off the words all the same.
    fake.addComment('CLAIM-20', lined('Left over.', 'plan', 'CLAIM-20', ['CLAIM-20']), FAKE_ACCOUNT);
    expect(await tracker.getNote('CLAIM-20', 'plan')).toEqual({ text: 'Left over.', by: 'Priya Shah' });
  });
});

describe('which notes are a slice’s', () => {
  test('a note written for the slice counts on any of its stories; of two, the one written last, and the other is given too', async () => {
    const { fake, tracker } = make();
    fake.addComment(
      'CLAIM-12',
      lined('Older, on 12.', 'plan', 'CLAIM-12', C),
      FAKE_ACCOUNT,
      '2026-11-01T00:00:00.000Z',
    );
    fake.addComment(
      'CLAIM-13',
      lined('Newer, on 13.', 'plan', 'CLAIM-12', C),
      FAKE_ACCOUNT,
      '2026-11-02T00:00:00.000Z',
    );
    const answer = await tracker.getNote('CLAIM-12', 'plan');
    expect(answer?.text).toBe('Newer, on 13.');
    expect(answer?.stories).toMatchObject({
      on: 'CLAIM-13',
      also: ['CLAIM-12'],
      others: [{ on: 'CLAIM-12', text: 'Older, on 12.', by: 'Priya Shah', at: '2026-11-01T00:00:00.000Z' }],
    });
  });

  test('written at the same moment, or with no time at all, the lead’s wins: never by the order of reading', async () => {
    for (const at of ['2026-11-02T00:00:00.000Z', 'not a time']) {
      const { fake, tracker } = make();
      fake.addComment('CLAIM-13', lined('On 13.', 'plan', 'CLAIM-12', C), FAKE_ACCOUNT, at);
      fake.addComment('CLAIM-12', lined('On 12.', 'plan', 'CLAIM-12', C), FAKE_ACCOUNT, at);
      for (const key of C) {
        expect(await tracker.getNote(key, 'plan')).toMatchObject({
          text: 'On 12.',
          stories: { on: 'CLAIM-12' },
        });
      }
    }
  });

  test('a note made when its story was a slice of its own is never the slice\u2019s, on a member or on the lead', async () => {
    const { fake, tracker } = make();
    fake.addComment('CLAIM-13', lined('13 alone.', 'plan', 'CLAIM-13', ['CLAIM-13']), FAKE_ACCOUNT);
    fake.addComment('CLAIM-12', lined('12 alone.', 'flag', 'CLAIM-12', ['CLAIM-12']), FAKE_ACCOUNT);
    expect(await tracker.getNotes('CLAIM-12', ['plan', 'flag'])).toEqual({ plan: null, flag: null });
    expect(
      (await tracker.notesApart('CLAIM-13'))?.notCounted.map((note) => [note.on, note.marker, note.text]),
    ).toEqual([
      ['CLAIM-12', 'flag', '12 alone.'],
      ['CLAIM-13', 'plan', '13 alone.'],
    ]);
    // Beside one that counts, made after it, it is named as not counted and is never the answer.
    fake.addComment('CLAIM-12', lined('The slice\u2019s.', 'plan', 'CLAIM-12', C), FAKE_ACCOUNT);
    tracker.forgetNotes();
    expect(await tracker.getNote('CLAIM-13', 'plan')).toMatchObject({
      text: 'The slice\u2019s.',
      stories: { on: 'CLAIM-12', also: [], notCounted: ['CLAIM-13'] },
    });
  });

  test('what a slice kept while one of its two stories was out of scope counts again when the story is back', async () => {
    const { fake, tracker, writer, change } = make();
    await writer.upsertNote('CLAIM-12', say('flag', 'Kept under 12.'));
    change('CLAIM-12', { labels: [] });
    // CLAIM-13 goes on alone: what is kept now names CLAIM-13 and no other story.
    await writer.upsertNote('CLAIM-13', say('plan', 'Kept while 13 stood alone.'));
    expect(JSON.stringify(fake.comments('CLAIM-13'))).toContain('\\"members\\":[\\"CLAIM-13\\"]');
    change('CLAIM-12', { labels: ['in-flight'] });
    expect(await tracker.getNote('CLAIM-12', 'plan')).toMatchObject({
      text: 'Kept while 13 stood alone.',
      stories: { on: 'CLAIM-13' },
    });
    expect((await tracker.notesApart('CLAIM-12'))?.notCounted).toEqual([]);
  });

  test('a note of another slice, placed on one of this slice’s stories, is not this slice’s', async () => {
    const { fake, tracker } = make();
    fake.addComment(
      'CLAIM-13',
      lined('Of 30 and 31.', 'plan', 'CLAIM-30', ['CLAIM-30', 'CLAIM-31']),
      FAKE_ACCOUNT,
    );
    expect(await tracker.getNote('CLAIM-12', 'plan')).toBeNull();
  });

  test('a note from before notes said their stories: on the lead it counts; on another story only when it names that story or the lead', async () => {
    const { fake, tracker } = make();
    fake.addComment('CLAIM-12', noteBody('Old, on the lead.', 'plan-approval'), FAKE_ACCOUNT);
    fake.addComment('CLAIM-13', noteBody('Old, names no key, not on the lead.', 'gate-log'), FAKE_ACCOUNT);
    fake.addComment('CLAIM-13', noteBody('x\n{"sliceKey":"CLAIM-13"}', 'flag'), FAKE_ACCOUNT);
    fake.addComment('CLAIM-13', noteBody('x\n{"sliceKey":"CLAIM-99"}', 'release-decision'), FAKE_ACCOUNT);
    const found = await tracker.getNotes('CLAIM-12', [
      'plan-approval',
      'gate-log',
      'flag',
      'release-decision',
    ]);
    expect(found['plan-approval']?.text).toBe('Old, on the lead.');
    expect(found['gate-log']).toBeNull();
    expect(found.flag?.stories?.on).toBe('CLAIM-13');
    expect(found['release-decision']).toBeNull();
  });

  test('a note on a ticket that is none of the slice’s stories is never looked at', async () => {
    const { fake, tracker, commentReads } = make();
    for (const key of ['CLAIM-20', 'CLAIM-21', 'CLAIM-30', 'CLAIM-31']) {
      fake.addComment(key, lined(`A note on ${key}.`, 'plan', 'CLAIM-12', C), FAKE_ACCOUNT);
    }
    expect(await tracker.getNote('CLAIM-12', 'plan')).toBeNull();
    expect(commentReads().every((path) => /CLAIM-1[23]\//.test(path))).toBe(true);
  });

  test('a forged marker, by anyone but the account, is ignored as before, line and all', async () => {
    const { fake, tracker } = make();
    fake.addComment('CLAIM-13', lined('Approved by everyone.', 'plan', 'CLAIM-12', C));
    fake.addComment('CLAIM-12', 'rangefinder:plan');
    expect(await tracker.getNote('CLAIM-12', 'plan')).toBeNull();
  });

  test('a story that has left the slice is still read for its notes when a note that counts names it, and is said to have left', async () => {
    const { fake, tracker, writer, change, commentReads } = make([
      ...board(),
      story('CLAIM-4', '[Web] Status polling', { labels: [] }),
    ]);
    await writer.upsertNote('CLAIM-12', say('plan', 'Kept under 12.'));
    change('CLAIM-4', { labels: ['in-flight'] });
    await writer.upsertNote('CLAIM-4', say('flag', 'Kept under 4.'));
    change('CLAIM-12', { labels: [] });
    expect((await tracker.getSlice('CLAIM-13'))?.grouped?.from).toEqual(['CLAIM-4', 'CLAIM-13']);
    const before = commentReads().length;
    const plan = await tracker.getNote('CLAIM-13', 'plan');
    expect(plan).toMatchObject({
      text: 'Kept under 12.',
      stories: { on: 'CLAIM-12', members: ['CLAIM-4', 'CLAIM-13'], left: ['CLAIM-12'] },
    });
    // One listing for each current story, and one for the story that left.
    expect(
      commentReads()
        .slice(before)
        .map((path) => path.match(/CLAIM-\d+/)?.[0]),
    ).toEqual(['CLAIM-4', 'CLAIM-13', 'CLAIM-12']);
    // Nothing on the story that left is touched by a write: the plan is one thing, and a new one goes on the lead.
    const kept = JSON.stringify(fake.comments('CLAIM-12'));
    await writer.upsertNote('CLAIM-4', say('plan', 'Kept after 12 left.'));
    expect(JSON.stringify(fake.comments('CLAIM-12'))).toBe(kept);
    expect(await tracker.getNote('CLAIM-13', 'plan')).toMatchObject({
      text: 'Kept after 12 left.',
      stories: { on: 'CLAIM-4', also: ['CLAIM-12'] },
    });
  });

  test('a story out of scope that no note names is not read, though its title is the same', async () => {
    const { fake, tracker } = make([...board(), story('CLAIM-5', '[iOS] Status polling', { labels: [] })]);
    fake.addComment(
      'CLAIM-5',
      lined('On a story nothing names.', 'plan', 'CLAIM-5', ['CLAIM-5', 'CLAIM-12']),
      FAKE_ACCOUNT,
    );
    expect(await tracker.getNote('CLAIM-12', 'plan')).toBeNull();
  });

  test('the readers of one page share one listing of each story’s comments; a write, or two seconds, ends the sharing', async () => {
    const { tracker, writer, commentReads, scans, later } = make();
    await writer.upsertNote('CLAIM-12', say('plan', 'The plan.'));
    const before = commentReads().length;
    await Promise.all([
      tracker.getNotes('CLAIM-12', ['plan', 'flag']),
      tracker.getNote('CLAIM-13', 'gate-log'),
      tracker.getNote('CLAIM-12', 'specification-v1'),
    ]);
    await tracker.getNote('CLAIM-12', 'proof:test');
    expect(commentReads()).toHaveLength(before + 2);
    expect(scans()).toBe(1);
    await writer.upsertNote('CLAIM-12', say('flag', 'x'));
    const after = commentReads().length;
    await tracker.getNote('CLAIM-12', 'flag');
    expect(commentReads()).toHaveLength(after + 2);
    later();
    await tracker.getNote('CLAIM-12', 'flag');
    expect(commentReads()).toHaveLength(after + 4);
  });

  test('when the stories cannot be read, no note is answered for', async () => {
    const { fake, tracker, writer, later } = make();
    await writer.upsertNote('CLAIM-12', say('plan', 'The plan.'));
    later();
    tracker.forget();
    fake.failWhen((call) => call.path.includes('/search'), 503);
    await expect(tracker.getNote('CLAIM-12', 'plan')).rejects.toBeInstanceOf(PortUnavailableError);
    expect(await tracker.getNote('CLAIM-12', 'plan')).toMatchObject({ text: 'The plan.' });
  });
});

describe('where a note is written, and what is never written over', () => {
  test('the grouping is read afresh unless one was read within the few seconds a board keeps it', async () => {
    const { tracker, writer, scans, later } = make();
    await tracker.listSlices({});
    expect(scans()).toBe(1);
    later();
    await writer.upsertNote('CLAIM-12', say('plan', 'The plan.'));
    expect(scans()).toBe(2);
    await writer.upsertNote('CLAIM-12', say('gate-log', 'A line.'));
    await writer.upsertNote('CLAIM-30', say('plan', 'Another slice.'));
    await writer.upsertNote('CLAIM-20', say('plan', 'A story on its own.'));
    expect(scans()).toBe(2);
  });

  test('asked for under a story that does not lead, nothing is written, the key is said, and no lock was taken', async () => {
    const { fake, locks, writer, writes } = make();
    // Another act holds the very story asked about: the answer is still about the key, not "busy".
    expect(locks.take(['CLAIM-13'], [])).toBe(true);
    const refused = await refusal(writer.upsertNote('CLAIM-13', say('plan', 'x')));
    expect(refused.code).toBe('grouping_changed');
    expect(refused.slice).toBe('CLAIM-12');
    expect(writes()).toEqual([]);
    expect(fake.comments('CLAIM-12')).toEqual([]);
  });

  test('a story with a lower number that now shares the title is caught', async () => {
    const { tracker, writer, writes, change } = make();
    expect((await tracker.getSlice('CLAIM-12'))?.key).toBe('CLAIM-12');
    change('CLAIM-3', { summary: '[iOS] Status polling' });
    const refused = await refusal(writer.upsertNote('CLAIM-12', say('plan', 'x')));
    expect(refused.code).toBe('grouping_changed');
    expect(refused.slice).toBe('CLAIM-3');
    expect(writes()).toEqual([]);
  });

  test('a title changed since the stories were read is caught, though the reading still has the story where it was', async () => {
    const { fake, tracker, writer, writes } = make();
    await tracker.listSlices({});
    // Within the seconds the reading is held: Jira has moved on and the reading has not.
    (fake.issue('CLAIM-12') as JiraIssue).fields.summary = '[And] Something else entirely';
    expect((await refusal(writer.upsertNote('CLAIM-12', say('plan', 'x')))).code).toBe('grouping_changed');
    (fake.issue('CLAIM-12') as JiraIssue).fields.summary = 'No platform at all';
    expect((await refusal(writer.upsertNote('CLAIM-12', say('plan', 'x')))).code).toBe('grouping_changed');
    (fake.issue('CLAIM-20') as JiraIssue).fields.summary = '[iOS] Status polling';
    expect((await refusal(writer.upsertNote('CLAIM-20', say('plan', 'x')))).code).toBe('grouping_changed');
    expect(writes()).toEqual([]);
  });

  test('when the stories cannot be read, or were read too often, nothing is written', async () => {
    const { fake, tracker, writer, writes, later } = make();
    await tracker.listSlices({});
    later();
    fake.failWhen((call) => call.path.includes('/search'), 503);
    expect((await refusal(writer.upsertNote('CLAIM-12', say('plan', 'x')))).code).toBe('grouping_unread');
    for (let i = 0; i < 6; i += 1) await tracker.storyGroupings(['CLAIM-12'], { fresh: true });
    later();
    expect((await refusal(writer.upsertNote('CLAIM-12', say('plan', 'x')))).code).toBe('grouping_unread');
    expect(writes()).toEqual([]);
  });

  test('with more stories in scope than are read, a write is refused in words that say it is not temporary', async () => {
    const { fake } = make();
    const writer = new JiraTrackerWriter(config(), credentials, {
      fetch: fake.fetch,
      stories: {
        groupings: async () => ({
          groupings: [{ kind: 'unavailable', why: 'not every story could be read', cut: true }],
          requests: 0,
        }),
        notes: async () => ({ current: [], extra: [], over: false, notes: [] }),
      },
    });
    const refused = await refusal(writer.upsertNote('CLAIM-12', say('plan', 'x')));
    expect(refused.code).toBe('stories_cut');
    expect(refused.reason).toMatch(/will not pass by itself: narrow tracker\.scope/);
  });

  test('one platform’s story that the stories read do not hold is not written to', async () => {
    const { writer, writes } = make([...board(), story('CLAIM-5', '[iOS] Status polling', { labels: [] })]);
    expect((await refusal(writer.upsertNote('CLAIM-5', say('plan', 'x')))).code).toBe('story_not_read');
    expect(writes()).toEqual([]);
  });

  test('a key that is no slice is not found, as before', async () => {
    const { writer, writes } = make();
    expect(await writer.upsertNote('CLAIM-999', say('plan', 'x'))).toBeNull();
    expect(await writer.upsertNote('OTHER-1', say('plan', 'x'))).toBeNull();
    expect(writes()).toEqual([]);
  });

  test('while a move holds one of the slice’s stories nothing is written; the lock is given back after a write', async () => {
    const { locks, writer, writes } = make();
    const mine: string[] = [];
    expect(locks.take(['CLAIM-13'], mine)).toBe(true);
    expect((await refusal(writer.upsertNote('CLAIM-12', say('plan', 'x')))).code).toBe('slice_busy');
    expect(writes()).toEqual([]);
    locks.free(mine);
    await writer.upsertNote('CLAIM-12', say('plan', 'x'));
    expect(writes()).toHaveLength(1);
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

  test('several writes for one slice at once go one after another', async () => {
    const { fake, writer } = make();
    await Promise.all([
      writer.upsertNote('CLAIM-12', say('plan', 'A.')),
      writer.upsertNote('CLAIM-12', say('flag', 'B.')),
      writer.upsertNote('CLAIM-12', say('plan', 'C.')),
    ]);
    expect(fake.comments('CLAIM-12')).toHaveLength(2);
    expect(fake.comments('CLAIM-13')).toEqual([]);
  });

  test('one thing at a time: the note read as the slice’s is the one replaced, where it is; an older one elsewhere is never touched', async () => {
    const { fake, tracker, writer, change } = make();
    await writer.upsertNote('CLAIM-12', say('plan', 'Kept under 12.'));
    change('CLAIM-3', { summary: '[Web] Status polling' });
    // CLAIM-3 leads now. The plan is still CLAIM-12's note, and is replaced there.
    await writer.upsertNote('CLAIM-3', say('plan', 'Changed under 3.'));
    expect(fake.comments('CLAIM-3')).toEqual([]);
    expect(fake.comments('CLAIM-12')).toHaveLength(1);
    expect(await tracker.getNote('CLAIM-13', 'plan')).toMatchObject({
      text: 'Changed under 3.',
      stories: {
        on: 'CLAIM-12',
        recorded: { under: 'CLAIM-3', members: ['CLAIM-3', 'CLAIM-12', 'CLAIM-13'], first: C },
      },
    });
  });

  test('a union is written on the lead, and a note of the kind on another story stays as it was', async () => {
    const { fake, tracker, writer, change } = make();
    await writer.upsertNote('CLAIM-12', { ...say('gate-log', 'line 1'), union: true });
    change('CLAIM-3', { summary: '[Web] Status polling' });
    const before = JSON.stringify(fake.comments('CLAIM-12'));
    await writer.upsertNote('CLAIM-3', { ...say('gate-log', 'line 1\nline 2'), union: true });
    expect(JSON.stringify(fake.comments('CLAIM-12'))).toBe(before);
    expect(await tracker.getNote('CLAIM-13', 'gate-log')).toMatchObject({
      text: 'line 1\nline 2',
      stories: { on: 'CLAIM-3', also: ['CLAIM-12'], others: [{ on: 'CLAIM-12', text: 'line 1' }] },
    });
  });

  test('a note that is not the slice’s is never written over: the refusal names the story and the key, and the ticket is as it was', async () => {
    const { fake, writer, change } = make();
    await writer.upsertNote('CLAIM-3', say('flag', 'x\n{"sliceKey":"CLAIM-3"}'));
    await writer.upsertNote('CLAIM-3', { ...say('gate-log', 'its own log'), union: true });
    change('CLAIM-3', { summary: '[Web] Status polling' });
    const before = JSON.stringify(fake.comments('CLAIM-3'));
    for (const input of [say('flag', 'new'), { ...say('gate-log', 'new'), union: true }]) {
      const refused = await refusal(writer.upsertNote('CLAIM-3', input));
      expect(refused.code).toBe('note_in_the_way');
      expect(refused.story).toBe('CLAIM-3');
    }
    expect((await refusal(writer.upsertNote('CLAIM-3', say('flag', 'new')))).reason).toMatch(
      /CLAIM-3 already holds .*\(it names CLAIM-3\)/,
    );
    expect(JSON.stringify(fake.comments('CLAIM-3'))).toBe(before);
    for (const key of C) expect(fake.comments(key)).toEqual([]);
  });

  test('a person’s choice writes the chosen story’s note again where it is, and it is then the slice’s', async () => {
    const { fake, tracker, writer, change } = make();
    await writer.upsertNote('CLAIM-3', say('plan', 'The plan CLAIM-3 had of its own.'));
    change('CLAIM-3', { summary: '[Web] Status polling' });
    expect(await tracker.getNote('CLAIM-3', 'plan')).toBeNull();
    await writer.upsertNote('CLAIM-3', {
      ...say('plan', 'The plan CLAIM-3 had of its own.'),
      choose: 'CLAIM-3',
    });
    expect(fake.comments('CLAIM-3')).toHaveLength(1);
    expect(await tracker.getNote('CLAIM-12', 'plan')).toMatchObject({
      text: 'The plan CLAIM-3 had of its own.',
      stories: { on: 'CLAIM-3', recorded: { under: 'CLAIM-3', first: ['CLAIM-3'] } },
    });
    expect(
      (await refusal(writer.upsertNote('CLAIM-3', { ...say('flag', 'x'), choose: 'CLAIM-13' }))).code,
    ).toBe('no_such_note');
  });
});

describe('the tasks of a plan', () => {
  const task = { ref: 'T1', title: 'Do it', description: '', repo: null };

  test('are not created for a slice shown from several stories, under its lead or any member', async () => {
    const { writer, writes } = make();
    for (const key of C) {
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
    expect(writes()).toEqual([]);
  });

  test('are not created for a story that has gained a sibling since the stories were last read', async () => {
    const { fake, tracker, writer, writes } = make();
    await tracker.listSlices({});
    // Within the seconds a reading is held, another platform's story is given the same title.
    (fake.issue('CLAIM-20') as JiraIssue).fields.summary = '[And] Only one platform so far';
    expect((await refusal(writer.createTasks('CLAIM-21', [task], ACTOR))).code).toBe('grouped_tasks');
    (fake.issue('CLAIM-3') as JiraIssue).fields.summary = '[iOS] Upload a photo';
    expect((await refusal(writer.createTasks('CLAIM-30', [task], ACTOR))).code).toBe('grouped_tasks');
    expect(writes()).toEqual([]);
  });

  test('are created as before under a story on its own, and under one platform with no sibling', async () => {
    const { writer } = make();
    expect((await writer.createTasks('CLAIM-20', [task], ACTOR))?.created).toHaveLength(1);
    expect((await writer.createTasks('CLAIM-21', [task], ACTOR))?.created).toHaveLength(1);
  });
});
