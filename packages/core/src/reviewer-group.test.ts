import { describe, expect, it } from 'vitest';
import { looksLikeGroup } from './reviewer-group.js';

describe('looksLikeGroup', () => {
  it.each([
    'the payments team',
    'Backend Team',
    '@acme/payments',
    'Sam Reyes, Ana Silva',
    'Sam and Ana',
    'Sam & Ana',
    'Sam / Ana',
    'Sam; Ana',
    'anyone',
    'Everyone on the squad',
    'whoever is free',
    'the platform group',
    'Sam + Ana',
    'the reviewers',
  ])('says %j is a group', (name) => {
    expect(looksLikeGroup(name)).toBe(true);
  });

  it.each([
    'Sam Reyes',
    'Sam Reyes (sreyes)',
    '@sreyes',
    'Ana Maria Silva-Jones',
    "Siobhan O'Neil",
    'Andrea',
    'Sam Reyes [sreyes]',
  ])('does not say %j is a group', (name) => {
    expect(looksLikeGroup(name)).toBe(false);
  });

  it('reads a long hostile name in linear time', () => {
    const started = Date.now();
    looksLikeGroup(`${'a '.repeat(50_000)}team`);
    expect(Date.now() - started).toBeLessThan(500);
  });
});
