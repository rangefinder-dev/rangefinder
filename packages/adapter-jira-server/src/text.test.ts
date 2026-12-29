import { describe, expect, test } from 'vitest';
import { linesOfOwnBody, noformat, wikiToText } from './text.js';

describe('the {noformat} body', () => {
  test('plain text goes in a block and comes back as its lines, blank ones kept', () => {
    const body = noformat('one\n\nthree');
    expect(body).toBe('{noformat}\none\n\nthree\n{noformat}');
    expect(linesOfOwnBody(body)).toEqual(['one', '', 'three']);
  });

  test('a block end inside the words is written so that it cannot end the block', () => {
    const body = noformat('before {noformat} after {NOFORMAT}');
    expect(body).toBe('{noformat}\nbefore { noformat} after { noformat}\n{noformat}');
    expect(linesOfOwnBody(body)).toEqual(['before { noformat} after { noformat}']);
  });

  test.each([
    ['text with no block', 'just a comment'],
    ['text before the block', 'hi\n{noformat}\nx\n{noformat}'],
    ['text after the block', '{noformat}\nx\n{noformat}\nmore'],
    ['a block inside a block', '{noformat}\nx\n{noformat}\ny\n{noformat}\n{noformat}'],
    ['a block with no text', '{noformat}{noformat}'],
    ['not text', 42],
  ])('%s is not one of ours', (_name, body) => {
    expect(linesOfOwnBody(body)).toBeNull();
  });

  test('a body with windows line ends is read the same', () => {
    expect(linesOfOwnBody('{noformat}\r\na\r\nb\r\n{noformat}')).toEqual(['a', 'b']);
  });
});

describe('wiki markup read as text', () => {
  test('heading marks and macros are dropped, the words stay', () => {
    expect(wikiToText('h2. Title\n{code:java}x{code}\n{panel:title=a}y{panel}')).toBe('Title\nx\ny');
  });

  test('control characters are dropped and long gaps are shortened', () => {
    expect(wikiToText('a\u0000b\n\n\n\n\nc\u202e')).toBe('ab\n\nc\u202e');
  });

  test('anything that is not text is empty', () => {
    expect(wikiToText(null)).toBe('');
    expect(wikiToText({ type: 'doc' })).toBe('');
  });
});
