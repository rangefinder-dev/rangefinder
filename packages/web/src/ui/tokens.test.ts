// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const dir = fileURLToPath(new URL('.', import.meta.url));
const files = readdirSync(dir).filter((name) => /\.(css|tsx?)$/.test(name) && !/\.test\./.test(name));

const stripComments = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** A thin line (border, outline, shadow) is a drawing width, not spacing, and may be written in px. */
const LINE = /^(border|outline|box-shadow)/;

describe('src/ui uses the spacing tokens, never raw px', () => {
  it('has files to check', () => {
    expect(files).toContain('ui.css');
    expect(files.length).toBeGreaterThan(5);
  });

  for (const name of files) {
    it(`${name} has no raw px spacing`, () => {
      const text = stripComments(readFileSync(`${dir}/${name}`, 'utf8'));
      const found: string[] = [];
      if (name.endsWith('.css')) {
        for (const match of text.matchAll(/([a-z-]+)\s*:\s*([^;{}]+);/g)) {
          const [, property = '', value = ''] = match;
          if (/\d+(\.\d+)?px/.test(value) && !LINE.test(property)) found.push(`${property}: ${value.trim()}`);
        }
      } else {
        for (const match of text.matchAll(/\d+(\.\d+)?px/g)) found.push(match[0]);
      }
      expect(found).toEqual([]);
    });
  }

  it('the token scale in styles.css is 4, 8, 12, 16, 24, 32', () => {
    const styles = readFileSync(`${dir}/../styles.css`, 'utf8');
    const scale = [1, 2, 3, 4, 5, 6].map((n) => styles.match(new RegExp(`--space-${n}:\\s*(\\d+)px;`))?.[1]);
    expect(scale).toEqual(['4', '8', '12', '16', '24', '32']);
  });
});
