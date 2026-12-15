// @vitest-environment node
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Style sheets are not applied in a test, so the rules that keep a board tidy are read as text.
const css = readFileSync(`${fileURLToPath(new URL('.', import.meta.url))}/ui.css`, 'utf8');

/** The declarations of the first rule whose selector list contains `selector` exactly. */
function rule(selector: string): string {
  for (const match of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectors = (match[1] ?? '').split(',').map((one) => one.trim());
    if (selectors.includes(selector)) return match[2] ?? '';
  }
  throw new Error(`no rule for ${selector}`);
}

describe('the board style rules', () => {
  it('puts a visible divider before every column but the first', () => {
    expect(rule('.board-column + .board-column')).toMatch(/border-inline-start:\s*1px solid var\(--border\)/);
    expect(rule('.board-column')).not.toMatch(/border-inline-start/);
  });

  it('lets a column and its cards shrink and wrap, so nothing overlaps', () => {
    for (const selector of ['.board-column', '.board-column-body', '.board-cards', '.board-cards > li']) {
      expect(rule(selector)).toMatch(/min-width:\s*0/);
    }
    expect(rule('.board-column')).toMatch(/overflow-wrap:\s*anywhere/);
  });

  it('keeps the column headings in view and gives the board fixed gutters from the scale', () => {
    expect(rule('.board-column > .board-column-head')).toMatch(/position:\s*sticky/);
    expect(rule('.board-column')).toMatch(/padding-inline:\s*var\(--space-3\)/);
  });
});
