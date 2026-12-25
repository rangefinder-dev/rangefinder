// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const dir = fileURLToPath(new URL('..', import.meta.url));
const styles = readFileSync(`${dir}/styles.css`, 'utf8');

/** The tokens a rule sets, as name to value. */
function tokens(block: string): Record<string, string> {
  const found: Record<string, string> = {};
  for (const match of block.matchAll(/(--[a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g))
    found[match[1] ?? ''] = match[2] ?? '';
  return found;
}
/** The text between the braces of the rule that starts with `selector`. */
function blockOf(selector: string): string {
  const start = styles.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no rule for ${selector}`);
  return styles.slice(start, styles.indexOf('}', start));
}

const light = tokens(blockOf(':root'));
const dark = { ...light, ...tokens(blockOf(':root[data-theme="dark"]')) };
const darkByDevice = { ...light, ...tokens(blockOf(':root:not([data-theme="light"])')) };

function luminance(hex: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a: string, b: string): number {
  const [hi = 0, lo = 0] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Text and the grounds it is put on: WCAG AA for body text is 4.5 to 1. */
const PAIRS: Array<[string, string]> = [
  ['--text', '--bg'],
  ['--text', '--surface'],
  ['--text', '--chip'],
  ['--text', '--warn-bg'],
  ['--muted', '--bg'],
  ['--muted', '--surface'],
  ['--muted', '--chip'],
  ['--accent', '--bg'],
  ['--accent', '--surface'],
  ['--accent', '--chip'],
  ['--on-accent', '--accent'],
  ['--warn', '--warn-bg'],
  ['--warn', '--surface'],
  ['--warn', '--bg'],
];

describe('colour contrast of the tokens, in both themes', () => {
  for (const [theme, set] of [
    ['light', light],
    ['dark (chosen)', dark],
    ['dark (by the device)', darkByDevice],
  ] as const) {
    for (const [fg, bg] of PAIRS) {
      it(`${theme}: ${fg} on ${bg} is at least 4.5 to 1`, () => {
        expect(set[fg], fg).toBeDefined();
        expect(set[bg], bg).toBeDefined();
        expect(ratio(set[fg] ?? '', set[bg] ?? '')).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it('sets the same dark tokens whether the person or the device chose dark', () => {
    expect(darkByDevice).toEqual(dark);
  });

  it('uses no colour token that is not defined, so a fallback colour never lands on the wrong theme', () => {
    const sheets = ['styles.css', 'upstream.css', 'release-proof.css', 'boards.css', 'release-board.css'];
    for (const name of sheets) {
      const text = readFileSync(`${dir}/${name}`, 'utf8');
      expect(text, name).not.toMatch(/var\(--warning\b/);
      expect(text, name).not.toMatch(/var\(--mono\b/);
    }
  });
});

describe('a small screen', () => {
  it('wraps a block of code instead of scrolling the page sideways', () => {
    expect(styles).toMatch(/\npre \{[^}]*white-space:\s*pre-wrap/);
  });

  it('does not force a text box wider than the screen', () => {
    expect(styles).not.toMatch(/min-width:\s*min\(28rem,\s*80vw\)/);
  });

  it('scrolls the release board inside its own box', () => {
    const board = readFileSync(`${dir}/release-board.css`, 'utf8');
    expect(board).toMatch(/\.release-scroll\s*\{[^}]*overflow-x:\s*auto/);
  });
});
