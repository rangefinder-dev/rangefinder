import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { dueLines } from './learn-command.js';
import { type Io, run } from './main.js';

const RELEASE = fileURLToPath(new URL('../../../config/demo.release.yaml', import.meta.url));
const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

function io(config: string) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = { out: (l) => out.push(l), err: (l) => err.push(l), env: { RANGEFINDER_CONFIG: config } };
  return { out, err, value };
}

test('learn due lists the slice whose review date has passed, and says nothing is sent', async () => {
  const { out, value } = io(RELEASE);
  expect(await run(['learn', 'due', '--team', '*'], value)).toBe(0);
  const text = out.join('\n');
  expect(text).toContain('Due for a Learn review');
  expect(text).toContain('QUOTE-1');
  expect(text).toContain('Expected:');
  expect(text).not.toContain('QUOTE-6');
  expect(text).toMatch(/sends nothing by itself/);
});

test('learn due --json is the diary as data, with no person in it', async () => {
  const { out, value } = io(RELEASE);
  expect(await run(['learn', 'due', '--team', '*', '--json'], value)).toBe(0);
  const body = JSON.parse(out.join('\n')) as { due: { key: string }[] };
  expect(body.due.map((one) => one.key)).toContain('QUOTE-1');
  expect(JSON.stringify(body)).not.toMatch(/writtenBy|Ana/);
});

test('learn needs the release module and a known sub-command', async () => {
  const off = io(DEMO);
  expect(await run(['learn', 'due'], off.value)).not.toBe(0);
  expect(off.err.join('\n')).toMatch(/modules\.release/);
  const bad = io(RELEASE);
  expect(await run(['learn', 'nothing'], bad.value)).not.toBe(0);
  expect(await run(['learn'], io(RELEASE).value)).not.toBe(0);
});

test('the lines say nothing is due, and say what could not be read, as the page does', () => {
  const none = dueLines({
    team: null,
    generatedAt: '2026-11-28T09:00:00.000Z',
    due: [],
    more: 0,
    notRead: 2,
    unreadable: 1,
  });
  expect(none.join('\n')).toContain('Nothing that could be read is due for review.');
  expect(none.join('\n')).toContain('could not be read');
  expect(none.join('\n')).toContain('2 slices released were not looked at.');
});
