import { expect, test } from 'vitest';
import { parsePlanText } from './plan-text.js';

const plan = {
  version: 1,
  sliceKey: 'CLAIM-2',
  approach: 'One endpoint.',
  examples: [],
  tasks: [],
  flag: null,
};

test('a plan is found in bare JSON, in a fenced block, and in the middle of an agent reply', () => {
  for (const text of [
    JSON.stringify(plan),
    `Here is the plan:\n\`\`\`json\n${JSON.stringify(plan, null, 2)}\n\`\`\`\nLet me know.`,
    `Thinking {"not":"it"} and then ${JSON.stringify(plan)} done`,
  ]) {
    const read = parsePlanText(text);
    expect(read.ok && read.plan.sliceKey).toBe('CLAIM-2');
  }
});

test('fields the format does not have are dropped and named, not a reason to refuse', () => {
  const read = parsePlanText(JSON.stringify({ ...plan, confidence: 'high', tasks: [] }));
  expect(read).toMatchObject({ ok: true, ignored: ['confidence'] });
});

test('text with no plan, or a plan that is not valid, says why in one bounded line that quotes little', () => {
  expect(parsePlanText('no json here')).toEqual({
    ok: false,
    reason: 'no JSON object with "sliceKey" and "tasks" was found',
  });
  const bad = parsePlanText(JSON.stringify({ ...plan, version: 2 }));
  expect(bad.ok).toBe(false);
  expect(!bad.ok && bad.reason).toMatch(/^not valid: version/);
  expect(!bad.ok && bad.reason.length).toBeLessThan(2_000);
  expect(parsePlanText(`{"sliceKey":"X","tasks":"${'y'.repeat(100_000)}"}`).ok).toBe(false);
});
