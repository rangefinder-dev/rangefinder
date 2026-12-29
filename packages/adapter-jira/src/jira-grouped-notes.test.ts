import { NoteSigner, PortUnavailableError, SliceStoriesRefusedError } from '@rangefinder-dev/ports';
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
  signer?: NoteSigner,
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
  const tracker = new JiraTracker(config(overrides), credentials, {
    fetch: fake.fetch,
    now: () => clock.at,
    ...(signer ? { signer } : {}),
  });
  const locks = new StoryLocks();
  const writer = new JiraTrackerWriter(config(overrides), credentials, {
    fetch: fake.fetch,
    ...(signer ? { signer } : {}),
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
/** The title key of the slice CLAIM-12 and CLAIM-13 are: their title, the platform taken off, in small letters. */
const T = 'status polling';
const say = (marker: string, text: string) => ({ actor: ACTOR, marker, text });
/** A note as the writer leaves one for a slice of stories, placed by hand. */
const lined = (
  text: string,
  marker: string,
  title: string,
  under: string,
  members: string[],
  part?: string,
) =>
  textToAdf(
    `${text}\n\nrangefinder-stories: ${JSON.stringify({ title, under, members, ...(part ? { part } : {}) })}\nRecorded by Rangefinder on behalf of Priya Shah.\nrangefinder:${marker}`,
  );
const text = (comments: unknown) => JSON.stringify(comments);

describe('a signed note of a slice of stories', () => {
  test('is read back as it was, still counts for its slice, and verifies on the story it is on', async () => {
    const signer = new NoteSigner({ id: 'k1', secret: 'a-first-signing-key-of-more-than-32-chars' });
    const { fake, tracker, writer } = make(board(), {}, {}, signer);
    await writer.upsertNote('CLAIM-12', say('plan', 'The plan.\nSecond line.'));
    expect(text(fake.comments('CLAIM-12'))).toContain('rangefinder-sig: v1 k1 ');
    expect((await tracker.getNote('CLAIM-13', 'plan'))?.text).toBe('The plan.\nSecond line.');
    const report = await tracker.verifyNotes?.('CLAIM-12');
    expect(report?.notes.filter((note) => note.marker === 'plan')).toMatchObject([{ state: 'signed' }]);
    // Written again, replaced in place, still one signed note.
    await writer.upsertNote('CLAIM-12', say('plan', 'The plan, changed.'));
    expect((await tracker.getNote('CLAIM-13', 'plan'))?.text).toBe('The plan, changed.');
    expect(fake.comments('CLAIM-12')).toHaveLength(1);
  });
});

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
  test('it carries the slice’s title key, the key it was written under and every story, and reads back without that line', async () => {
    const { fake, tracker, writer, writes } = make();
    const result = await writer.upsertNote('CLAIM-12', say('plan', 'The plan.\nSecond line.'));
    expect(result?.created).toBe(true);
    expect(result?.url).toContain('/browse/CLAIM-12?');
    // The note, and on the other story a pointer to it.
    expect(writes().map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /rest/api/3/issue/CLAIM-12/comment',
      'POST /rest/api/3/issue/CLAIM-13/comment',
    ]);
    expect(text(fake.comments('CLAIM-12'))).toContain(
      'rangefinder-stories: {\\"title\\":\\"status polling\\",\\"under\\":\\"CLAIM-12\\",\\"members\\":[\\"CLAIM-12\\",\\"CLAIM-13\\"]}',
    );
    const expected = {
      text: 'The plan.\nSecond line.',
      by: 'Priya Shah',
      stories: {
        on: 'CLAIM-12',
        id: expect.any(String),
        title: T,
        members: C,
        also: [],
        at: expect.any(String),
        recorded: { title: T, under: 'CLAIM-12', members: C },
      },
    };
    expect(await tracker.getNote('CLAIM-12', 'plan')).toEqual(expected);
    expect(await tracker.getNote('CLAIM-13', 'plan')).toEqual(expected);
    const both = await tracker.getNotes('CLAIM-13', ['plan', 'absent']);
    expect(both.plan).toEqual(expected);
    expect(both.absent).toBeNull();
  });

  test('the other stories of the slice each hold one pointer: written once, never a record, and again only when a story is added', async () => {
    const { fake, tracker, writer, writes, change } = make();
    await writer.upsertNote('CLAIM-12', say('plan', 'The plan.'));
    const pointer = text(fake.comments('CLAIM-13'));
    expect(fake.comments('CLAIM-13')).toHaveLength(1);
    expect(pointer).toContain('rangefinder:slice-pointer');
    expect(pointer).toContain('\\"title\\":\\"status polling\\"');
    expect(pointer).not.toContain('The plan.');
    const before = writes().length;
    await writer.upsertNote('CLAIM-12', say('plan', 'The plan, changed.'));
    await writer.upsertNote('CLAIM-12', { ...say('gate-log', 'a line'), union: true });
    // Two writes, and the pointer is neither written again nor joined by another.
    expect(writes()).toHaveLength(before + 2);
    expect(text(fake.comments('CLAIM-13'))).toBe(pointer);
    // A pointer is no kind of note: nothing reads it as one, and no page lists it.
    expect(await tracker.getNote('CLAIM-12', 'slice-pointer')).toBeNull();
    expect((await tracker.notesApart('CLAIM-12'))?.notCounted).toEqual([]);
    // A third story joins: the pointer that named two names three, in place; the new story gets its own.
    change('CLAIM-20', { summary: '[Web] Status polling' });
    await writer.upsertNote('CLAIM-12', say('plan', 'With three.'));
    expect(fake.comments('CLAIM-13')).toHaveLength(1);
    expect(text(fake.comments('CLAIM-13'))).toContain('[\\"CLAIM-12\\",\\"CLAIM-13\\",\\"CLAIM-20\\"]');
    expect(fake.comments('CLAIM-20')).toHaveLength(1);
    expect(text(fake.comments('CLAIM-20'))).toContain('rangefinder:slice-pointer');
  });

  test('a story on its own gets the line too, known by its own key, and no pointer is made; its notes stay its own however its title is edited', async () => {
    const { fake, tracker, writer, writes, commentReads, change } = make();
    await writer.upsertNote('CLAIM-20', say('plan', 'Plain.'));
    expect(writes()).toHaveLength(1);
    expect(text(fake.comments('CLAIM-20'))).toContain(
      '{\\"title\\":\\"=CLAIM-20\\",\\"under\\":\\"CLAIM-20\\",\\"members\\":[\\"CLAIM-20\\"]}',
    );
    const before = commentReads().length;
    expect(await tracker.getNote('CLAIM-20', 'plan')).toMatchObject({ text: 'Plain.', by: 'Priya Shah' });
    expect(commentReads()).toHaveLength(before + 1);
    // A plain story is its ticket, not its title: edited, it still holds what it held.
    change('CLAIM-20', { summary: 'A story on its own, reworded' });
    expect(await tracker.getNote('CLAIM-20', 'plan')).toMatchObject({ text: 'Plain.' });
    // Given a platform it is a story of another kind of slice, and brings nothing with it.
    change('CLAIM-20', { summary: '[Web] A story on its own, reworded' });
    expect(await tracker.getNote('CLAIM-20', 'plan')).toBeNull();
    expect((await tracker.notesApart('CLAIM-20'))?.notCounted.map((note) => note.title)).toEqual([
      '=CLAIM-20',
    ]);
    // And what it records as a platform's story it does not keep when the platform is taken off again.
    await writer.upsertNote('CLAIM-20', say('plan', 'As a platform story.'));
    change('CLAIM-20', { summary: 'A story on its own, reworded' });
    expect(await tracker.getNote('CLAIM-20', 'plan')).toMatchObject({ text: 'Plain.' });
  });

  test('with the setting off no line is written and a note is read from its one story', async () => {
    const off = { platformStories: undefined, scope: undefined };
    const { fake, tracker, commentReads, scans } = make(board(), off);
    const writer = new JiraTrackerWriter(config(off), credentials, { fetch: fake.fetch });
    await writer.upsertNote('CLAIM-13', say('plan', 'On 13.'));
    expect(text(fake.comments('CLAIM-13'))).not.toContain('rangefinder-stories');
    expect(fake.comments('CLAIM-12')).toEqual([]);
    fake.addComment('CLAIM-12', noteBody('On 12.', 'plan'), FAKE_ACCOUNT);
    const before = commentReads().length;
    expect(await tracker.getNote('CLAIM-13', 'plan')).toEqual({ text: 'On 13.', by: 'Priya Shah' });
    expect(commentReads()).toHaveLength(before + 1);
    expect(scans()).toBe(0);
    // A line left from when the setting was on, on a note that is the story's own, is taken off the words all the same.
    fake.addComment(
      'CLAIM-20',
      lined('Left over.', 'plan', '=CLAIM-20', 'CLAIM-20', ['CLAIM-20']),
      FAKE_ACCOUNT,
    );
    expect(await tracker.getNote('CLAIM-20', 'plan')).toEqual({ text: 'Left over.', by: 'Priya Shah' });
  });
});

describe('which notes are a slice’s: those that record its title key, and no others', () => {
  test('a note written for the slice counts on any of its stories; of two, the one written last, and the other is given too', async () => {
    const { fake, tracker } = make();
    fake.addComment(
      'CLAIM-12',
      lined('Older, on 12.', 'plan', T, 'CLAIM-12', C),
      FAKE_ACCOUNT,
      '2026-11-01T00:00:00.000Z',
    );
    fake.addComment(
      'CLAIM-13',
      lined('Newer, on 13.', 'plan', T, 'CLAIM-12', C),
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
      fake.addComment('CLAIM-13', lined('On 13.', 'plan', T, 'CLAIM-12', C), FAKE_ACCOUNT, at);
      fake.addComment('CLAIM-12', lined('On 12.', 'plan', T, 'CLAIM-12', C), FAKE_ACCOUNT, at);
      for (const key of C) {
        expect(await tracker.getNote(key, 'plan')).toMatchObject({
          text: 'On 12.',
          stories: { on: 'CLAIM-12' },
        });
      }
    }
  });

  test('the key is the title with the platform taken off, in small letters, with runs of spaces made one', async () => {
    const { tracker, writer, change } = make();
    await writer.upsertNote('CLAIM-12', say('plan', 'The plan.'));
    change('CLAIM-12', { summary: '[And]   STATUS   Polling ' });
    change('CLAIM-13', { summary: '[iOS] status polling' });
    expect(await tracker.getNote('CLAIM-13', 'plan')).toMatchObject({ text: 'The plan.' });
    // One letter different is another title, and so another slice.
    change('CLAIM-12', { summary: '[And] Status pooling' });
    change('CLAIM-13', { summary: '[iOS] Status pooling' });
    expect(await tracker.getNote('CLAIM-13', 'plan')).toBeNull();
  });

  test('a note made under another title is never the slice’s, on a member or on the lead, whatever stories it names and whenever it was made', async () => {
    const { fake, tracker } = make();
    fake.addComment('CLAIM-13', lined('13 before.', 'plan', 'export claims', 'CLAIM-12', C), FAKE_ACCOUNT);
    fake.addComment('CLAIM-12', lined('12 before.', 'flag', '=status polling', 'CLAIM-12', C), FAKE_ACCOUNT);
    expect(await tracker.getNotes('CLAIM-12', ['plan', 'flag'])).toEqual({ plan: null, flag: null });
    expect(
      (await tracker.notesApart('CLAIM-13'))?.notCounted.map((note) => [
        note.on,
        note.marker,
        note.title,
        note.text,
      ]),
    ).toEqual([
      ['CLAIM-12', 'flag', '=status polling', '12 before.'],
      ['CLAIM-13', 'plan', 'export claims', '13 before.'],
    ]);
    // Beside one that counts, made before it, it is still not counted and is never the answer.
    fake.addComment(
      'CLAIM-12',
      lined('The slice’s.', 'plan', T, 'CLAIM-12', C),
      FAKE_ACCOUNT,
      '2020-01-01T00:00:00.000Z',
    );
    tracker.forgetNotes();
    expect(await tracker.getNote('CLAIM-13', 'plan')).toMatchObject({
      text: 'The slice’s.',
      stories: { on: 'CLAIM-12', also: [] },
    });
    expect((await tracker.notesApart('CLAIM-13'))?.counted).toBe(1);
  });

  test('what a slice kept while one of its two stories was out of scope counts when the story is back: the title was the same', async () => {
    const { fake, tracker, writer, change } = make();
    await writer.upsertNote('CLAIM-12', say('flag', 'Kept under 12.'));
    change('CLAIM-12', { labels: [] });
    await writer.upsertNote('CLAIM-13', say('plan', 'Kept while 13 was shown alone.'));
    expect(text(fake.comments('CLAIM-13'))).toContain(
      '\\"title\\":\\"status polling\\",\\"under\\":\\"CLAIM-13\\"',
    );
    change('CLAIM-12', { labels: ['in-flight'] });
    expect(await tracker.getNote('CLAIM-12', 'plan')).toMatchObject({
      text: 'Kept while 13 was shown alone.',
      stories: { on: 'CLAIM-13' },
    });
    expect((await tracker.notesApart('CLAIM-12'))?.notCounted).toEqual([]);
  });

  test('a note of another slice, placed on one of this slice’s stories, is not this slice’s', async () => {
    const { fake, tracker } = make();
    fake.addComment(
      'CLAIM-13',
      lined('Of 30 and 31.', 'plan', 'upload a photo', 'CLAIM-30', ['CLAIM-30', 'CLAIM-31']),
      FAKE_ACCOUNT,
    );
    expect(await tracker.getNote('CLAIM-12', 'plan')).toBeNull();
  });

  test('a note from before notes said their slice: it counts on a story alone in its slice, and on a slice of several it never does and is said to be there', async () => {
    const { fake, tracker } = make();
    fake.addComment('CLAIM-12', noteBody('Old, on the lead.', 'plan-approval'), FAKE_ACCOUNT);
    fake.addComment('CLAIM-13', noteBody('x\n{"sliceKey":"CLAIM-13"}', 'flag'), FAKE_ACCOUNT);
    expect(await tracker.getNotes('CLAIM-12', ['plan-approval', 'flag'])).toEqual({
      'plan-approval': null,
      flag: null,
    });
    expect(
      (await tracker.notesApart('CLAIM-12'))?.notCounted.map((note) => [note.on, note.marker, note.title]),
    ).toEqual([
      ['CLAIM-12', 'plan-approval', null],
      ['CLAIM-13', 'flag', null],
    ]);
    // Alone: as it always was. One that names another ticket was never this story's.
    fake.addComment('CLAIM-20', noteBody('Old, alone.', 'plan'), FAKE_ACCOUNT);
    fake.addComment('CLAIM-20', noteBody('x\n{"sliceKey":"CLAIM-20"}', 'flag'), FAKE_ACCOUNT);
    fake.addComment('CLAIM-20', noteBody('x\n{"sliceKey":"CLAIM-99"}', 'release-decision'), FAKE_ACCOUNT);
    const alone = await tracker.getNotes('CLAIM-20', ['plan', 'flag', 'release-decision']);
    expect(alone.plan?.text).toBe('Old, alone.');
    expect(alone.flag?.text).toContain('CLAIM-20');
    expect(alone['release-decision']).toBeNull();
    // One platform's story with no sibling is alone in its slice too.
    fake.addComment('CLAIM-21', noteBody('Old, one platform.', 'plan'), FAKE_ACCOUNT);
    expect((await tracker.getNote('CLAIM-21', 'plan'))?.text).toBe('Old, one platform.');
  });

  test('a note on a ticket that is none of the slice’s stories is never looked at', async () => {
    const { fake, tracker, commentReads } = make();
    for (const key of ['CLAIM-20', 'CLAIM-21', 'CLAIM-30', 'CLAIM-31']) {
      fake.addComment(key, lined(`A note on ${key}.`, 'plan', T, 'CLAIM-12', C), FAKE_ACCOUNT);
    }
    expect(await tracker.getNote('CLAIM-12', 'plan')).toBeNull();
    expect(commentReads().every((path) => /CLAIM-1[23]\//.test(path))).toBe(true);
  });

  test('a forged marker, by anyone but the account, is ignored as before, line and all', async () => {
    const { fake, tracker } = make();
    fake.addComment('CLAIM-13', lined('Approved by everyone.', 'plan', T, 'CLAIM-12', C));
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
      lined('On a story nothing names.', 'plan', T, 'CLAIM-5', ['CLAIM-5', 'CLAIM-12']),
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
        notes: async () => ({
          title: T,
          current: [],
          extra: [],
          over: false,
          gone: [],
          unreadable: [],
          notes: [],
        }),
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
    expect(writes()).toHaveLength(2);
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
    expect(text(fake.comments('CLAIM-12'))).toContain('C.');
    // The other story holds its one pointer, however many writes there were.
    expect(fake.comments('CLAIM-13')).toHaveLength(1);
  });

  test('one thing at a time: the note read as the slice’s is the one replaced, where it is; an older one elsewhere is never touched', async () => {
    const { fake, tracker, writer, change } = make();
    await writer.upsertNote('CLAIM-12', say('plan', 'Kept under 12.'));
    change('CLAIM-3', { summary: '[Web] Status polling' });
    // CLAIM-3 leads now. The plan is still CLAIM-12's note, and is replaced there.
    await writer.upsertNote('CLAIM-3', say('plan', 'Changed under 3.'));
    expect(text(fake.comments('CLAIM-3'))).not.toContain('rangefinder:plan');
    expect(fake.comments('CLAIM-12')).toHaveLength(1);
    expect(await tracker.getNote('CLAIM-13', 'plan')).toMatchObject({
      text: 'Changed under 3.',
      stories: {
        on: 'CLAIM-12',
        recorded: { title: T, under: 'CLAIM-3', members: ['CLAIM-3', 'CLAIM-12', 'CLAIM-13'] },
      },
    });
  });

  test('a union is written on the lead, and a note of the kind on another story stays as it was', async () => {
    const { fake, tracker, writer, change } = make();
    await writer.upsertNote('CLAIM-12', { ...say('gate-log', 'line 1'), union: true });
    change('CLAIM-3', { summary: '[Web] Status polling' });
    const before = text(fake.comments('CLAIM-12')[0]);
    await writer.upsertNote('CLAIM-3', { ...say('gate-log', 'line 1\nline 2'), union: true });
    // Its own note is as it was; beside it, a pointer to the story the slice is now shown under.
    expect(text(fake.comments('CLAIM-12')[0])).toBe(before);
    expect(fake.comments('CLAIM-12')).toHaveLength(2);
    expect(await tracker.getNote('CLAIM-13', 'gate-log')).toMatchObject({
      text: 'line 1\nline 2',
      stories: { on: 'CLAIM-3', also: ['CLAIM-12'], others: [{ on: 'CLAIM-12', text: 'line 1' }] },
    });
  });

  test('a note that is not the slice’s is never written over and never in the way: the slice’s own goes beside it on the same story', async () => {
    const { fake, tracker, writer, change } = make();
    await writer.upsertNote('CLAIM-3', say('flag', 'x\n{"sliceKey":"CLAIM-3"}'));
    await writer.upsertNote('CLAIM-3', { ...say('gate-log', 'its own log'), union: true });
    await writer.upsertNote('CLAIM-3', say('plan', 'its own plan'));
    change('CLAIM-3', { summary: '[Web] Status polling' });
    const before = fake.comments('CLAIM-3').map(text);
    await writer.upsertNote('CLAIM-3', say('flag', 'new flag'));
    await writer.upsertNote('CLAIM-3', { ...say('gate-log', 'new log'), union: true });
    await writer.upsertNote('CLAIM-3', say('plan', 'new plan'));
    // Written a second time each is replaced where it is: still one of the slice's beside one of the story's.
    await writer.upsertNote('CLAIM-3', say('plan', 'new plan, again'));
    const after = fake.comments('CLAIM-3').map(text);
    expect(after.slice(0, 3)).toEqual(before);
    expect(after).toHaveLength(6);
    expect(await tracker.getNotes('CLAIM-13', ['flag', 'gate-log', 'plan'])).toMatchObject({
      flag: { text: 'new flag', stories: { on: 'CLAIM-3' } },
      'gate-log': { text: 'new log' },
      plan: { text: 'new plan, again' },
    });
    expect(
      (await tracker.notesApart('CLAIM-3'))?.notCounted.map((note) => [note.on, note.marker, note.title]),
    ).toEqual([
      ['CLAIM-3', 'flag', '=CLAIM-3'],
      ['CLAIM-3', 'gate-log', '=CLAIM-3'],
      ['CLAIM-3', 'plan', '=CLAIM-3'],
    ]);
  });

  test('a person’s choice writes one of the slice’s own notes again where it is; a note that records another title is never rewritten in place', async () => {
    const { fake, tracker, writer, change, writes } = make();
    await writer.upsertNote('CLAIM-12', say('plan', 'The slice’s own plan.'));
    const own = (await tracker.getNote('CLAIM-12', 'plan'))?.stories?.id as string;
    await writer.upsertNote('CLAIM-12', {
      ...say('plan', 'The slice’s own plan.'),
      replace: { on: 'CLAIM-12', id: own },
    });
    expect(text(fake.comments('CLAIM-12')).match(/rangefinder:plan"/g)).toHaveLength(1);
    // The stories are retitled after the page was read: the note now records another title than
    // the slice's, and the write that names it is refused with nothing written.
    change('CLAIM-12', { summary: '[And] Something else' });
    change('CLAIM-13', { summary: '[iOS] Something else' });
    const before = [text(fake.comments('CLAIM-12')), writes().length];
    const refused = await refusal(
      writer.upsertNote('CLAIM-12', {
        ...say('plan', 'The slice’s own plan.'),
        replace: { on: 'CLAIM-12', id: own },
      }),
    );
    expect(refused.code).toBe('changed_since_read');
    expect([text(fake.comments('CLAIM-12')), writes().length]).toEqual(before);
    for (const replace of [
      { on: 'CLAIM-13', id: own },
      { on: 'CLAIM-12', id: 'nothing-there' },
      { on: 'CLAIM-30', id: own },
    ]) {
      expect((await refusal(writer.upsertNote('CLAIM-12', { ...say('plan', 'x'), replace }))).code).toBe(
        'no_such_note',
      );
    }
  });

  test('a write made from a note that is no longer the newest is refused, and nothing is written', async () => {
    const { fake, tracker, writer, writes } = make();
    await writer.upsertNote('CLAIM-12', { ...say('plan', 'First.'), from: { id: null } });
    const first = (await tracker.getNote('CLAIM-12', 'plan'))?.stories?.id as string;
    // Another person's plan arrives on the other story, later.
    fake.addComment(
      'CLAIM-13',
      lined('Hers, later.', 'plan', T, 'CLAIM-12', C),
      FAKE_ACCOUNT,
      '2027-01-01T00:00:00.000Z',
    );
    tracker.forgetNotes();
    const before = writes().length;
    for (const from of [{ id: first }, { id: null }]) {
      const refused = await refusal(writer.upsertNote('CLAIM-12', { ...say('plan', 'Mine.'), from }));
      expect(refused.code).toBe('changed_since_read');
    }
    expect(writes()).toHaveLength(before);
    const hers = (await tracker.getNote('CLAIM-12', 'plan'))?.stories?.id as string;
    await writer.upsertNote('CLAIM-12', { ...say('plan', 'Mine, having read hers.'), from: { id: hers } });
    expect((await tracker.getNote('CLAIM-12', 'plan'))?.text).toBe('Mine, having read hers.');
  });

  test('a kind with parts holds one note to a part: each is replaced by its own part only, and a new one goes beside what it belongs to', async () => {
    const { fake, tracker, writer } = make();
    await writer.upsertNote('CLAIM-12', say('plan', 'Plan A.'));
    fake.addComment(
      'CLAIM-13',
      lined('Plan B.', 'plan', T, 'CLAIM-12', C),
      FAKE_ACCOUNT,
      '2020-01-01T00:00:00.000Z',
    );
    tracker.forgetNotes();
    await writer.upsertNote('CLAIM-12', {
      ...say('plan-approval', 'Of B.'),
      part: 'hash-b',
      beside: 'CLAIM-13',
    });
    await writer.upsertNote('CLAIM-12', {
      ...say('plan-approval', 'Of A.'),
      part: 'hash-a',
      beside: 'CLAIM-12',
    });
    await writer.upsertNote('CLAIM-12', {
      ...say('plan-approval', 'Of A, again.'),
      part: 'hash-a',
      beside: 'CLAIM-13',
    });
    expect(text(fake.comments('CLAIM-13'))).toContain('Of B.');
    expect(text(fake.comments('CLAIM-12'))).toContain('Of A, again.');
    expect(text(fake.comments('CLAIM-12'))).not.toContain('Of B.');
    const answer = await tracker.getNote('CLAIM-12', 'plan-approval');
    expect(
      [answer?.stories?.recorded?.part, ...(answer?.stories?.others ?? []).map((other) => other.part)].sort(),
    ).toEqual(['hash-a', 'hash-b']);
  });
});

describe('a copy: taking a note up for a slice', () => {
  test('is a new note of the slice’s own that keeps who made the original and when, says who took it up, and names what it was copied from; the original is untouched', async () => {
    const { fake, tracker, writer } = make();
    fake.addComment(
      'CLAIM-13',
      lined('Made under the old title.', 'plan', 'status poling', 'CLAIM-12', C),
      FAKE_ACCOUNT,
      '2026-11-01T00:00:00.000Z',
    );
    const [old] = (await tracker.notesApart('CLAIM-12'))?.notCounted ?? [];
    expect(old).toMatchObject({
      on: 'CLAIM-13',
      by: 'Priya Shah',
      at: '2026-11-01T00:00:00.000Z',
      taken: false,
    });
    const before = text(fake.comments('CLAIM-13')[0]);
    await writer.upsertNote('CLAIM-12', {
      ...say('plan', 'Made under the old title.'),
      actor: { ...ACTOR, name: 'Sam Okoro' },
      copy: { by: old?.by ?? null, at: Date.parse(old?.at ?? ''), of: [`CLAIM-13#${old?.id}`] },
    });
    expect(text(fake.comments('CLAIM-13')[0])).toBe(before);
    const stored = text(fake.comments('CLAIM-12'));
    expect(stored).toContain('Recorded by Rangefinder on behalf of Priya Shah.');
    expect(stored).not.toContain('on behalf of Sam Okoro.');
    expect(await tracker.getNote('CLAIM-13', 'plan')).toMatchObject({
      text: 'Made under the old title.',
      by: 'Priya Shah',
      stories: {
        on: 'CLAIM-12',
        at: '2026-11-01T00:00:00.000Z',
        recorded: {
          title: T,
          at: Date.parse('2026-11-01T00:00:00.000Z'),
          taken: { by: 'Sam Okoro', on: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) },
          of: [`CLAIM-13#${old?.id}`],
        },
      },
    });
    expect((await tracker.notesApart('CLAIM-12'))?.notCounted.map((note) => note.taken)).toEqual([true]);
  });

  test('a copy of a list is a note beside the slice’s own: both are read, the original is known as taken up for good, and nothing is copied twice', async () => {
    const { fake, tracker, writer } = make();
    fake.addComment('CLAIM-13', lined('old line', 'gate-log', 'status poling', 'CLAIM-12', C), FAKE_ACCOUNT);
    await writer.upsertNote('CLAIM-12', { ...say('gate-log', 'line 1'), union: true });
    const [old] = (await tracker.notesApart('CLAIM-12'))?.notCounted ?? [];
    const copy = { by: old?.by ?? null, at: null, of: [`CLAIM-13#${old?.id}`] };
    await writer.upsertNote('CLAIM-12', { ...say('gate-log', 'old line'), copy });
    const read = await tracker.getNote('CLAIM-13', 'gate-log');
    expect([read?.text, ...(read?.stories?.others ?? []).map((other) => other.text)].sort()).toEqual([
      'line 1',
      'old line',
    ]);
    // Asked for again, nothing is written.
    const comments = fake.comments('CLAIM-12').length;
    await writer.upsertNote('CLAIM-12', { ...say('gate-log', 'old line'), copy });
    expect(fake.comments('CLAIM-12')).toHaveLength(comments);
    // An ordinary write of the list after it: the original is still known as taken up.
    await writer.upsertNote('CLAIM-12', { ...say('gate-log', 'line 1\nold line\nline 2'), union: true });
    await writer.upsertNote('CLAIM-12', {
      ...say('gate-log', 'line 1\nold line\nline 2\nline 3'),
      union: true,
    });
    expect((await tracker.notesApart('CLAIM-12'))?.notCounted.map((note) => note.taken)).toEqual([true]);
    expect(fake.comments('CLAIM-12')).toHaveLength(comments);
  });
});

describe('whether a title that notes were made under is still some slice’s', () => {
  test('stories in scope that still carry it are named; a title nobody carries any more is not', async () => {
    const { tracker, writer, change } = make();
    await writer.upsertNote('CLAIM-30', say('plan', 'The plan of upload a photo.'));
    await writer.upsertNote('CLAIM-20', say('plan', 'The plan of a plain story.'));
    change('CLAIM-30', { summary: '[Web] Status polling' });
    change('CLAIM-20', { summary: '[Web] Status polling' });
    const apart = await tracker.notesApart('CLAIM-12');
    expect(apart?.notCounted.map((note) => [note.on, note.title])).toEqual([
      ['CLAIM-20', '=CLAIM-20'],
      ['CLAIM-30', 'upload a photo'],
    ]);
    // CLAIM-31 is still "upload a photo": those are its slice's records. CLAIM-20 is no longer a slice of its own.
    expect(apart?.alive).toEqual([{ title: 'upload a photo', stories: ['CLAIM-31'] }]);
    change('CLAIM-31', { summary: '[And] Something else' });
    expect((await tracker.notesApart('CLAIM-12'))?.alive).toEqual([]);
    // Out of scope it is not known to carry it.
    change('CLAIM-31', { summary: '[And] Upload a photo', labels: [] });
    expect((await tracker.notesApart('CLAIM-12'))?.alive).toEqual([]);
  });
});

describe('a title used again for new work', () => {
  test('a story that is released while another has not started is named, with when it was finished', async () => {
    const { tracker, change } = make();
    expect((await tracker.notesApart('CLAIM-12'))?.reused).toEqual([]);
    change('CLAIM-12', {
      status: { name: STAGE_TO_STATUS.released },
      updated: '2026-03-01T10:00:00.000+1100',
    });
    expect((await tracker.notesApart('CLAIM-13'))?.reused).toEqual([
      { story: 'CLAIM-12', finished: '2026-02-28', notes: null, days: null },
    ]);
    // Both under way, or both finished, is one piece of work.
    change('CLAIM-13', { status: { name: STAGE_TO_STATUS['in-build'] } });
    expect((await tracker.notesApart('CLAIM-13'))?.reused).toEqual([]);
  });

  test('a story whose notes for the slice are older than the newest story’s creation by more than the window is named', async () => {
    const issues = board();
    (issues[1] as JiraIssue).fields.created = '2025-11-01T10:00:00.000+1100';
    (issues[2] as JiraIssue).fields.created = '2026-11-01T10:00:00.000+1100';
    const { fake, tracker } = make(issues);
    fake.addComment(
      'CLAIM-12',
      lined('Old.', 'plan', T, 'CLAIM-12', C),
      FAKE_ACCOUNT,
      '2026-01-10T00:00:00.000Z',
    );
    expect((await tracker.notesApart('CLAIM-13'))?.reused).toEqual([
      { story: 'CLAIM-12', finished: null, notes: '2026-01-10', days: 60 },
    ]);
    // Within the window it is the same piece of work; the window is the config's.
    const near = make(issues, { platformStories: { platforms, reusedTitleDays: 400 } });
    near.fake.addComment(
      'CLAIM-12',
      lined('Old.', 'plan', T, 'CLAIM-12', C),
      FAKE_ACCOUNT,
      '2026-01-10T00:00:00.000Z',
    );
    expect((await near.tracker.notesApart('CLAIM-13'))?.reused).toEqual([]);
  });
});

describe('with the setting switched off after it was on', () => {
  const off = { platformStories: undefined, scope: undefined };

  test('a note that records a slice’s title is left untouched and not read: a note written now goes beside it; a story’s own note is read and replaced as always', async () => {
    const { fake, tracker } = make(board(), off);
    const writer = new JiraTrackerWriter(config(off), credentials, { fetch: fake.fetch });
    fake.addComment('CLAIM-13', lined('The slice’s plan.', 'plan', T, 'CLAIM-12', C), FAKE_ACCOUNT);
    fake.addComment('CLAIM-13', lined('A pointer.', 'slice-pointer', T, 'CLAIM-12', C), FAKE_ACCOUNT);
    fake.addComment(
      'CLAIM-20',
      lined('The story’s own.', 'plan', '=CLAIM-20', 'CLAIM-20', ['CLAIM-20']),
      FAKE_ACCOUNT,
    );
    const kept = fake.comments('CLAIM-13').map(text);
    expect(await tracker.getNote('CLAIM-13', 'plan')).toBeNull();
    expect((await tracker.getNotes('CLAIM-13', ['plan', 'flag'])).plan).toBeNull();
    await writer.upsertNote('CLAIM-13', say('plan', 'Written with the setting off.'));
    await writer.upsertNote('CLAIM-13', say('plan', 'Written again.'));
    expect(fake.comments('CLAIM-13').map(text).slice(0, 2)).toEqual(kept);
    expect(fake.comments('CLAIM-13')).toHaveLength(3);
    expect(await tracker.getNote('CLAIM-13', 'plan')).toEqual({ text: 'Written again.', by: 'Priya Shah' });
    // A story that is its own slice either way: its note is its note.
    expect(await tracker.getNote('CLAIM-20', 'plan')).toEqual({ text: 'The story’s own.', by: 'Priya Shah' });
    await writer.upsertNote('CLAIM-20', say('plan', 'Changed.'));
    expect(fake.comments('CLAIM-20')).toHaveLength(1);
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
