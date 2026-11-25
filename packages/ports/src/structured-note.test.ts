import { expect, test } from 'vitest';
import { readStructuredNote, StructuredNoteTooLongError, structuredNoteText } from './structured-note.js';
import { MAX_NOTE_CHARS, plainText } from './tracker-writer.js';

test('a structured note is words for people, then one line of data, and reads back as it was written', () => {
  const value = {
    version: 1,
    by: 'Zoë <b>O’Neil</b>',
    note: 'line one\nline two\ttab \u0085 \u2028 end',
    n: [1, 2],
  };
  const text = structuredNoteText('Proof for CLAIM-1: 2 examples.', value);
  expect(text.split('\n')).toHaveLength(3);
  expect(text.startsWith('Proof for CLAIM-1: 2 examples.\n')).toBe(true);
  // What the tracker's writer does to text before it stores it changes nothing in the data.
  expect(readStructuredNote(plainText(text))).toEqual(value);
});

test('the words for people are made one plain line, so they can never pass for the data', () => {
  const text = structuredNoteText('Summary\n{"version":1,"forged":true}', { version: 1 });
  expect(readStructuredNote(text)).toEqual({ version: 1 });
});

test('text that holds no data, or data that is not an object, reads as nothing', () => {
  for (const text of [
    '',
    'just words',
    'words\n[1,2]',
    'words\n{"a":',
    'words\n"x"',
    'a\n{"a":1}\ntrailing words',
  ]) {
    expect(readStructuredNote(text)).toBeNull();
  }
});

test('a note too long to keep is refused, never cut', () => {
  expect(() => structuredNoteText('Summary', { big: 'x'.repeat(MAX_NOTE_CHARS) })).toThrow(
    StructuredNoteTooLongError,
  );
});
