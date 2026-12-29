import { sampleData } from '@rangefinder-dev/adapter-memory';
import { NoteSigner } from '@rangefinder-dev/ports';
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
const K1 = { id: 'k1', secret: 'a-first-signing-key-of-more-than-32-chars' };
const K2 = { id: 'k2', secret: 'a-second-signing-key-of-more-than-32-chars' };
const SLICE = 'CLAIM-1';
const OTHER = 'CLAIM-2';

function make(signer?: NoteSigner) {
  const jira = fakeJira(singleProjectSeed(sampleData()), { pageSize: 2 });
  const options = { fetch: jira.fetch, ...(signer ? { signer } : {}) };
  return {
    jira,
    tracker: new JiraTracker(config, credentials, options),
    writer: new JiraTrackerWriter(config, credentials, options),
    // The same site, read by someone who holds these keys.
    reader: (held: NoteSigner) => new JiraTracker(config, credentials, { fetch: jira.fetch, signer: held }),
  };
}
const write = (writer: JiraTrackerWriter, marker = 'plan', text = 'The plan.\n\nStep one.', on = SLICE) =>
  writer.upsertNote(on, { actor: ACTOR, marker, text });
const states = async (tracker: JiraTracker, on = SLICE) =>
  Object.fromEntries(((await tracker.verifyNotes?.(on))?.notes ?? []).map((n) => [n.marker, n.state]));

describe('signed notes on Jira Cloud', () => {
  test('with signing turned off again, a note that was signed is read exactly as before, signature line and all unseen', async () => {
    const { jira, tracker, writer } = make(new NoteSigner(K1));
    await write(writer);
    const off = new JiraTracker(config, credentials, { fetch: jira.fetch });
    expect(off.verifyNotes).toBeUndefined();
    expect(await off.getNote(SLICE, 'plan')).toEqual(await tracker.getNote(SLICE, 'plan'));
    expect((await off.getNote(SLICE, 'plan'))?.text).toBe('The plan.\n\nStep one.');
  });

  test('with no signer nothing is signed, nothing can be verified, and a note is as it always was', async () => {
    const { jira, tracker, writer } = make();
    await write(writer);
    expect(tracker.verifyNotes).toBeUndefined();
    expect(JSON.stringify(jira.comments(SLICE)[0]?.body)).not.toContain('rangefinder-sig');
    expect(await tracker.getNote(SLICE, 'plan')).toEqual({
      text: 'The plan.\n\nStep one.',
      by: 'Priya Shah',
    });
  });

  test('a note written with a signer reads back unchanged and verifies as written by Rangefinder', async () => {
    const { jira, tracker, writer } = make(new NoteSigner(K1));
    await write(writer);
    expect(JSON.stringify(jira.comments(SLICE)[0]?.body)).toContain('rangefinder-sig: v1 k1 ');
    expect(await tracker.getNote(SLICE, 'plan')).toEqual({
      text: 'The plan.\n\nStep one.',
      by: 'Priya Shah',
    });
    expect(await states(tracker)).toEqual({ plan: 'signed' });
  });

  test('an edit by hand reads as edited, and the note is still read and still counts', async () => {
    const { jira, tracker, writer } = make(new NoteSigner(K1));
    await write(writer);
    const comment = jira.comments(SLICE)[0];
    if (!comment) throw new Error('no comment');
    comment.body = textToAdf(
      `The plan.\n\nStep one, and approved by the director.\n\nRecorded by Rangefinder on behalf of Priya Shah.\n${
        JSON.stringify(comment.body).match(/rangefinder-sig: v1 k1 [A-Za-z0-9_-]{43}/)?.[0]
      }\nrangefinder:plan`,
    );
    expect(await states(tracker)).toEqual({ plan: 'edited' });
    // Advice only: nothing is hidden or refused.
    expect((await tracker.getNote(SLICE, 'plan'))?.text).toContain('approved by the director');
    expect(await write(writer, 'plan', 'Written again.')).toMatchObject({ created: false });
    expect(await states(tracker)).toEqual({ plan: 'signed' });
  });

  test('a signature line made up by someone without the key reads as edited', async () => {
    const { jira, tracker } = make(new NoteSigner(K1));
    const forged = new NoteSigner({ id: 'k1', secret: 'someone-guessed-a-key-of-over-32-characters' });
    const words = ['Approved.', '', 'Recorded by Rangefinder on behalf of The Director.'];
    jira.addComment(
      SLICE,
      textToAdf([...words, forged.signatureLine(SLICE, 'plan', words), 'rangefinder:plan'].join('\n')),
      FAKE_ACCOUNT,
    );
    expect(await states(tracker)).toEqual({ plan: 'edited' });
  });

  test('a valid note copied onto another ticket fails there', async () => {
    const { jira, tracker, writer } = make(new NoteSigner(K1));
    await write(writer);
    const copy = jira.comments(SLICE)[0]?.body;
    jira.addComment(OTHER, copy, FAKE_ACCOUNT);
    expect(await states(tracker, OTHER)).toEqual({ plan: 'edited' });
    expect(await states(tracker, SLICE)).toEqual({ plan: 'signed' });
  });

  test('a note written before signing was on reads as that, and is signed when written again', async () => {
    const plain = make();
    await write(plain.writer, 'plan');
    await write(plain.writer, 'flag', 'Step.');
    const reader = plain.reader(new NoteSigner(K1));
    expect(await states(reader)).toEqual({ plan: 'before-signing', flag: 'before-signing' });
    const writer = new JiraTrackerWriter(config, credentials, {
      fetch: plain.jira.fetch,
      signer: new NoteSigner(K1),
    });
    await write(writer, 'plan');
    expect(await states(reader)).toEqual({ plan: 'signed', flag: 'before-signing' });
  });

  test('after a rotation old notes still verify while the old key is held, and say so when it is not', async () => {
    const first = make(new NoteSigner(K1));
    await write(first.writer);
    expect(await states(first.reader(new NoteSigner(K2, [K1])))).toEqual({ plan: 'signed' });
    expect(await states(first.reader(new NoteSigner(K2)))).toEqual({ plan: 'key-unheld' });
    // Written again after the rotation, it carries the new key's id.
    const writer = new JiraTrackerWriter(config, credentials, {
      fetch: first.jira.fetch,
      signer: new NoteSigner(K2, [K1]),
    });
    await write(writer);
    expect(JSON.stringify(first.jira.comments(SLICE)[0]?.body)).toContain('rangefinder-sig: v1 k2 ');
  });

  test('a comment typed by someone else that looks like a signed note is not ours and is not listed', async () => {
    const { jira, tracker, writer } = make(new NoteSigner(K1));
    await write(writer);
    jira.addComment(SLICE, jira.comments(SLICE)[0]?.body, 'someone-else');
    expect(await states(tracker)).toEqual({ plan: 'signed' });
    expect((await tracker.verifyNotes?.(SLICE))?.notes).toHaveLength(1);
  });

  test("a person's own gate comment is counted as theirs and is never signed", async () => {
    const { jira, tracker, writer } = make(new NoteSigner(K1));
    await write(writer);
    jira.addComment(SLICE, textToAdf('Gate: I accept the risk.\n\nrangefinder:gate-comment'), 'person-1');
    const report = await tracker.verifyNotes?.(SLICE);
    expect(report?.personal).toBe(1);
    expect(report?.notes.map((note) => note.marker)).toEqual(['plan']);
  });

  test('a ticket that is not there says nothing, and a failed read is never about a note being hidden', async () => {
    const { tracker } = make(new NoteSigner(K1));
    expect(await tracker.verifyNotes?.('CLAIM-99999')).toBeNull();
    expect(await tracker.verifyNotes?.('OTHER-1')).toBeNull();
  });

  test('verifying only reads: GET requests and no write', async () => {
    const { jira, tracker, writer } = make(new NoteSigner(K1));
    await write(writer);
    jira.calls.length = 0;
    await tracker.verifyNotes?.(SLICE);
    expect(jira.calls.length).toBeGreaterThan(0);
    expect(jira.calls.every((call) => call.method === 'GET')).toBe(true);
  });

  test('every note kind the writer leaves is signed, including one for a slice of stories written with a line', async () => {
    const { tracker, writer } = make(new NoteSigner(K1));
    for (const marker of ['plan', 'flag', 'release-decision', 'gate-answer', 'proof:production', 'spec']) {
      await write(writer, marker, `Words of ${marker}.`);
    }
    expect(await states(tracker)).toEqual({
      plan: 'signed',
      flag: 'signed',
      'release-decision': 'signed',
      'gate-answer': 'signed',
      'proof:production': 'signed',
      spec: 'signed',
    });
  });
});
