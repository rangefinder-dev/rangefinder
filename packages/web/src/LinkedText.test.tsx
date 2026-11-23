import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LinkedText } from './LinkedText';

const show = (text: string) => render(<p data-testid="p">{<LinkedText text={text} />}</p>);
const links = () => screen.queryAllByRole('link');
const hrefs = () => links().map((link) => link.getAttribute('href'));

describe('LinkedText', () => {
  it('shows text with no address in it as it is', () => {
    show('Nothing to open here.\nTwo lines.');
    expect(links()).toHaveLength(0);
    expect(screen.getByTestId('p').textContent).toBe('Nothing to open here.\nTwo lines.');
  });

  it('makes an https address a link whose words are the address, and keeps the rest', () => {
    show('See https://example.com/design?id=1#top for the design');
    const [link] = links();
    expect(link).toHaveAttribute('href', 'https://example.com/design?id=1#top');
    expect(link).toHaveTextContent('https://example.com/design?id=1#top');
    expect(link).toHaveAttribute('title', 'https://example.com/design?id=1#top');
    expect(screen.getByTestId('p').textContent).toBe(
      'See https://example.com/design?id=1#top for the design',
    );
  });

  it('opens in a new tab, tells nobody where it came from, and says so in its name', () => {
    show('https://example.com/a');
    const link = screen.getByRole('link', { name: 'https://example.com/a (opens in a new tab)' });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer noopener');
  });

  it('links every address in the text, also one that starts or ends it', () => {
    show('https://a.example/1 and https://b.example/2\nthen https://c.example/3');
    expect(hrefs()).toEqual(['https://a.example/1', 'https://b.example/2', 'https://c.example/3']);
    expect(screen.getByTestId('p').textContent).toBe(
      'https://a.example/1 and https://b.example/2\nthen https://c.example/3',
    );
  });

  it.each([
    'http://example.com/plain',
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'www.example.com',
    'example.com/path',
    'ftp://example.com',
    '//example.com/x',
    'https://',
    'https:// example.com',
    'https://user:secret@example.com/',
    'https://user@example.com/',
    'https://exa\u0001mple.com/',
    `https://example.com/${'a'.repeat(2100)}`,
    '<a href="http://example.com">x</a>',
  ])('leaves %s as plain text', (text) => {
    show(text);
    expect(links()).toHaveLength(0);
    expect(screen.getByTestId('p').textContent).toBe(text);
  });

  it('never makes markup of what the text says', () => {
    show('<img src=x onerror=alert(1)> https://example.com/"onmouseover="alert(1)');
    expect(document.querySelector('img')).toBeNull();
    for (const link of links()) expect(link.getAttribute('onmouseover')).toBeNull();
    expect(screen.getByTestId('p').textContent).toBe(
      '<img src=x onerror=alert(1)> https://example.com/"onmouseover="alert(1)',
    );
  });

  it.each([
    ['Read https://example.com/a.', 'https://example.com/a'],
    ['Read https://example.com/a, then', 'https://example.com/a'],
    ['Is it https://example.com/a?', 'https://example.com/a'],
    ['Yes: https://example.com/a!', 'https://example.com/a'],
    ['One https://example.com/a; two', 'https://example.com/a'],
    ['Here https://example.com/a:', 'https://example.com/a'],
    ['(see https://example.com/a)', 'https://example.com/a'],
    ['[https://example.com/a]', 'https://example.com/a'],
    ['{https://example.com/a}', 'https://example.com/a'],
    ['<https://example.com/a>', 'https://example.com/a'],
    ['"https://example.com/a"', 'https://example.com/a'],
    ["'https://example.com/a'", 'https://example.com/a'],
    ['(see https://example.com/a).', 'https://example.com/a'],
    ['[the doc](https://example.com/a)', 'https://example.com/a'],
    ['https://example.com/a?x=1&y=2.', 'https://example.com/a?x=1&y=2'],
  ])('in %s the punctuation after the address is not part of it', (text, href) => {
    show(text);
    expect(hrefs()).toEqual([href]);
    expect(screen.getByTestId('p').textContent).toBe(text);
  });

  it('keeps a closing bracket whose opener is inside the address', () => {
    show('See https://en.example.org/wiki/Slice_(software) and (https://en.example.org/wiki/Cut_(a)).');
    expect(hrefs()).toEqual([
      'https://en.example.org/wiki/Slice_(software)',
      'https://en.example.org/wiki/Cut_(a)',
    ]);
  });

  it('shortens a long address in the middle; the whole of it stays in the href and the title', () => {
    const address = `https://example.com/${'long-part/'.repeat(20)}end`;
    show(address);
    const [link] = links();
    expect(link).toHaveAttribute('href', address);
    expect(link).toHaveAttribute('title', address);
    const shown = link?.textContent ?? '';
    expect(shown.length).toBeLessThanOrEqual(80);
    expect(shown).toMatch(/^https:\/\/example\.com\/long-part\/.*….*end$/);
    expect(link).toHaveAccessibleName(`${shown} (opens in a new tab)`);
  });

  it('shows an address of 80 characters whole', () => {
    const address = `https://example.com/${'a'.repeat(60)}`;
    expect(address).toHaveLength(80);
    show(address);
    expect(links()[0]).toHaveTextContent(address);
  });

  it('does not cut a long address through the middle of a character', () => {
    const address = `https://example.com/${'😀'.repeat(60)}`;
    show(address);
    const shown = links()[0]?.textContent ?? '';
    // Half of a pair would not survive being encoded and decoded.
    expect(new TextDecoder().decode(new TextEncoder().encode(shown))).toBe(shown);
    expect(shown).not.toContain('�');
  });

  it('does not link an address that was cut short', () => {
    // A long text is clipped with an ellipsis: what is left of an address goes somewhere else.
    show('See https://example.com/a-long-pa…');
    expect(links()).toHaveLength(0);
    expect(screen.getByTestId('p').textContent).toBe('See https://example.com/a-long-pa…');
  });

  it('links at most 50 addresses; the rest stay as text', () => {
    const text = Array.from({ length: 60 }, (_, n) => `https://example.com/${n}`).join(' ');
    show(text);
    expect(links()).toHaveLength(50);
    expect(hrefs().at(-1)).toBe('https://example.com/49');
    expect(screen.getByTestId('p').textContent).toBe(text);
  });

  it.each([
    ['fragments apart', 'https:// '.repeat(20_000)],
    ['fragments in one run', 'https://'.repeat(20_000)],
    ['fragments that fail late', 'https://[x '.repeat(20_000)],
    ['brackets to trim', `https://a${')'.repeat(1_900)} `.repeat(100)],
    ['one very long run', `https://example.com/${'a'.repeat(200_000)}`],
  ])('stays fast and whole on a very long text: %s', (_name, text) => {
    const started = performance.now();
    show(text);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(links().length).toBeLessThanOrEqual(50);
    expect(screen.getByTestId('p').textContent).toBe(text);
  });

  it('renders nothing for empty text', () => {
    show('');
    expect(screen.getByTestId('p').textContent).toBe('');
  });

  it('never shortens the host: what is read always names where the link goes', () => {
    const long =
      'https://accounts.google.com.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.evil.example/pppppppppp/signin/v2/identifier/and/more/and/more';
    render(<LinkedText text={long} />);
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', long);
    expect(link.textContent).toContain('accounts.google.com.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.evil.example');
    expect(link.textContent?.length).toBeLessThan(long.length);
  });
});
