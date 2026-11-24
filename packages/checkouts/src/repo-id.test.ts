import { expect, test } from 'vitest';
import {
  cloneKey,
  cloneUrl,
  isHostName,
  isRepoRef,
  parseOwnerRepo,
  parseRepoPattern,
  parseRepoUrl,
  repoAllowed,
  resolveOwnerRepo,
} from './repo-id.js';

const ONE = ['git.example.com'];
const TWO = ['git.example.com', 'code.example.org'];
const pattern = (text: string, hosts = ONE) => {
  const read = parseRepoPattern(text, hosts);
  if (!read.ok) throw new Error(read.problem);
  return read.pattern;
};

test('a pattern is owner/repo or owner/*, with the one allowed host meant when none is given', () => {
  expect(pattern('Acme/Claims')).toEqual({ host: 'git.example.com', owner: 'acme', repo: 'claims' });
  expect(pattern('acme/*')).toEqual({ host: 'git.example.com', owner: 'acme', repo: null });
  expect(pattern('code.example.org/acme/*', TWO)).toEqual({
    host: 'code.example.org',
    owner: 'acme',
    repo: null,
  });
  expect(pattern('GIT.example.com/acme/x')).toEqual({ host: 'git.example.com', owner: 'acme', repo: 'x' });
});

test.each([
  ['a partial wildcard', 'acme/app-*'],
  ['a wildcard owner', '*/claims'],
  ['both wild', '*/*'],
  ['a double star', 'acme/**'],
  ['a star in the middle', 'acme/*/x'],
  ['dot dot as repo', 'acme/..'],
  ['dot dot as owner', '../claims'],
  ['a single dot', 'acme/.'],
  ['an encoded slash', 'acme%2fother/claims'],
  ['an encoded slash in the repo', 'acme/claims%2F..'],
  ['extra segments', 'git.example.com/acme/team/claims'],
  ['one segment', 'acme'],
  ['an empty segment', 'acme//claims'],
  ['a leading dash on the repo', 'acme/-claims'],
  ['a leading dash on the owner', '-acme/claims'],
  ['a trailing .git', 'acme/claims.git'],
  ['a trailing .GIT', 'acme/claims.GIT'],
  ['a space', 'acme/cla ims'],
  ['a backslash', 'acme\\claims'],
  ['an at sign', 'user@acme/claims'],
  ['a look-alike owner', 'аcme/claims'], // the first letter is Cyrillic
  ['a host that is not allowed', 'git.example.com.evil.example/acme/claims'],
  ['a look-alike host', 'git.examp1e.com/acme/claims'],
  ['a host with a port', 'git.example.com:8443/acme/claims'],
  ['a url', 'https://git.example.com/acme/claims'],
  ['nothing', ''],
])('a pattern with %s is refused, without repeating it', (_what, text) => {
  const read = parseRepoPattern(text, ONE);
  expect(read.ok).toBe(false);
  if (!read.ok && text.length > 3) expect(read.problem).not.toContain(text);
});

test('a pattern with no host is refused when there is more than one git host, or none', () => {
  expect(parseRepoPattern('acme/*', TWO).ok).toBe(false);
  expect(parseRepoPattern('acme/*', []).ok).toBe(false);
  expect(parseRepoPattern(42, ONE).ok).toBe(false);
});

test('matching ignores ASCII letter case and nothing else', () => {
  const patterns = [pattern('acme/*'), pattern('Other/One')];
  const host = 'git.example.com';
  expect(repoAllowed({ host, owner: 'ACME', repo: 'Claims' }, patterns)).toBe(true);
  expect(repoAllowed({ host, owner: 'other', repo: 'ONE' }, patterns)).toBe(true);
  expect(repoAllowed({ host, owner: 'other', repo: 'two' }, patterns)).toBe(false);
  expect(repoAllowed({ host, owner: 'acme-evil', repo: 'x' }, patterns)).toBe(false);
  expect(repoAllowed({ host, owner: 'acm', repo: 'x' }, patterns)).toBe(false);
  expect(repoAllowed({ host: 'code.example.org', owner: 'acme', repo: 'x' }, patterns)).toBe(false);
  expect(repoAllowed({ host, owner: 'acme', repo: '..' }, patterns)).toBe(false);
  expect(repoAllowed({ host, owner: 'acme', repo: 'x.git' }, patterns)).toBe(false);
  // U+212A, the Kelvin sign, lower-cases to "k" in Unicode: not here.
  expect(repoAllowed({ host, owner: 'acme', repo: 'K' }, [pattern('acme/k')])).toBe(false);
  expect(repoAllowed({ host, owner: 'acme', repo: 'x' }, [])).toBe(false);
});

test('a task name resolves only when it is owner/repo and exactly one host allows it', () => {
  const one = [pattern('acme/*')];
  expect(resolveOwnerRepo('Acme/Claims', one)).toEqual({
    host: 'git.example.com',
    owner: 'Acme',
    repo: 'Claims',
  });
  expect(resolveOwnerRepo('other/claims', one)).toBeNull();
  for (const name of [
    'acme',
    'acme/a/b',
    'acme/..',
    '/acme/x',
    'acme/x.git',
    'acme/-x',
    'acme/x y',
    'acme%2fx/y',
    7,
  ]) {
    expect(resolveOwnerRepo(name, one)).toBeNull();
  }
  const both = [pattern('git.example.com/acme/*', TWO), pattern('code.example.org/acme/x', TWO)];
  expect(resolveOwnerRepo('acme/x', both)).toBeNull();
  expect(resolveOwnerRepo('acme/y', both)?.host).toBe('git.example.com');
  expect(parseOwnerRepo('a/b')).toEqual({ owner: 'a', repo: 'b' });
});

test('a repo address is https, host, owner, repo and nothing more', () => {
  const id = { host: 'git.example.com', owner: 'Acme', repo: 'claims' };
  expect(parseRepoUrl('https://git.example.com/Acme/claims')).toEqual(id);
  expect(parseRepoUrl('https://git.example.com/Acme/claims.git')).toEqual(id);
  for (const url of [
    'http://git.example.com/acme/claims',
    'https://user@git.example.com/acme/claims',
    'https://user:pass@git.example.com/acme/claims',
    'https://git.example.com:8443/acme/claims',
    'https://git.example.com/acme/claims?x=1',
    'https://git.example.com/acme/claims#x',
    'https://git.example.com/acme/claims/',
    'https://git.example.com/acme/team/claims',
    'https://git.example.com/acme/..',
    'https://git.example.com/acme/%2e%2e',
    'https://git.example.com/acme/claims.git.git',
    'https://git.example.com/-acme/claims',
    'https://GIT.example.com/acme/claims',
    'https://10.0.0.1/acme/claims',
    'https://localhost/acme/claims',
    'file:///srv/git/claims',
    'ssh://git@git.example.com/acme/claims',
    'git@git.example.com:acme/claims',
    ' https://git.example.com/acme/claims',
    'https://git.example.com/acme/claims\n',
    '--upload-pack=touch /tmp/x',
    42,
  ]) {
    expect(parseRepoUrl(url), String(url)).toBeNull();
  }
  expect(cloneUrl(id)).toBe('https://git.example.com/Acme/claims.git');
  expect(() => cloneUrl({ host: 'git.example.com', owner: '..', repo: 'x' })).toThrow();
  expect(() => cloneUrl({ host: 'evil host', owner: 'a', repo: 'x' })).toThrow();
});

test('host names are dotted, lower case, and never a number address', () => {
  expect(isHostName('api.example.com')).toBe(true);
  for (const host of [
    'localhost',
    '127.0.0.1',
    '10.1.2.3',
    'Example.com',
    'a.example.com:443',
    'a..b',
    '-a.example',
    '[::1]',
    'a.example/x',
    '',
  ]) {
    expect(isHostName(host), host).toBe(false);
  }
});

test('a ref is a plain branch or tag name', () => {
  for (const ref of ['main', 'release/1.2', 'v1.0.0', 'feature_x-1']) expect(isRepoRef(ref)).toBe(true);
  for (const ref of [
    '-main',
    '--upload-pack=x',
    'a..b',
    'a b',
    'a:b',
    'a@{1}',
    'a~1',
    'a^',
    'a/',
    'a//b',
    'a.lock',
    '',
    'a\nb',
    '.hidden',
    'a.',
    'x'.repeat(201),
    3,
  ]) {
    expect(isRepoRef(ref), String(ref)).toBe(false);
  }
});

test('one clone per repo whatever the letter case, and one more per ref', () => {
  const a = cloneKey({ host: 'git.example.com', owner: 'Org', repo: 'Repo' });
  expect(a).toBe(cloneKey({ host: 'git.example.com', owner: 'org', repo: 'repo' }));
  expect(cloneKey({ host: 'git.example.com', owner: 'org', repo: 'repo' }, 'main')).not.toBe(a);
});
