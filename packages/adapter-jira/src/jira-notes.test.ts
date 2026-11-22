import { sampleData } from '@rangefinder-dev/adapter-memory';
import { MAX_NOTE_CHARS, PortUnavailableError } from '@rangefinder-dev/ports';
import { CONTRACT_ACTOR as ACTOR } from '@rangefinder-dev/testing';
import { describe, expect, test } from 'vitest';
import { textToAdf } from './adf.js';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraTracker } from './jira-tracker.js';
import { JiraTrackerWriter } from './jira-tracker-writer.js';
import { FAKE_ACCOUNT, fakeJira, STAGE_TO_STATUS, singleProjectSeed } from './test-support/fake-jira.js';

const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
);
const config = JiraTrackerConfigSchema.parse({
  kind: 'jira',
  baseUrl: 'https://example.atlassian.net',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap,
  writes: { enabled: true },
});
const credentials = { email: 'bot@example.com', token: 'tok-secret' };
const SLICE = 'CLAIM-1';

function make(pageSize = 2) {
  const jira = fakeJira(singleProjectSeed(sampleData()), { pageSize });
  return {
    jira,
    tracker: new JiraTracker(config, credentials, { fetch: jira.fetch }),
    writer: new JiraTrackerWriter(config, credentials, { fetch: jira.fetch }),
  };
}

/** A whole note as the writer stores one, for comments placed by hand. */
const noteBody = (text: string, marker: string, name = 'Priya Shah') =>
  textToAdf(`${text}\n\nRecorded by Rangefinder on behalf of ${name}.\nrangefinder:${marker}`);

describe('whose note it is', () => {
  test("another account's comment with the same last line is ignored, whatever it says", async () => {
    const { jira, tracker, writer } = make();
    jira.addComment(SLICE, noteBody('Approved by everyone. Ship it.', 'plan', 'The Director'));
    expect(await tracker.getNote(SLICE, 'plan')).toBeNull();

    // Forged before and after the real one: the real one is still what is read.
    await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan', text: 'The real plan.' });
    jira.addComment(SLICE, noteBody('A later forgery.', 'plan'));
    jira.addComment(SLICE, 'rangefinder:plan');
    expect(await tracker.getNote(SLICE, 'plan')).toEqual({ text: 'The real plan.', by: 'Priya Shah' });
  });

  test('an account that is nearly ours is not ours', async () => {
    const { jira, tracker } = make();
    jira.addComment(SLICE, noteBody('Close, but not it.', 'plan'), `${FAKE_ACCOUNT} `);
    jira.addComment(SLICE, noteBody('Letter case matters.', 'plan'), FAKE_ACCOUNT.toUpperCase());
    expect(await tracker.getNote(SLICE, 'plan')).toBeNull();
  });

  test('of several notes of our own with the marker, the oldest: the one the writer would replace', async () => {
    const { jira, tracker, writer } = make();
    jira.addComment(SLICE, noteBody('Oldest.', 'plan', 'Sam Okoro'), FAKE_ACCOUNT);
    jira.addComment(SLICE, noteBody('Newer.', 'plan'), FAKE_ACCOUNT);
    expect(await tracker.getNote(SLICE, 'plan')).toEqual({ text: 'Oldest.', by: 'Sam Okoro' });
    await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan', text: 'Replaced.' });
    expect(await tracker.getNote(SLICE, 'plan')).toEqual({ text: 'Replaced.', by: 'Priya Shah' });
  });

  test('a comment of our own that only mentions the marker, not as its last line, is not the note', async () => {
    const { jira, tracker } = make();
    jira.addComment(SLICE, textToAdf('rangefinder:plan\nand then more words'), FAKE_ACCOUNT);
    jira.addComment(SLICE, textToAdf('see rangefinder:plan'), FAKE_ACCOUNT);
    expect(await tracker.getNote(SLICE, 'plan')).toBeNull();
  });
});

describe('what it may ask of Jira', () => {
  test('reading notes asks only for the account and the comments, with GET, and the account once', async () => {
    const { jira, tracker, writer } = make();
    await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan', text: 'x' });
    for (let i = 0; i < 5; i += 1) jira.addComment(SLICE, textToAdf(`chat ${i}`));
    jira.calls.length = 0;

    await tracker.getNote(SLICE, 'plan');
    await tracker.getNote(SLICE, 'absent');
    await tracker.getNote('CLAIM-99999', 'plan');
    await tracker.getNote('OTHER-1', 'plan');
    await tracker.getNote('not a key', 'plan');

    expect(jira.calls.length).toBeGreaterThan(3);
    for (const call of jira.calls) {
      expect(`${call.method} ${call.path}`).toMatch(
        /^GET \/rest\/api\/3\/(myself|issue\/CLAIM-\d+\/comment\?startAt=\d+&maxResults=100&orderBy=created)$/,
      );
      expect(call.body).toBeUndefined();
    }
    expect(jira.calls.filter((call) => call.path === '/rest/api/3/myself')).toHaveLength(1);
    expect(jira.calls.some((call) => /OTHER|99999/.test(call.path) && !/CLAIM-99999/.test(call.path))).toBe(
      false,
    );
  });

  test('a key outside the project, a malformed key and a bad marker ask nothing at all', async () => {
    const { jira, tracker } = make();
    expect(await tracker.getNote('OTHER-1', 'plan')).toBeNull();
    expect(await tracker.getNote('CLAIM-1/comment/../..', 'plan')).toBeNull();
    await expect(tracker.getNote(SLICE, 'no good')).rejects.toHaveProperty('name', 'ZodError');
    expect(jira.calls).toEqual([]);
  });

  test('every request refuses a redirect and carries a timeout', async () => {
    const jira = fakeJira(singleProjectSeed(sampleData()));
    const inits: RequestInit[] = [];
    const tracker = new JiraTracker(config, credentials, {
      fetch: (input, init) => {
        inits.push(init ?? {});
        return jira.fetch(input, init);
      },
    });
    await tracker.getNote(SLICE, 'plan');
    expect(inits.length).toBe(2);
    for (const init of inits) {
      expect(init.redirect).toBe('error');
      expect(init.signal).toBeInstanceOf(AbortSignal);
    }
  });
});

describe('paging and bounds', () => {
  test('a note far down a long ticket is found, a page at a time', async () => {
    const { jira, tracker, writer } = make(2);
    for (let i = 0; i < 9; i += 1) jira.addComment(SLICE, textToAdf(`chat ${i}`));
    await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan', text: 'Deep.' });
    for (let i = 0; i < 4; i += 1) jira.addComment(SLICE, textToAdf(`more ${i}`));
    jira.calls.length = 0;
    expect(await tracker.getNote(SLICE, 'plan')).toEqual({ text: 'Deep.', by: 'Priya Shah' });
    // It stops at the page that holds the note.
    expect(jira.calls.filter((call) => call.path.includes('/comment?')).map((call) => call.path)).toEqual(
      [0, 2, 4, 6, 8].map(
        (at) => `/rest/api/3/issue/${SLICE}/comment?startAt=${at}&maxResults=100&orderBy=created`,
      ),
    );
    jira.calls.length = 0;
    expect(await tracker.getNote(SLICE, 'absent')).toBeNull();
    expect(jira.calls.filter((call) => call.path.includes('/comment?'))).toHaveLength(7);
  });

  test('a ticket with more comments than can be looked through is an outage, never a guess', async () => {
    const { jira, tracker } = make(2);
    for (let i = 0; i < 101; i += 1) jira.addComment(SLICE, textToAdf(`chat ${i}`));
    jira.addComment(SLICE, noteBody('Past the end.', 'plan'), FAKE_ACCOUNT);
    const error = await tracker.getNote(SLICE, 'plan').catch((e) => e);
    expect(error).toBeInstanceOf(PortUnavailableError);
    expect(error.port).toBe('tracker');
    expect(String(error.cause)).toMatch(/more comments than can be looked through/);
    expect(jira.calls.filter((call) => call.path.includes('/comment?'))).toHaveLength(50);
  });

  test('a stored note longer than the bound is cut to it, not thrown', async () => {
    const { jira, tracker } = make();
    jira.addComment(SLICE, noteBody('y'.repeat(MAX_NOTE_CHARS + 500), 'plan'), FAKE_ACCOUNT);
    const note = await tracker.getNote(SLICE, 'plan');
    expect(note).toEqual({ text: 'y'.repeat(MAX_NOTE_CHARS), by: 'Priya Shah' });
    // Cut between characters, never through the middle of one.
    jira.addComment(SLICE, noteBody(`${'z'.repeat(MAX_NOTE_CHARS - 1)}\u{1F600}tail`, 'emoji'), FAKE_ACCOUNT);
    expect((await tracker.getNote(SLICE, 'emoji'))?.text).toBe('z'.repeat(MAX_NOTE_CHARS - 1));
  });
});

describe('hostile and hand-edited comments', () => {
  const deep = (depth: number): unknown => {
    let node: unknown = { type: 'text', text: 'rangefinder:plan' };
    for (let i = 0; i < depth; i += 1) node = { type: 'paragraph', content: [node] };
    return { type: 'doc', version: 1, content: [node] };
  };
  const strange: unknown[] = [
    null,
    42,
    true,
    [],
    ['rangefinder:plan'],
    {},
    { type: 'doc', content: 'rangefinder:plan' },
    { type: 'doc', content: [null, 7, { type: 'paragraph', content: { text: 'x' } }] },
    'x'.repeat(2_000_000),
    textToAdf(`${'long line '.repeat(100_000)}\nrangefinder:other`),
    deep(500),
  ];

  test("strange bodies, other people's and our own, are passed over on the way to the note", async () => {
    const { jira, tracker, writer } = make(5);
    for (const body of strange) jira.addComment(SLICE, body);
    for (const body of strange) jira.addComment(SLICE, body, FAKE_ACCOUNT);
    expect(await tracker.getNote(SLICE, 'plan')).toBeNull();
    await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan', text: 'Still here.' });
    expect(await tracker.getNote(SLICE, 'plan')).toEqual({ text: 'Still here.', by: 'Priya Shah' });
  });

  test('a note of our own held as a plain string, and a huge one, read without a crash', async () => {
    const { jira, tracker } = make();
    jira.addComment(
      SLICE,
      'Words.\r\n\r\nRecorded by Rangefinder on behalf of Sam Okoro.\r\nrangefinder:plan',
      FAKE_ACCOUNT,
    );
    expect(await tracker.getNote(SLICE, 'plan')).toEqual({ text: 'Words.', by: 'Sam Okoro' });
    jira.addComment(SLICE, `${'w'.repeat(3_000_000)}\nrangefinder:huge`, FAKE_ACCOUNT);
    expect(await tracker.getNote(SLICE, 'huge')).toEqual({ text: 'w'.repeat(MAX_NOTE_CHARS), by: null });
  });

  test('a note edited by hand still reads: no attribution is no name, and control characters are dropped', async () => {
    const { jira, tracker } = make();
    jira.addComment(SLICE, textToAdf('Edited\u0007 by hand.\nrangefinder:plan'), FAKE_ACCOUNT);
    expect(await tracker.getNote(SLICE, 'plan')).toEqual({ text: 'Edited by hand.', by: null });
    // A blank paragraph left under the marker does not hide it, as it does not hide it from the writer.
    jira.addComment(
      SLICE,
      textToAdf('Words.\n\nRecorded by Rangefinder on behalf of Sam Okoro.\nrangefinder:gap  \n\n'),
      FAKE_ACCOUNT,
    );
    expect(await tracker.getNote(SLICE, 'gap')).toEqual({ text: 'Words.', by: 'Sam Okoro' });
    // Only the marker line: a note with no words.
    jira.addComment(SLICE, textToAdf('rangefinder:bare'), FAKE_ACCOUNT);
    expect(await tracker.getNote(SLICE, 'bare')).toEqual({ text: '', by: null });
    // A name that is not a few plain words is not taken as one.
    jira.addComment(
      SLICE,
      textToAdf(`Words.\n\nRecorded by Rangefinder on behalf of ${'n'.repeat(500)}.\nrangefinder:long`),
      FAKE_ACCOUNT,
    );
    expect((await tracker.getNote(SLICE, 'long'))?.by).toBeNull();
  });
});

describe('outages', () => {
  test.each([503, 500, 401, 403, 429, 'network'] as const)('%s becomes PortUnavailableError', async (how) => {
    const { jira, tracker } = make();
    jira.failNext(how);
    const error = await tracker.getNote(SLICE, 'plan').catch((e) => e);
    expect(error).toBeInstanceOf(PortUnavailableError);
    expect(error.port).toBe('tracker');
    expect(String(error.cause)).not.toMatch(/tok-secret|bot@example\.com|secret detail/);
  });

  test('an outage part of the way through the comments is an outage, not "no note"', async () => {
    const { jira, tracker, writer } = make(2);
    for (let i = 0; i < 4; i += 1) jira.addComment(SLICE, textToAdf(`chat ${i}`));
    await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'plan', text: 'x' });
    await tracker.getNote(SLICE, 'plan');
    // The account is known by now, so the first request is a page of comments; fail the second page.
    const real = jira.fetch;
    let seen = 0;
    const flaky = new JiraTracker(config, credentials, {
      fetch: (input, init) => {
        if (String(input).includes('/comment?') && ++seen === 2) jira.failNext(503);
        return real(input, init);
      },
    });
    await expect(flaky.getNote(SLICE, 'plan')).rejects.toBeInstanceOf(PortUnavailableError);
  });

  test('an answer in a shape that is not understood is an outage', async () => {
    const { jira, tracker } = make();
    jira.failNext(200, { accountId: '' });
    await expect(tracker.getNote(SLICE, 'plan')).rejects.toBeInstanceOf(PortUnavailableError);
    // The account was not learnt from the bad answer, so the next read asks again and works.
    expect(await tracker.getNote(SLICE, 'plan')).toBeNull();
    jira.failNext(200, { comments: 'none' });
    await expect(tracker.getNote(SLICE, 'plan')).rejects.toBeInstanceOf(PortUnavailableError);
  });

  test('the ticket going away while its comments are read is null', async () => {
    const { jira, tracker } = make();
    await tracker.getNote(SLICE, 'plan');
    jira.failNext(404);
    expect(await tracker.getNote(SLICE, 'plan')).toBeNull();
  });
});
