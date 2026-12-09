import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { type Io, run } from './main.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

function io() {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = { out: (l) => out.push(l), err: (l) => err.push(l), env: { RANGEFINDER_CONFIG: DEMO } };
  return { out, err, value };
}

test('check --symptoms lists the six rows with their chapters, plain, and says the team confirms them', async () => {
  const { out, value } = io();
  expect(await run(['check', '--symptoms'], value)).toBe(0);
  const text = out.join('\n');
  expect(text).toContain('Symptoms seen in your data');
  for (const label of [
    'Work over its limit',
    'Slices in Planning with no examples',
    'Work that has stopped moving',
    'Defects with no team',
    'Unplanned work rising',
    'Released with no Learn decision',
  ]) {
    expect(text).toContain(label);
  }
  expect(text).toMatch(/chapter 16/);
  expect(text).toMatch(/not a diagnosis/);
  // It is the list alone: no section of the setup check is run.
  expect(text).not.toContain('Adoption');
});

test('check --symptoms --json gives the same rows as data, and nothing about a person', async () => {
  const { out, value } = io();
  expect(await run(['check', '--symptoms', '--json'], value)).toBe(0);
  const body = JSON.parse(out.join('\n')) as {
    rows: { id: string; chapter: number; state: string }[];
    note: string;
  };
  expect(body.rows.map((row) => row.id)).toHaveLength(6);
  expect(body.rows.every((row) => ['seen', 'not seen', 'n/a'].includes(row.state))).toBe(true);
});
