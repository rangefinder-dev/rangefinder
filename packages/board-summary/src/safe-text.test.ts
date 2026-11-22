import { expect, test } from 'vitest';
import { safeText } from './safe-text.js';

test('one pass is enough: nothing removed later can put a link back together', () => {
  for (const hostile of [
    'see https:|/evil.example/login',
    'ww*w.evil.example',
    'http:~//evil.example',
    'w`ww.evil.example',
    'https:*/*/evil.example',
  ]) {
    const once = safeText(hostile, 80);
    expect(once).not.toMatch(/:\/\//);
    expect(once).not.toMatch(/www\./i);
    expect(safeText(once, 80)).toBe(once);
  }
});
