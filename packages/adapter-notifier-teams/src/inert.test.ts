import { describe, expect, it } from 'vitest';
import { inert, linkTarget, markdownLink } from './index.js';

/**
 * What "inert" means, written independently of how `inert` achieves it: no character that any
 * Markdown or HTML reader treats as markup is left, nothing a chat tool would turn into a link by
 * itself, nothing at the start that opens a list, heading or quote, and nothing invisible.
 */
export function expectInert(text: string): void {
  expect(text).not.toMatch(/[\\[\]<>*_`~&]/);
  expect(text).not.toMatch(/:\/\//);
  expect(text).not.toMatch(/www\./i);
  expect(text).not.toMatch(/^\s*(#|[-+=|]|\d+[.)])/);
  expect(text).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/);
  expect(text).not.toMatch(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/);
  expect(text).toBe(text.trim());
  expect(text.length).toBeGreaterThan(0);
}

const HOSTILE = [
  '[x](https://evil.example)',
  '![i](https://evil.example/pixel.png)',
  '<at>everyone</at>',
  '&lt;at&gt;everyone&lt;/at&gt;',
  '&#91;x&#93;(https://evil.example)',
  '**bold**',
  '__bold__ and _italic_ and *italic*',
  '# heading',
  '   ## heading after spaces',
  '- list',
  '+ list',
  '* list',
  '1. numbered',
  '12) numbered',
  '> quote',
  '---',
  '===',
  '| a | b |',
  'back\\slash \\[x\\](https://evil.example)',
  'a title containing ]( and ](https://evil.example)',
  '](https://evil.example) [',
  '<https://evil.example>',
  'see https://evil.example/login now',
  'see WWW.evil.example now',
  '`code` and ~~struck~~',
  '<img src=x onerror=alert(1)> <script>alert(1)</script>',
  'invoice \u202egnp.exe',
  '\u2066hidden\u2069 \u200fmark\u200e \u061c',
  'line one\n# heading on line two\r\n- list on line three',
  'tab\tand\u0000nul\u001b[31m and \u2028 separators \u2029',
  '\n\n- list after blank lines',
  '\u202e# heading behind an override',
  '[x]: https://evil.example "reference definition"',
];

describe('inert', () => {
  it.each(HOSTILE)('makes %j inert', (hostile) => {
    expectInert(inert(hostile, 300));
  });

  it('leaves ordinary text exactly as it was', () => {
    for (const plain of [
      'Pay by card (first slice): 3 days in Build!',
      'Café régulier, 12 tasks; 50% done',
      'Übergrößenträger 日本語 العربية',
      'family 👨\u200d👩\u200d👧 emoji',
      'version 1.4 is out',
      'a - b + c = d # e',
    ]) {
      expect(inert(plain, 300)).toBe(plain);
    }
  });

  it('keeps the words readable when it swaps a character', () => {
    expect(inert('**bold** [x](https://evil.example)', 300)).toBe('∗∗bold∗∗ ❲x❳(https:⁄⁄evil.example)');
    expect(inert('# heading', 300)).toBe('＃ heading');
    expect(inert('- list', 300)).toBe('‐ list');
    expect(inert('1. numbered', 300)).toBe('1․ numbered');
    expect(inert('<at>everyone</at>', 300)).toBe('‹at›everyone‹/at›');
    expect(inert('snake_case', 300)).toBe('snakeˍcase');
  });

  it('joins lines into one', () => {
    expect(inert('one\n\n  two\r\nthree', 300)).toBe('one two three');
  });

  it('cuts long text to the bound, by whole characters', () => {
    const cut = inert('x'.repeat(10_000), 300);
    expect([...cut]).toHaveLength(300);
    expect(cut.endsWith('…')).toBe(true);
    expectInert(inert(`${'['.repeat(5_000)}${'](https://evil.example)'.repeat(500)}`, 300));

    const emoji = inert('😀'.repeat(10_000), 50);
    expect([...emoji]).toHaveLength(50);
    // A cut through the middle of a pair would leave half a character, which is not valid text.
    expect(emoji).not.toMatch(/\p{Cs}/u);
    expect(inert('half \ud83d of a pair \ude00', 300)).toBe('half \ufffd of a pair \ufffd');
  });

  it('never returns nothing, so a block or a link always has something to show', () => {
    for (const empty of ['', '   ', '\n\t', '\u202e\u200f', '\u0000']) {
      expect(inert(empty, 300)).toBe('…');
    }
  });

  it('handles a very large input quickly', () => {
    const started = Date.now();
    expectInert(inert('*_[<'.repeat(2_000_000), 300));
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe('linkTarget', () => {
  it('accepts an https address', () => {
    expect(linkTarget('https://rangefinder.example.test/slices/S-1?tab=tasks#top')).toBe(
      'https://rangefinder.example.test/slices/S-1?tab=tasks#top',
    );
  });

  it.each([
    'http://rangefinder.example.test/',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'file:///etc/passwd',
    'msteams://teams.microsoft.com/l/chat',
    '//evil.example/',
    '/slices/S-1',
    'not a url',
    '',
    ' https://',
    'https://user:pass@rangefinder.example.test/',
    'https://user@rangefinder.example.test/',
    `https://rangefinder.example.test/${'a'.repeat(5_000)}`,
  ])('refuses %j', (url) => {
    expect(linkTarget(url)).toBeUndefined();
  });

  it('encodes every character that could end the link early or start markup', () => {
    const target = linkTarget(
      'https://rangefinder.example.test/a b)c(d]e[f*g_h~i`j\\k<l>m"n\'o!p?q=r s)t#u)v',
    );
    expect(target).toMatch(/^https:\/\/[A-Za-z0-9\-./:?#=&%+,;@]+$/);
    expect(target).toContain('%29');
    expect(target).not.toContain(' ');
    // Still the same address once decoded by whoever follows it.
    expect(new URL(target as string).hostname).toBe('rangefinder.example.test');
    expect(decodeURIComponent(new URL(target as string).search)).toBe('?q=r s)t');
  });

  it('writes a host in another script in its ASCII form, so it cannot pass for a different one', () => {
    expect(linkTarget('https://раураl.example.test/')).toMatch(/^https:\/\/xn--[a-z0-9-]+\.example\.test\/$/);
  });
});

describe('markdownLink', () => {
  it('writes a link whose text cannot break out and whose address cannot be ended early', () => {
    const link = markdownLink(
      'a title containing ]( and [x](https://evil.example)',
      'https://ok.example.test/a)b c',
      300,
    );
    expect(link).toMatch(/^\[[^[\]\\]*\]\(https:\/\/ok\.example\.test\/a%29b%20c\)$/);
    expect(link).not.toContain('https://evil.example');
  });

  it('writes only the text when the address is not https', () => {
    const text = markdownLink('Pay by card', 'javascript:alert(1)', 300);
    expect(text).toBe('Pay by card');
  });

  it('writes only the text when there is no address', () => {
    expect(markdownLink('**Pay** by card', undefined, 300)).toBe('∗∗Pay∗∗ by card');
  });
});
