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
