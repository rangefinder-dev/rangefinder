import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

// What the repository's own files promise about its supply chain and its image (docs/security-adapters.md).

const repoFile = (name: string): string => readFileSync(new URL(`../../../${name}`, import.meta.url), 'utf8');
const lines = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));

const workflows = ['.github/workflows/ci.yml', '.github/workflows/release.yml'];

test.each(workflows)(
  '%s: every action is pinned to a full commit, and the workflow grants no write by default',
  (file) => {
    const text = repoFile(file);
    for (const line of text.split('\n')) {
      const used = /^\s*-?\s*uses:\s*(\S+)/.exec(line)?.[1];
      if (used !== undefined)
        expect(used, `${file}: ${line.trim()}`).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
    }
    // Not pull_request_target (which gives a fork's code the repository's secrets).
    expect(text).not.toMatch(/pull_request_target/);
    // The top-level grant, if any, never writes.
    const top = text.split(/^jobs:/m)[0] ?? '';
    expect(top).not.toMatch(/:\s*write/);
  },
);

test('the release workflow puts no workflow expression in a script: values reach commands through env, and a tag must be a plain version', () => {
  const text = repoFile('.github/workflows/release.yml');
  // Inside a run block, `${{` is text pasted into a shell script, so a tag name could become code.
  const runs = text.split(/^\s*run:\s*\|?\s*$/m).slice(1);
  for (const block of runs) {
    const body = block.split(/^\s{0,6}-\s|^\s{0,6}[a-z-]+:\s/m)[0] ?? '';
    expect(body, 'a run block holds a workflow expression').not.toContain('${{');
  }
  expect(text).toMatch(/\[\[ ! "\$version" =~ \^\[0-9\]\+/);
  // Only the job that pushes can write packages.
  expect(text.split(/^jobs:/m)[0]).not.toMatch(/packages:\s*write/);
});

test('the image: a user that is not root, a health check, and a context that leaves out keys, tokens and databases', () => {
  const docker = repoFile('Dockerfile');
  expect(docker).toMatch(/^USER node$/m);
  expect(docker).toMatch(/^HEALTHCHECK /m);
  const ignored = lines(repoFile('.dockerignore'));
  for (const pattern of [
    'config/local',
    '**/.env*',
    '**/*.pem',
    '**/*.key',
    '**/.npmrc',
    '**/*.db',
    '**/*.sqlite*',
  ]) {
    expect(ignored).toContain(pattern);
  }
});

test('the compose files run the app read-only, with no capability and no new privilege', () => {
  for (const file of ['compose.yaml', 'compose.coolify.yaml']) {
    const text = repoFile(file);
    expect(text, file).toMatch(/^\s+read_only: true$/m);
    expect(text, file).toMatch(/^\s+- ALL$/m);
    expect(text, file).toContain('no-new-privileges:true');
  }
});

test('no dependency may run an install script unreviewed', () => {
  const workspace = repoFile('pnpm-workspace.yaml');
  expect(workspace).toMatch(/^strictDepBuilds: true$/m);
  expect(workspace).toMatch(/^onlyBuiltDependencies: \[\]$/m);
  expect(repoFile('pnpm-lock.yaml')).not.toMatch(/requiresBuild: true/);
});
