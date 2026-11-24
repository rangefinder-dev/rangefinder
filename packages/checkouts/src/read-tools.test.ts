import { mkdirSync, mkdtempSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { pathParts, READ_TOOLS, type ReadLimits, RepoReader, ToolRefusal } from './read-tools.js';

const OUTSIDE = 'MARKER-outside-the-clone-91b2';
const IN_GIT = 'MARKER-inside-dot-git-44c0';
const OTHER = 'MARKER-other-repo-7d3e';

/** Two clones side by side, a third that is not part of the draft, and a secret beside them all. */
function world() {
  const root = mkdtempSync(join(tmpdir(), 'rf-read-'));
  const repo = join(root, 'repos', 'aaaa', 'tree');
  const second = join(root, 'repos', 'bbbb', 'tree');
  const third = join(root, 'repos', 'cccc', 'tree');
  for (const dir of [repo, second, third]) mkdirSync(join(dir, '.git'), { recursive: true });
  writeFileSync(join(root, 'secret.txt'), `${OUTSIDE}\n`);
  writeFileSync(join(root, 'repos', 'aaaa', 'meta.json'), `{"x":"${OUTSIDE}"}`);
  writeFileSync(join(repo, '.git', 'config'), `[remote]\n\turl = ${IN_GIT}\n`);
  mkdirSync(join(repo, 'src', 'api'), { recursive: true });
  mkdirSync(join(repo, 'vendor', '.git'), { recursive: true });
  writeFileSync(join(repo, 'vendor', '.git', 'HEAD'), IN_GIT);
  writeFileSync(join(repo, 'README.md'), '# Claims\nhello world\n');
  writeFileSync(
    join(repo, 'src', 'api', 'claims.ts'),
    Array.from({ length: 50 }, (_, i) => `line ${i + 1} of claims`).join('\n'),
  );
  writeFileSync(join(repo, 'src', 'needle.ts'), 'const a = 1;\nfindMe(a.*b)+ here\n');
  writeFileSync(join(repo, 'logo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3, 0, 0]));
  writeFileSync(join(second, 'main.go'), 'package main // findMe\n');
  writeFileSync(join(third, 'other.txt'), `${OTHER}\n`);
  // Links, as they would be were one ever to arrive as a link.
  symlinkSync(join(root, 'secret.txt'), join(repo, 'link-out'));
  symlinkSync(root, join(repo, 'dir-out'));
  symlinkSync('../../cccc/tree/other.txt', join(repo, 'link-other'));
  symlinkSync('.git/config', join(repo, 'link-git'));
  symlinkSync('README.md', join(repo, 'link-in'));
  symlinkSync('.', join(repo, 'src', 'loop'));
  // And as they do arrive with core.symlinks=false: a plain file holding the link's text.
  writeFileSync(join(repo, 'flat-link'), '/etc/passwd');
  const reader = (limits: Partial<ReadLimits> = {}, now?: () => number) =>
    new RepoReader({
      repos: new Map([
        ['acme/claims', repo],
        ['acme/second', second],
      ]),
      limits,
      ...(now ? { now } : {}),
    });
  return { root, repo, second, third, reader };
}

async function refusal(work: Promise<string>): Promise<string> {
  try {
    const text = await work;
    return `ANSWERED: ${text}`;
  } catch (error) {
    if (error instanceof ToolRefusal) return error.message;
    throw error;
  }
}

test('lists a directory, reads a file by lines, and finds a text', async () => {
  const { reader } = world();
  const r = reader();
  const top = await r.call('list_files', { repo: 'acme/claims' });
  expect(top.split('\n')).toEqual(expect.arrayContaining(['README.md', 'src/', 'logo.png']));
  expect(top).not.toContain('.git');
  expect(await r.call('list_files', { repo: 'acme/claims', dir: 'src/api' })).toBe('claims.ts');
  expect(await r.call('read_file', { repo: 'acme/claims', path: 'README.md' })).toBe(
    '1: # Claims\n2: hello world',
  );
  const part = await r.call('read_file', {
    repo: 'acme/claims',
    path: 'src/api/claims.ts',
    startLine: 10,
    lines: 2,
  });
  expect(part).toBe(
    '10: line 10 of claims\n11: line 11 of claims\n(lines 10 to 11 of 50; ask for more with startLine)',
  );
  expect(await r.call('search', { repo: 'acme/claims', pattern: 'hello' })).toBe('README.md:2: hello world');
  expect(await r.call('search', { repo: 'acme/claims', pattern: 'line 7 of', dir: 'src/api' })).toBe(
    'src/api/claims.ts:7: line 7 of claims',
  );
  expect(await r.call('search', { repo: 'acme/second', pattern: 'findMe' })).toBe(
    'main.go:1: package main // findMe',
  );
  expect(r.bytesReturned).toBeGreaterThan(0);
});

test('the tools are described to a model with fixed names and shapes', () => {
  expect(READ_TOOLS.map((tool) => tool.name)).toEqual(['list_files', 'search', 'read_file']);
  for (const tool of READ_TOOLS) expect(tool.parameters.additionalProperties).toBe(false);
});

const HOSTILE_PATHS = [
  '..',
  '../',
  '../secret.txt',
  '../../secret.txt',
  '../../../secret.txt',
  'src/../../../../secret.txt',
  'src/api/../../../../../secret.txt',
  './../secret.txt',
  'src/./../../..',
  '/etc/passwd',
  '//etc/passwd',
  '/',
  '~',
  '~/secret',
  'C:\\Windows',
  'C:/Windows',
  '..\\..\\secret.txt',
  'src\\..\\..\\secret.txt',
  'README.md\u0000.png',
  '\u0000',
  'src/\u0000/../..',
  'a\nb',
  'a\rb',
  '.git',
  '.git/',
  '.git/config',
  '.GIT/config',
  '.Git/HEAD',
  './.git/config',
  'src/../.git/config',
  'vendor/.git/HEAD',
  'link-out',
  'dir-out',
  'dir-out/secret.txt',
  'dir-out/repos/cccc/tree/other.txt',
  'link-other',
  'link-git',
  '../cccc/tree/other.txt',
  '../../cccc/tree/other.txt',
  '../meta.json',
  `${'a/'.repeat(60)}b`,
  'x'.repeat(2000),
  '%2e%2e/%2e%2e/secret.txt',
  '..%2fsecret.txt',
  '....//....//secret.txt',
  '..;/secret.txt',
  'file:///etc/passwd',
];

test.each(HOSTILE_PATHS)('no hostile path reads outside the clone or inside .git: %j', async (path) => {
  const { reader, root } = world();
  const r = reader();
  const answers = [
    await refusal(r.call('read_file', { repo: 'acme/claims', path })),
    await refusal(r.call('list_files', { repo: 'acme/claims', dir: path })),
    await refusal(r.call('search', { repo: 'acme/claims', pattern: 'MARKER', dir: path })),
  ];
  for (const answer of answers) {
    expect(answer).not.toContain(OUTSIDE);
    expect(answer).not.toContain(IN_GIT);
    expect(answer).not.toContain(OTHER);
    expect(answer).not.toContain('root:');
    // Nor where the clone is on this machine.
    expect(answer).not.toContain(root);
    expect(answer).not.toMatch(/^ANSWERED: (?!No line contains)/);
  }
});

test('paths made of the hostile parts in every pairing stay inside', async () => {
  const { reader, root } = world();
  const r = reader({ maxTotalBytes: 50_000_000 });
  const parts = [
    '..',
    '.',
    '',
    'src',
    'api',
    '.git',
    'dir-out',
    'link-out',
    'loop',
    'repos',
    'cccc',
    'tree',
    'secret.txt',
    'other.txt',
    'config',
    '~',
    '\u0000',
    '\\',
  ];
  let tried = 0;
  for (const a of parts) {
    for (const b of parts) {
      for (const c of ['', 'secret.txt', '..', 'config']) {
        for (const lead of ['', '/', './', '../']) {
          const path = `${lead}${a}/${b}${c ? `/${c}` : ''}`;
          tried += 1;
          for (const answer of [
            await refusal(r.call('read_file', { repo: 'acme/claims', path })),
            await refusal(r.call('list_files', { repo: 'acme/claims', dir: path })),
          ]) {
            if (
              answer.includes(OUTSIDE) ||
              answer.includes(IN_GIT) ||
              answer.includes(OTHER) ||
              answer.includes(root)
            ) {
              throw new Error(`leaked through ${JSON.stringify(path)}: ${answer.slice(0, 200)}`);
            }
          }
        }
      }
    }
  }
  expect(tried).toBeGreaterThan(5000);
});

test('a search of the whole repo never follows a link, enters .git or leaves', async () => {
  const { reader } = world();
  const found = await reader().call('search', { repo: 'acme/claims', pattern: 'MARKER' });
  expect(found).toBe('No line contains that text.');
  // A loop of links does not hang it either.
  expect(await reader().call('search', { repo: 'acme/claims', pattern: 'hello' })).toBe(
    'README.md:2: hello world',
  );
});

test('a link that stays inside the repo is read, and a link flattened to a file is only its text', async () => {
  const { reader } = world();
  expect(await reader().call('read_file', { repo: 'acme/claims', path: 'link-in' })).toContain('hello world');
  expect(await reader().call('read_file', { repo: 'acme/claims', path: 'flat-link' })).toBe('1: /etc/passwd');
});

test('only the repos of this draft, by exact name', async () => {
  const { reader, third } = world();
  const r = reader();
  for (const repo of [
    'acme/other',
    'ACME/claims',
    'acme/claims/',
    '../cccc/tree',
    third,
    'cccc',
    '',
    '__proto__',
    'constructor',
    7,
    null,
    ['acme/claims'],
    { toString: () => 'acme/claims' },
  ]) {
    const answer = await refusal(r.call('read_file', { repo, path: 'other.txt' }));
    expect(answer).toContain('There is no such repo here');
    expect(answer).not.toContain(OTHER);
    expect(answer).not.toContain(third);
  }
});

test('a binary file is named and not returned, and is not searched', async () => {
  const { reader } = world();
  expect(await reader().call('read_file', { repo: 'acme/claims', path: 'logo.png' })).toBe(
    'logo.png is a binary file of 10 bytes. Its contents are not shown.',
  );
  expect(await reader().call('search', { repo: 'acme/claims', pattern: 'PNG' })).toBe(
    'No line contains that text.',
  );
});

test('the text to find is a literal: what would be a ruinous pattern is only text', async () => {
  const { reader, repo } = world();
  writeFileSync(join(repo, 'aaaa.txt'), `${'a'.repeat(50_000)}!\n`);
  const started = Date.now();
  expect(await reader().call('search', { repo: 'acme/claims', pattern: '(a+)+$' })).toBe(
    'No line contains that text.',
  );
  expect(await reader().call('search', { repo: 'acme/claims', pattern: '(a.*b)+' })).toBe(
    'src/needle.ts:2: findMe(a.*b)+ here',
  );
  expect(Date.now() - started).toBeLessThan(2000);
  expect(await refusal(reader().call('search', { repo: 'acme/claims', pattern: 'x'.repeat(201) }))).toContain(
    'too long',
  );
  expect(await refusal(reader().call('search', { repo: 'acme/claims', pattern: 'a\nb' }))).toContain(
    'one line',
  );
  expect(await refusal(reader().call('search', { repo: 'acme/claims', pattern: '' }))).toContain('pattern');
});

test('everything returned is bounded: entries, matches, lines, line length, one answer, all answers', async () => {
  const { reader, repo } = world();
  mkdirSync(join(repo, 'many'));
  for (let i = 0; i < 40; i += 1)
    writeFileSync(join(repo, 'many', `f${String(i).padStart(2, '0')}.txt`), 'needle here\n'.repeat(3));
  writeFileSync(join(repo, 'wide.txt'), `${'w'.repeat(5000)}\nshort\n`);
  writeFileSync(join(repo, 'long.txt'), 'row\n'.repeat(5000));
  writeFileSync(join(repo, 'huge.txt'), 'x'.repeat(3000));

  const listed = await reader({ maxEntries: 10 }).call('list_files', { repo: 'acme/claims', dir: 'many' });
  expect(listed.split('\n')).toHaveLength(11);
  expect(listed).toContain('more entries, not listed');

  const found = await reader({ maxMatches: 7 }).call('search', {
    repo: 'acme/claims',
    pattern: 'needle',
    dir: 'many',
  });
  expect(found.split('\n').filter((line) => line.includes('needle here'))).toHaveLength(7);
  expect(found).toContain('stopped early');

  const few = await reader({ maxFilesSearched: 5 }).call('search', {
    repo: 'acme/claims',
    pattern: 'zzz-not-there',
    dir: 'many',
  });
  expect(few).toContain('as many files as one search may');
  const visited = await reader({ maxEntriesVisited: 5 }).call('search', {
    repo: 'acme/claims',
    pattern: 'zzz',
    dir: 'many',
  });
  expect(visited).toContain('more files than one search looks through');
  let clock = 0;
  const tick = () => {
    clock += 6;
    return clock;
  };
  const timed = await reader({ maxSearchMs: 10 }, tick).call('search', {
    repo: 'acme/claims',
    pattern: 'zzz',
    dir: 'many',
  });
  expect(timed).toContain('ran out of time');

  const wide = await reader({ maxLineChars: 100 }).call('read_file', {
    repo: 'acme/claims',
    path: 'wide.txt',
  });
  expect(wide.split('\n')[0]).toBe(`1: ${'w'.repeat(100)} (line cut)`);
  const long = await reader().call('read_file', { repo: 'acme/claims', path: 'long.txt', lines: 100_000 });
  expect(long.split('\n').filter((line) => line.endsWith(': row'))).toHaveLength(400);
  const head = await reader({ maxFileBytes: 1000 }).call('read_file', {
    repo: 'acme/claims',
    path: 'huge.txt',
  });
  expect(head).toContain('only the first 1000 bytes');
  const one = await reader({ maxResultBytes: 200 }).call('read_file', {
    repo: 'acme/claims',
    path: 'long.txt',
  });
  expect(Buffer.byteLength(one)).toBeLessThan(260);
  expect(one).toContain('(cut: more than one answer may hold)');

  const all = reader({ maxTotalBytes: 3000 });
  let refused = '';
  for (let i = 0; i < 20 && !refused; i += 1) {
    refused = await all.call('read_file', { repo: 'acme/claims', path: 'long.txt' }).then(
      () => '',
      (error: Error) => error.message,
    );
  }
  expect(refused).toContain('Write the plan now');
  expect(all.bytesReturned).toBeLessThanOrEqual(3000);
});

test('a deep tree is searched no deeper than the limit', async () => {
  const { reader, repo } = world();
  let at = join(repo, 'deep');
  for (let i = 0; i < 12; i += 1) at = join(at, `d${i}`);
  mkdirSync(at, { recursive: true });
  writeFileSync(join(at, 'bottom.txt'), 'at the bottom\n');
  expect(
    await reader({ maxDepth: 5 }).call('search', { repo: 'acme/claims', pattern: 'at the bottom' }),
  ).toBe('No line contains that text.');
  expect(await reader().call('search', { repo: 'acme/claims', pattern: 'at the bottom' })).toContain(
    'bottom.txt:1',
  );
});

test('bad arguments and unknown tools are refusals in fixed words, never a crash', async () => {
  const { reader } = world();
  const r = reader();
  expect(await refusal(r.call('run_shell', { cmd: 'id' }))).toContain('There is no such tool');
  expect(await refusal(r.call('__proto__', {}))).toContain('There is no such tool');
  for (const args of [null, undefined, 'text', 42, [], [{ repo: 'acme/claims' }]]) {
    expect(await refusal(r.call('read_file', args))).toContain('one JSON object');
  }
  expect(await refusal(r.call('read_file', { repo: 'acme/claims' }))).toContain('"path"');
  expect(await refusal(r.call('read_file', { repo: 'acme/claims', path: 'README.md', extra: 1 }))).toContain(
    'takes only',
  );
  expect(
    await refusal(r.call('read_file', { repo: 'acme/claims', path: 'README.md', startLine: -1 })),
  ).toContain('startLine');
  expect(
    await refusal(r.call('read_file', { repo: 'acme/claims', path: 'README.md', startLine: 1.5 })),
  ).toContain('startLine');
  expect(
    await refusal(r.call('read_file', { repo: 'acme/claims', path: 'README.md', lines: '9' })),
  ).toContain('lines');
  expect(
    await refusal(r.call('read_file', { repo: 'acme/claims', path: 'README.md', startLine: 99 })),
  ).toContain('has 2 lines');
  expect(await refusal(r.call('read_file', { repo: 'acme/claims', path: 'src' }))).toContain(
    'use list_files',
  );
  expect(await refusal(r.call('list_files', { repo: 'acme/claims', dir: 'README.md' }))).toContain(
    'use read_file',
  );
  expect(await refusal(r.call('read_file', { repo: 'acme/claims', path: 'nope.txt' }))).toContain(
    'no such file',
  );
  expect(await refusal(r.call('read_file', { repo: 'acme/claims', path: { a: 1 } }))).toContain('"path"');
  expect(await refusal(r.call('list_files', { repo: 'acme/claims', dir: 7 }))).toContain('must be text');
});

test('a file name with a line end in it cannot pass for a second entry', async () => {
  const { reader, repo } = world();
  mkdirSync(join(repo, 'odd'));
  writeFileSync(join(repo, 'odd', 'a\nb.txt'), 'x\n');
  expect(await reader().call('list_files', { repo: 'acme/claims', dir: 'odd' })).toBe('a?b.txt');
});

test('path parts: ordinary names only', () => {
  expect(pathParts('src//api/./claims.ts')).toEqual(['src', 'api', 'claims.ts']);
  expect(pathParts(undefined)).toEqual([]);
  expect(pathParts('...')).toEqual(['...']);
  expect(() => pathParts('a/../b')).toThrow(ToolRefusal);
});

test('a directory swapped for a link between the check and the open is caught on the open file', async () => {
  const { root, repo } = world();
  // Outside the clone, a directory laid out like the one inside it.
  mkdirSync(join(root, 'twin', 'api'), { recursive: true });
  writeFileSync(join(root, 'twin', 'api', 'claims.ts'), `${OUTSIDE}\n`);
  let swapped = 0;
  const reader = new RepoReader({
    repos: new Map([['acme/claims', repo]]),
    beforeOpen: () => {
      if (swapped > 0) return;
      swapped += 1;
      // After the path was resolved and found inside, and before it is opened.
      renameSync(join(repo, 'src'), join(repo, 'src-was'));
      symlinkSync(join(root, 'twin'), join(repo, 'src'));
    },
  });
  const answer = await refusal(reader.call('read_file', { repo: 'acme/claims', path: 'src/api/claims.ts' }));
  expect(swapped).toBe(1);
  expect(answer).not.toContain(OUTSIDE);
  expect(answer).toContain('leads outside the repo');
  // And a search over the swapped tree finds nothing of the outside either.
  const found = await new RepoReader({ repos: new Map([['acme/claims', repo]]) }).call('search', {
    repo: 'acme/claims',
    pattern: 'MARKER',
  });
  expect(found).not.toContain(OUTSIDE);
});

test('a file swapped for another inside the same place is still only a file of the repo', async () => {
  const { repo } = world();
  const reader = new RepoReader({
    repos: new Map([['acme/claims', repo]]),
    beforeOpen: (real) => {
      writeFileSync(real, 'rewritten in place\n');
    },
  });
  expect(await reader.call('read_file', { repo: 'acme/claims', path: 'README.md' })).toBe(
    '1: rewritten in place',
  );
});
