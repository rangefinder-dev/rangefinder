import { describe, expect, test } from 'vitest';
import { htmlToText, linesOfOwnHtml, linesToHtml } from './html.js';

describe('the text Azure Boards keeps as HTML', () => {
  test('lines go out escaped and come back exactly', () => {
    const lines = ['a <b>bold</b> & "quoted"', '', '  spaced  ', '&amp; already', ''];
    expect(linesOfOwnHtml(linesToHtml(lines.join('\n')))).toEqual(lines);
  });

  test('anything that is not what the writer makes is not read as ours', () => {
    expect(linesOfOwnHtml('<p>hello</p>')).toBeNull();
    expect(linesOfOwnHtml('<div>a</div> trailing')).toBeNull();
    expect(linesOfOwnHtml('<div><b>a</b></div>')).toBeNull();
  });

  test('a description is read as plain lines, with tags dropped and entities decoded', () => {
    expect(
      htmlToText('<div>A &amp; B</div><p>Given <b>x</b><br>When y</p><ul><li>one</li><li>two</li></ul>'),
    ).toBe('A & B\nGiven x\nWhen y\n- one\n- two');
  });

  test('script and event handlers are only text once the tags are gone', () => {
    const out = htmlToText('<img src=x onerror=alert(1)><script>alert(2)</script>safe');
    expect(out).not.toContain('<');
  });
});
