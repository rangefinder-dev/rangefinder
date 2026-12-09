import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

const doc = readFileSync(fileURLToPath(new URL('../../../docs/pulse-survey.md', import.meta.url)), 'utf8');

test('the pulse survey asks whether tickets are clear enough to start and whether assembling a deployment is quick', () => {
  expect(doc).toMatch(/Tickets are clear enough to start\./);
  expect(doc).toMatch(/Assembling a deployment is quick\./);
});

test('the pulse survey has a free line for anything worse, and still keeps answers to the team and never to a person', () => {
  expect(doc).toMatch(/Is anything worse than before\?/);
  expect(doc).toMatch(/never an individual's answers/);
  expect(doc).toMatch(/Rangefinder does not collect or store answers/);
});

test('the statements are numbered in order, with no number missing', () => {
  const numbers = [...doc.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
  expect(numbers).toEqual(numbers.map((_, i) => i + 1));
});
