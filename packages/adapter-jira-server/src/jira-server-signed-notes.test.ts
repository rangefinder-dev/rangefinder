import { sampleData } from '@rangefinder-dev/adapter-memory';
import { NoteSigner } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { config } from './contract.test.js';
import { JiraServerTracker } from './jira-server-tracker.js';
import { JiraServerTrackerWriter } from './jira-server-tracker-writer.js';
import { fakeJiraServer, jiraServerSeed, ME, TOKEN } from './test-support/fake-jira-server.js';

const K1 = { id: 'k1', secret: 'a-first-signing-key-of-more-than-32-chars' };
const K2 = { id: 'k2', secret: 'a-second-signing-key-of-more-than-32-chars' };
const SLICE = 'CLAIM-301';
const OTHER = 'CLAIM-302';
const actor = { id: 'u1', name: 'Ada', email: 'ada@example.com' } as never;

function make(signer?: NoteSigner) {
  const fake = fakeJiraServer(jiraServerSeed(sampleData()), { pageSize: 2 });
  const options = { fetch: fake.fetch, ...(signer ? { signer } : {}) };
  return {
    fake,
    tracker: new JiraServerTracker(config(), { token: TOKEN }, options),
    writer: new JiraServerTrackerWriter(config(), { token: TOKEN }, options),
    reader: (held: NoteSigner) =>
      new JiraServerTracker(config(), { token: TOKEN }, { fetch: fake.fetch, signer: held }),
  };
}
const write = (
  writer: JiraServerTrackerWriter,
  marker = 'plan',
  text = 'The plan.\n\nStep one.',
  on = SLICE,
) => writer.upsertNote(on, { actor, marker, text });
const states = async (tracker: JiraServerTracker, on = SLICE) =>
  Object.fromEntries(((await tracker.verifyNotes?.(on))?.notes ?? []).map((n) => [n.marker, n.state]));
const signatureOf = (body: string) => body.match(/rangefinder-sig: v1 \S+ [A-Za-z0-9_-]{43}/)?.[0] ?? '';

describe('signed notes on Jira Server', () => {
  test('with signing turned off again, a note that was signed is read exactly as before, signature line and all unseen', async () => {
    const { fake, tracker, writer } = make(new NoteSigner(K1));
    await write(writer);
    const off = new JiraServerTracker(config(), { token: TOKEN }, { fetch: fake.fetch });
    expect(off.verifyNotes).toBeUndefined();
    expect(await off.getNote(SLICE, 'plan')).toEqual(await tracker.getNote(SLICE, 'plan'));
    expect((await off.getNote(SLICE, 'plan'))?.text).toBe('The plan.\n\nStep one.');
  });

  test('with no signer nothing is signed and nothing can be verified', async () => {
    const { fake, tracker, writer } = make();
    await write(writer);
    expect(tracker.verifyNotes).toBeUndefined();
    expect(fake.comments(SLICE)[0]?.body).not.toContain('rangefinder-sig');
    expect((await tracker.getNote(SLICE, 'plan'))?.text).toBe('The plan.\n\nStep one.');
  });

  test('a signed note reads back unchanged and verifies; every kind is signed', async () => {
    const { fake, tracker, writer } = make(new NoteSigner(K1));
    for (const marker of ['plan', 'flag', 'release-decision', 'gate-answer', 'proof:production']) {
      await write(writer, marker, `Words of ${marker}.`);
    }
    expect(fake.comments(SLICE)[0]?.body).toContain('rangefinder-sig: v1 k1 ');
    expect(await tracker.getNote(SLICE, 'plan')).toEqual({ text: 'Words of plan.', by: 'Ada' });
    expect(await states(tracker)).toEqual({
      plan: 'signed',
      flag: 'signed',
      'release-decision': 'signed',
      'gate-answer': 'signed',
      'proof:production': 'signed',
    });
  });

  test('a note with {noformat} in its words still verifies', async () => {
    const { tracker, writer } = make(new NoteSigner(K1));
    await write(writer, 'plan', 'a {noformat} b');
    expect(await states(tracker)).toEqual({ plan: 'signed' });
  });

  test('an edit reads as edited, and the note is still read, and is signed again when written again', async () => {
    const { fake, tracker, writer } = make(new NoteSigner(K1));
    await write(writer);
    const comment = fake.comments(SLICE)[0];
    if (!comment) throw new Error('no comment');
    comment.body = comment.body.replace('Step one.', 'Step one, approved by the director.');
    expect(await states(tracker)).toEqual({ plan: 'edited' });
    expect((await tracker.getNote(SLICE, 'plan'))?.text).toContain('approved by the director');
    await write(writer);
    expect(await states(tracker)).toEqual({ plan: 'signed' });
  });

  test('a comment edited in the editor, which leaves our shape, reads as edited too', async () => {
    const { fake, tracker, writer } = make(new NoteSigner(K1));
    await write(writer);
    const comment = fake.comments(SLICE)[0];
    if (!comment) throw new Error('no comment');
    comment.body = 'Plain words now.\n\nrangefinder:plan';
    expect(await states(tracker)).toEqual({ plan: 'edited' });
  });

  test('a forged signature line reads as edited', async () => {
    const { fake, tracker } = make(new NoteSigner(K1));
    const forged = new NoteSigner({ id: 'k1', secret: 'someone-guessed-a-key-of-over-32-characters' });
    const words = ['Approved.', '', 'Recorded by Rangefinder on behalf of The Director.'];
    fake.addComment(
      SLICE,
      `{noformat}\n${[...words, forged.signatureLine(SLICE, 'plan', words), 'rangefinder:plan'].join('\n')}\n{noformat}`,
      ME,
    );
    expect(await states(tracker)).toEqual({ plan: 'edited' });
  });

  test('a valid note copied onto another ticket fails there', async () => {
    const { fake, tracker, writer } = make(new NoteSigner(K1));
    await write(writer);
    fake.addComment(OTHER, fake.comments(SLICE)[0]?.body ?? '', ME);
    expect(signatureOf(fake.comments(OTHER)[0]?.body ?? '')).toBe(
      signatureOf(fake.comments(SLICE)[0]?.body ?? ''),
    );
    expect(await states(tracker, OTHER)).toEqual({ plan: 'edited' });
    expect(await states(tracker, SLICE)).toEqual({ plan: 'signed' });
  });

  test('a note from before signing reads as that', async () => {
    const plain = make();
    await write(plain.writer);
    expect(await states(plain.reader(new NoteSigner(K1)))).toEqual({ plan: 'before-signing' });
  });

  test('rotation: the old key checks while held; without it the note says so', async () => {
    const first = make(new NoteSigner(K1));
    await write(first.writer);
    expect(await states(first.reader(new NoteSigner(K2, [K1])))).toEqual({ plan: 'signed' });
    expect(await states(first.reader(new NoteSigner(K2)))).toEqual({ plan: 'key-unheld' });
  });

  test("another account's look-alike is not listed; verifying only reads", async () => {
    const { fake, tracker, writer } = make(new NoteSigner(K1));
    await write(writer);
    fake.addComment(SLICE, fake.comments(SLICE)[0]?.body ?? '', 'someone-else');
    fake.calls.length = 0;
    expect((await tracker.verifyNotes?.(SLICE))?.notes).toHaveLength(1);
    expect(fake.calls.every((call) => call.method === 'GET' || call.path.endsWith('/search'))).toBe(true);
    expect(await tracker.verifyNotes?.('CLAIM-99999')).toBeNull();
  });
});
