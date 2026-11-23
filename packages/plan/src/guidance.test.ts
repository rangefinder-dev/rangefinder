import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { readGuidance } from './guidance.js';

function repo(name: string, files: Record<string, string> = {}): string {
  const dir = join(mkdtempSync(join(tmpdir(), 'rf-guidance-')), name);
  mkdirSync(join(dir, '.rangefinder'), { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, '.rangefinder', file), text);
  return dir;
}

test('reads the markdown files under .rangefinder, in name order, labelled by repo', async () => {
  const dir = repo('claims-service', {
    'b-testing.md': 'Test first.',
    'a-architecture.md': 'Reuse the photo picker.',
    'notes.txt': 'ignored',
  });
  const { files, problems } = await readGuidance([dir]);
  expect(files).toEqual([
    { repo: 'claims-service', name: 'a-architecture.md', text: 'Reuse the photo picker.' },
    { repo: 'claims-service', name: 'b-testing.md', text: 'Test first.' },
  ]);
  expect(problems).toEqual([]);
});

test('a repo with no guidance, or a path that is not there, is reported and does not stop the others', async () => {
  const good = repo('ios-app', { 'guide.md': 'Simplest approach first.' });
  const bare = join(mkdtempSync(join(tmpdir(), 'rf-guidance-')), 'android-app');
  mkdirSync(bare);
  const { files, problems } = await readGuidance([bare, '/tmp/rangefinder-no-such-repo', good]);
  expect(files.map((f) => f.repo)).toEqual(['ios-app']);
  expect(problems).toEqual([
    'android-app has no .rangefinder guidance.',
    'rangefinder-no-such-repo has no .rangefinder guidance.',
  ]);
});

test('an oversized file is cut and says so; too many files are capped', async () => {
  const many: Record<string, string> = { 'big.md': 'x'.repeat(70_000) };
  for (let i = 0; i < 30; i += 1) many[`n${String(i).padStart(2, '0')}.md`] = 'small';
  const { files, problems } = await readGuidance([repo('svc', many)]);
  expect(files).toHaveLength(20);
  expect(files[0]?.text.length).toBe(64_000);
  expect(problems).toContain('svc: big.md is longer than 64000 characters and was cut.');
  expect(problems).toContain('svc has more than 20 guidance files; only the first 20 are used.');
});

test('a link out of the repo is not followed', async () => {
  const dir = repo('svc', { 'real.md': 'ok' });
  writeFileSync(join(dir, 'outside-secret.md'), 'top secret');
  symlinkSync(join(dir, 'outside-secret.md'), join(dir, '.rangefinder', 'link.md'));
  const { files } = await readGuidance([dir]);
  expect(files.map((f) => f.name)).toEqual(['real.md']);
});

test('a .rangefinder that is itself a link is not followed', async () => {
  const outside = join(mkdtempSync(join(tmpdir(), 'rf-guidance-')), 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'secret.md'), 'top secret');
  const dir = join(mkdtempSync(join(tmpdir(), 'rf-guidance-')), 'repo');
  mkdirSync(dir);
  symlinkSync(outside, join(dir, '.rangefinder'));
  const { files, problems } = await readGuidance([dir]);
  expect(files).toEqual([]);
  expect(problems).toEqual(['repo has no .rangefinder guidance.']);
});

test('a huge file is read only as far as the limit, and the total across repos is capped', async () => {
  const big = repo('big', { 'huge.md': 'y'.repeat(30_000_000) });
  const before = process.memoryUsage().heapUsed;
  const { files } = await readGuidance([big]);
  expect(files[0]?.text.length).toBe(64_000);
  expect(process.memoryUsage().heapUsed - before).toBeLessThan(20_000_000);

  const many = Array.from({ length: 30 }, (_, i) => repo(`r${i}`, { 'a.md': 'z'.repeat(60_000) }));
  const all = await readGuidance(many);
  expect(all.files.reduce((n, f) => n + f.text.length, 0)).toBeLessThanOrEqual(1_000_000);
  expect(all.problems.some((p) => p.includes('guidance limit'))).toBe(true);
});

test('odd characters in a folder name do not reach messages or labels raw', async () => {
  const odd = join(mkdtempSync(join(tmpdir(), 'rf-guidance-')), 'bad\nname\u001b[2K');
  mkdirSync(odd);
  const { problems } = await readGuidance([odd]);
  expect(problems[0]).not.toMatch(/[\n\u001b]/);
});

test('a repo given with its name is labelled by that name, whatever its folder is called', async () => {
  const dir = repo('some-folder', { 'a.md': 'Keep it simple.' });
  const { files, problems } = await readGuidance([
    { name: 'insurer/claims-service', dir },
    { name: 'insurer/none', dir: '/tmp/rangefinder-no-such-repo' },
  ]);
  expect(files).toEqual([{ repo: 'insurer/claims-service', name: 'a.md', text: 'Keep it simple.' }]);
  expect(problems).toEqual(['insurer/none has no .rangefinder guidance.']);
});
