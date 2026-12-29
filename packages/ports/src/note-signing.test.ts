import { describe, expect, test } from 'vitest';
import {
  canonicalLines,
  NOTE_SIGNATURE_PREFIX,
  NoteKeyError,
  NoteSigner,
  NoteSigningConfigSchema,
  takeSignatureLine,
} from './note-signing.js';

const K1 = { id: 'k1', secret: 'a-first-signing-key-of-more-than-32-chars' };
const K2 = { id: 'k2', secret: 'a-second-signing-key-of-more-than-32-chars' };
const WORDS = ['The plan.', '', 'Recorded by Rangefinder on behalf of Priya Shah.'];

/** A note as the writer stores it: the words, the signature line, the marker last. */
const stored = (signer: NoteSigner, ticket = 'CLAIM-1', marker = 'plan', words = WORDS) => [
  ...words,
  signer.signatureLine(ticket, marker, words),
  `rangefinder:${marker}`,
];

describe('a signature', () => {
  test('is HMAC-SHA256 under a key id, in one plain line', () => {
    const line = new NoteSigner(K1).signatureLine('CLAIM-1', 'plan', WORDS);
    expect(line).toMatch(/^rangefinder-sig: v1 k1 [A-Za-z0-9_-]{43}$/);
    expect(line.startsWith(NOTE_SIGNATURE_PREFIX)).toBe(true);
  });

  test('checks out for the note that was signed', () => {
    const signer = new NoteSigner(K1);
    expect(signer.verify('CLAIM-1', 'plan', stored(signer))).toBe('signed');
  });

  test('cannot be forged without the key: a signature made with another key is an edit', () => {
    const forger = new NoteSigner({ id: 'k1', secret: 'not-the-real-key-but-it-is-long-enough-xx' });
    const signer = new NoteSigner(K1);
    expect(signer.verify('CLAIM-1', 'plan', stored(forger))).toBe('edited');
  });

  test('fails once a word is changed, however small', () => {
    const signer = new NoteSigner(K1);
    const note = stored(signer);
    note[0] = 'The plan!';
    expect(signer.verify('CLAIM-1', 'plan', note)).toBe('edited');
    const attributed = stored(signer);
    attributed[2] = 'Recorded by Rangefinder on behalf of Someone Else.';
    expect(signer.verify('CLAIM-1', 'plan', attributed)).toBe('edited');
  });

  test('fails when a line is added or removed', () => {
    const signer = new NoteSigner(K1);
    const added = stored(signer);
    added.splice(1, 0, 'Approved by everyone.');
    expect(signer.verify('CLAIM-1', 'plan', added)).toBe('edited');
    const removed = stored(signer);
    removed.splice(0, 1);
    expect(signer.verify('CLAIM-1', 'plan', removed)).toBe('edited');
  });

  test('fails when copied onto another ticket: the ticket key is signed', () => {
    const signer = new NoteSigner(K1);
    expect(signer.verify('CLAIM-2', 'plan', stored(signer))).toBe('edited');
  });

  test('fails when copied to another kind of note: the kind is signed', () => {
    const signer = new NoteSigner(K1);
    const note = stored(signer, 'CLAIM-1', 'plan');
    note[note.length - 1] = 'rangefinder:release-decision';
    expect(signer.verify('CLAIM-1', 'release-decision', note)).toBe('edited');
  });

  test('is not upset by how a tracker lays text out, and by nothing else', () => {
    const signer = new NoteSigner(K1);
    const line = signer.signatureLine('CLAIM-1', 'plan', WORDS);
    // Spacing, repeated blank lines and a trailing blank line are the tracker's.
    const laidOut = [
      '  The   plan.  ',
      '',
      '',
      'Recorded by Rangefinder on behalf of Priya Shah.',
      line,
      'rangefinder:plan',
      '',
    ];
    expect(signer.verify('CLAIM-1', 'plan', laidOut)).toBe('signed');
    expect(canonicalLines(['a  b', '', '', 'c', ''])).toBe('a b\n\nc');
  });

  test('a note with no signature line reads as written before signing', () => {
    const signer = new NoteSigner(K1);
    expect(signer.verify('CLAIM-1', 'plan', [...WORDS, 'rangefinder:plan'])).toBe('before-signing');
  });

  test('a signature line that is not one is an edit', () => {
    const signer = new NoteSigner(K1);
    for (const bad of [
      'rangefinder-sig: v1 k1 short',
      'rangefinder-sig: v2 k1 AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      'rangefinder-sig:',
    ]) {
      expect(signer.verify('CLAIM-1', 'plan', [...WORDS, bad, 'rangefinder:plan'])).toBe('edited');
    }
  });

  test('a signature taken off a signed note leaves one that reads as before signing, and says so', () => {
    const signer = new NoteSigner(K1);
    const note = stored(signer).filter((line) => !line.startsWith('rangefinder-sig'));
    expect(signer.verify('CLAIM-1', 'plan', note)).toBe('before-signing');
  });
});

describe('rotating the key', () => {
  test('notes signed with a previous key still check out while it is held, and new ones use the new key', () => {
    const old = new NoteSigner(K1);
    const rotated = new NoteSigner(K2, [K1]);
    expect(rotated.keyId).toBe('k2');
    expect(rotated.heldIds).toEqual(['k2', 'k1']);
    expect(rotated.verify('CLAIM-1', 'plan', stored(old))).toBe('signed');
    expect(rotated.signatureLine('CLAIM-1', 'plan', WORDS)).toContain(' k2 ');
    expect(rotated.verify('CLAIM-1', 'plan', stored(rotated))).toBe('signed');
  });

  test('a note signed with a key that is no longer held says so, and is never read as an edit', () => {
    const old = new NoteSigner(K1);
    const retired = new NoteSigner(K2);
    expect(retired.verify('CLAIM-1', 'plan', stored(old))).toBe('key-unheld');
  });

  test('a held key id with the wrong key is an edit', () => {
    const wrong = new NoteSigner({ id: 'k1', secret: K2.secret });
    expect(new NoteSigner(K1).verify('CLAIM-1', 'plan', stored(wrong))).toBe('edited');
  });
});

describe('keys', () => {
  test('a short key is refused, in words that never hold it', () => {
    let said = '';
    try {
      new NoteSigner({ id: 'k1', secret: 'too-short-secret' });
    } catch (error) {
      expect(error).toBeInstanceOf(NoteKeyError);
      said = (error as Error).message;
    }
    expect(said).toContain('at least 32');
    expect(said).not.toContain('too-short-secret');
  });

  test('a key id used twice is refused', () => {
    expect(() => new NoteSigner(K1, [K1])).toThrow(NoteKeyError);
  });

  test('the config names keys, never holds one', () => {
    expect(NoteSigningConfigSchema.parse({ keyEnv: 'NOTE_KEY' })).toEqual({
      enabled: false,
      keyId: 'k1',
      keyEnv: 'NOTE_KEY',
      previous: [],
    });
    expect(NoteSigningConfigSchema.safeParse({ keyEnv: 'has a space' }).success).toBe(false);
    expect(
      NoteSigningConfigSchema.safeParse({ keyEnv: 'A', previous: [{ id: 'k1', keyEnv: 'B' }] }).success,
    ).toBe(false);
    expect(NoteSigningConfigSchema.safeParse({ keyEnv: 'A', extra: 1 }).success).toBe(false);
  });
});

describe('taking the signature line off', () => {
  test('takes the last line when it starts like one, and leaves other lines', () => {
    const lines = ['words', `${NOTE_SIGNATURE_PREFIX}v1 k1 x`];
    expect(takeSignatureLine(lines)).toBe(`${NOTE_SIGNATURE_PREFIX.trim()} v1 k1 x`);
    expect(lines).toEqual(['words']);
    const plain = ['words'];
    expect(takeSignatureLine(plain)).toBeNull();
    expect(plain).toEqual(['words']);
  });
});
