import { sampleData } from '@rangefinder-dev/adapter-memory';
import { NoteSigner } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { AzureBoardsTracker } from './azure-boards-tracker.js';
import { AzureBoardsTrackerWriter } from './azure-boards-tracker-writer.js';
import { config } from './contract.test.js';
import { linesToHtml } from './html.js';
import { azureBoardsSeed, fakeAzureBoards, ME, TOKEN } from './test-support/fake-azure-boards.js';

const K1 = { id: 'k1', secret: 'a-first-signing-key-of-more-than-32-chars' };
const K2 = { id: 'k2', secret: 'a-second-signing-key-of-more-than-32-chars' };
const SLICE = 'AB-302';
const ID = 302;
const OTHER = 301;
const actor = { id: 'u', name: 'Priya Shah', email: 'p@example.com' };

function make(signer?: NoteSigner) {
  const fake = fakeAzureBoards(azureBoardsSeed(sampleData()), { pageSize: 2 });
  const options = { fetch: fake.fetch, ...(signer ? { signer } : {}) };
  return {
    fake,
    tracker: new AzureBoardsTracker(config(), { token: TOKEN }, options),
    writer: new AzureBoardsTrackerWriter(config(), { token: TOKEN }, options),
    reader: (held: NoteSigner) =>
      new AzureBoardsTracker(config(), { token: TOKEN }, { fetch: fake.fetch, signer: held }),
  };
}
const write = (writer: AzureBoardsTrackerWriter, marker = 'plan', text = 'The plan.\n\nStep one.') =>
  writer.upsertNote(SLICE, { actor, marker, text });
const states = async (tracker: AzureBoardsTracker, on = SLICE) =>
  Object.fromEntries(((await tracker.verifyNotes?.(on))?.notes ?? []).map((n) => [n.marker, n.state]));

describe('signed notes on Azure Boards', () => {
  test('with signing turned off again, a note that was signed is read exactly as before, signature line and all unseen', async () => {
    const { fake, tracker, writer } = make(new NoteSigner(K1));
    await write(writer);
    const off = new AzureBoardsTracker(config(), { token: TOKEN }, { fetch: fake.fetch });
    expect(off.verifyNotes).toBeUndefined();
    expect(await off.getNote(SLICE, 'plan')).toEqual(await tracker.getNote(SLICE, 'plan'));
    expect((await off.getNote(SLICE, 'plan'))?.text).toBe('The plan.\n\nStep one.');
  });

  test('with no signer nothing is signed and nothing can be verified', async () => {
    const { fake, tracker, writer } = make();
    await write(writer);
    expect(tracker.verifyNotes).toBeUndefined();
    expect(fake.comments(ID)[0]?.text).not.toContain('rangefinder-sig');
    expect((await tracker.getNote(SLICE, 'plan'))?.text).toBe('The plan.\n\nStep one.');
  });

  test('a signed note reads back unchanged and verifies; every kind is signed', async () => {
    const { fake, tracker, writer } = make(new NoteSigner(K1));
    for (const marker of ['plan', 'flag', 'release-decision', 'gate-answer', 'proof:production']) {
      await write(writer, marker, `Words of ${marker}, with <angle> & "quotes".`);
    }
    expect(fake.comments(ID)[0]?.text).toContain('rangefinder-sig: v1 k1 ');
    expect(await tracker.getNote(SLICE, 'plan')).toEqual({
      text: 'Words of plan, with <angle> & "quotes".',
      by: 'Priya Shah',
    });
    expect(await states(tracker)).toEqual({
      plan: 'signed',
      flag: 'signed',
      'release-decision': 'signed',
      'gate-answer': 'signed',
      'proof:production': 'signed',
    });
  });

  test('an edit reads as edited, whether or not it left our markup, and the note is still read', async () => {
    const { fake, tracker, writer } = make(new NoteSigner(K1));
    await write(writer);
    const comment = fake.comments(ID)[0];
    if (!comment) throw new Error('no comment');
    comment.text = comment.text.replace('Step one.', 'Step one, approved by the director.');
    expect(await states(tracker)).toEqual({ plan: 'edited' });
    expect((await tracker.getNote(SLICE, 'plan'))?.text).toContain('approved by the director');
    comment.text = '<div>Plain words now.</div><p>rangefinder:plan</p>';
    expect(await states(tracker)).toEqual({ plan: 'edited' });
    await write(writer);
    expect(await states(tracker)).toEqual({ plan: 'signed' });
  });

  test('a forged signature line reads as edited', async () => {
    const { fake, tracker } = make(new NoteSigner(K1));
    const forged = new NoteSigner({ id: 'k1', secret: 'someone-guessed-a-key-of-over-32-characters' });
    const words = ['Approved.', '', 'Recorded by Rangefinder on behalf of The Director.'];
    fake.addComment(
      ID,
      linesToHtml([...words, forged.signatureLine(SLICE, 'plan', words), 'rangefinder:plan'].join('\n')),
      ME,
    );
    expect(await states(tracker)).toEqual({ plan: 'edited' });
  });

  test('a valid note copied onto another work item fails there', async () => {
    const { fake, tracker, writer } = make(new NoteSigner(K1));
    await write(writer);
    fake.addComment(OTHER, fake.comments(ID)[0]?.text ?? '', ME);
    expect(await states(tracker, 'AB-301')).toEqual({ plan: 'edited' });
    expect(await states(tracker)).toEqual({ plan: 'signed' });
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
    fake.addComment(ID, fake.comments(ID)[0]?.text ?? '', 'someone-else');
    fake.calls.length = 0;
    expect((await tracker.verifyNotes?.(SLICE))?.notes).toHaveLength(1);
    // The one POST is the batch read of work items, which changes nothing.
    const writes = fake.calls.filter(
      (call) => call.method !== 'GET' && !call.path.includes('/workitemsbatch'),
    );
    expect(writes).toEqual([]);
    expect(await tracker.verifyNotes?.('AB-99999')).toBeNull();
  });
});
