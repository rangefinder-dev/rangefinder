import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { parse } from 'yaml';

// What the repository's own files promise about its supply chain and its image (docs/security-adapters.md).

const repoFile = (name: string): string => readFileSync(new URL(`../../../${name}`, import.meta.url), 'utf8');
const lines = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));

const workflows = ['.github/workflows/ci.yml', '.github/workflows/release.yml'];

// Actions that could not be pinned by SHA where they were added (no network): listed in a file, and
// nowhere else. scripts/pin-actions pins them and empties the list (docs/supply-chain.md).
const pendingPins = lines(repoFile('.github/action-pins-pending.txt'));

test.each(workflows)(
  '%s: every action is pinned to a full commit (or is on the pending list), and the workflow grants no write by default',
  (file) => {
    const text = repoFile(file);
    for (const line of text.split('\n')) {
      const used = /^\s*-?\s*uses:\s*(\S+)/.exec(line)?.[1];
      if (used === undefined) continue;
      if (pendingPins.includes(used)) {
        expect(line, `${file}: a pending action says so`).toContain('pending SHA pin');
      } else {
        expect(used, `${file}: ${line.trim()}`).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/);
      }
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

type Job = {
  if?: string;
  permissions?: Record<string, string>;
  steps?: { uses?: string; run?: string; if?: string }[];
};
const jobsOf = (file: string): Record<string, Job> =>
  (parse(repoFile(file)) as { jobs: Record<string, Job> }).jobs;

test('the workflows parse, and every pending action is really used', () => {
  for (const file of workflows) expect(Object.keys(jobsOf(file)).length, file).toBeGreaterThan(0);
  const all = workflows.map(repoFile).join('\n');
  for (const spec of pendingPins) expect(all, spec).toContain(`uses: ${spec}`);
});

test('signing, attestation and the identity token exist only in a job that runs for version tags', () => {
  const release = parse(repoFile('.github/workflows/release.yml')) as { on: Record<string, unknown> };
  // Never started by a pull request.
  expect(Object.keys(release.on)).not.toContain('pull_request');
  expect(Object.keys(release.on)).not.toContain('pull_request_target');

  const signing = /cosign sign|attest-build-provenance|attest-sbom|cosign attest/;
  for (const file of workflows) {
    for (const [name, job] of Object.entries(jobsOf(file))) {
      const uses = (job.steps ?? []).map((step) => `${step.uses ?? ''} ${step.run ?? ''}`).join('\n');
      const grants = job.permissions ?? {};
      const privileged = signing.test(uses) || 'id-token' in grants || 'attestations' in grants;
      if (!privileged) continue;
      expect(file, `${name} signs or attests`).toBe('.github/workflows/release.yml');
      expect(job.if, `${name} must be guarded to tags`).toMatch(/startsWith\(github\.ref, 'refs\/tags\/v'\)/);
      expect(grants['id-token']).toBe('write');
    }
  }
  // id-token is asked for by the signing job alone, and by no step of any other job.
  const holders = workflows.flatMap((file) =>
    Object.entries(jobsOf(file)).flatMap(([name, job]) =>
      'id-token' in (job.permissions ?? {}) ? [`${file}:${name}`] : [],
    ),
  );
  expect(holders).toEqual(['.github/workflows/release.yml:sign']);
  // Nothing at the top of a workflow grants it.
  for (const file of workflows)
    expect(repoFile(file).split(/^jobs:/m)[0]).not.toMatch(/id-token|attestations/);
});

test('the ci workflow runs the pull-request-safe supply-chain jobs, with the names a branch rule can require', () => {
  const jobs = jobsOf('.github/workflows/ci.yml');
  expect(Object.keys(jobs)).toEqual(expect.arrayContaining(['audit', 'image-evidence']));
  const text = repoFile('.github/workflows/ci.yml');
  expect(text).not.toContain('secrets.');
  expect(text).toContain('sbom-image.cdx.json');
  expect(text).toContain('sbom-lockfile.cdx.json');
  expect(text).toMatch(/severity: HIGH,CRITICAL/);
  expect(text).toMatch(/ignore-unfixed: true/);
  expect(text).toMatch(/pnpm audit --prod/);
});

test('every FROM line in the Dockerfile has a digest, or the file says the pin is still pending', () => {
  const out = spawnSync('scripts/pin-base-images', ['--check', 'Dockerfile'], {
    cwd: new URL('../../../', import.meta.url),
    encoding: 'utf8',
  });
  expect(out.status, out.stderr).toBe(0);
});

const pinScript = (args: string[], env: Record<string, string> = {}) =>
  spawnSync(join(new URL('../../../scripts/pin-base-images', import.meta.url).pathname), args, {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });

test('pin-base-images: fails for a FROM line without a digest, ignores stages and scratch, and pins with a resolver', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pin-'));
  const file = join(dir, 'Dockerfile');
  const resolver = join(dir, 'resolve');
  writeFileSync(resolver, "#!/bin/sh\nprintf 'sha256:%064d\\n' 7\n", { mode: 0o755 });
  const digest = `sha256:${'0'.repeat(63)}7`;
  writeFileSync(
    file,
    'FROM node:26-slim AS build\nRUN true\nFROM scratch AS empty\nFROM build AS again\nFROM --platform=linux/amd64 node:26-slim\n',
  );
  const check = pinScript(['--check', file]);
  expect(check.status).toBe(1);
  expect(check.stderr).toContain(':1: FROM node:26-slim has no @sha256');
  expect(check.stderr).toContain(':5: FROM node:26-slim has no @sha256');
  expect(check.stderr).not.toContain('scratch');
  expect(check.stderr).not.toContain('FROM build');

  const pinned = pinScript([file], { PIN_RESOLVER: resolver });
  expect(pinned.status, pinned.stderr).toBe(0);
  const text = readFileSync(file, 'utf8');
  expect(text).toContain(`FROM node:26-slim@${digest} AS build`);
  expect(text).toContain(`FROM --platform=linux/amd64 node:26-slim@${digest}\n`);
  expect(pinScript(['--check', file]).status).toBe(0);
});

test('pin-base-images: pending marker passes with a notice and is removed by pinning; a stale marker fails', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pin-'));
  const file = join(dir, 'Dockerfile');
  const resolver = join(dir, 'resolve');
  writeFileSync(resolver, "#!/bin/sh\nprintf 'sha256:%064d\\n' 1\n", { mode: 0o755 });
  writeFileSync(file, '# base-image-pins: pending\nFROM node:26-slim\n');
  const pending = pinScript(['--check', file]);
  expect(pending.status).toBe(0);
  expect(pending.stdout).toContain('NOTICE');
  pinScript([file], { PIN_RESOLVER: resolver });
  expect(readFileSync(file, 'utf8')).not.toContain('pending');
  writeFileSync(file, `# base-image-pins: pending\nFROM node:26-slim@sha256:${'1'.repeat(64)}\n`);
  expect(pinScript(['--check', file]).status).toBe(1);
  // A resolver that gives nonsense changes nothing.
  writeFileSync(file, 'FROM node:26-slim\n');
  writeFileSync(resolver, '#!/bin/sh\necho nonsense\n', { mode: 0o755 });
  expect(pinScript([file], { PIN_RESOLVER: resolver }).status).toBe(1);
  expect(readFileSync(file, 'utf8')).toBe('FROM node:26-slim\n');
});

const gate = (args: string[]) =>
  spawnSync('node', ['scripts/audit-gate.mjs', ...args], {
    cwd: new URL('../../../', import.meta.url),
    encoding: 'utf8',
  });

test('audit-gate: fails on high or critical, passes on moderate, honours a dated allowlist, and fails closed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'audit-'));
  const advisory = (id: string, severity: string) => ({
    id: 1,
    github_advisory_id: id,
    severity,
    module_name: 'left-pad',
    title: 't',
    vulnerable_versions: '<2',
    patched_versions: '>=2',
    cves: [],
  });
  const write = (name: string, body: unknown) => {
    const path = join(dir, name);
    writeFileSync(path, typeof body === 'string' ? body : JSON.stringify(body));
    return path;
  };
  const high = write('high.json', {
    advisories: { 1: advisory('GHSA-aaaa-bbbb-cccc', 'high') },
    metadata: {},
  });
  const moderate = write('mod.json', {
    advisories: { 1: advisory('GHSA-aaaa-bbbb-cccc', 'moderate') },
    metadata: {},
  });
  const none = write('none.json', { advisories: {}, metadata: {} });
  const list = (entries: unknown[]) => write('allow.json', { entries });
  const entry = {
    id: 'GHSA-aaaa-bbbb-cccc',
    reason: 'Only used in a dev tool, not reachable',
    expires: '2099-01-01',
  };

  expect(gate(['--audit', high, '--allowlist', list([])]).status).toBe(1);
  expect(gate(['--audit', moderate, '--allowlist', list([])]).status).toBe(0);
  expect(gate(['--audit', none, '--allowlist', list([])]).status).toBe(0);
  expect(gate(['--audit', high, '--allowlist', list([entry])]).status).toBe(0);
  // Expired, undated or without a reason: the allowlist itself fails.
  expect(gate(['--audit', high, '--allowlist', list([{ ...entry, expires: '2000-01-01' }])]).status).toBe(1);
  expect(gate(['--audit', high, '--allowlist', list([{ ...entry, expires: undefined }])]).status).toBe(1);
  expect(gate(['--audit', high, '--allowlist', list([{ ...entry, reason: '' }])]).status).toBe(1);
  // Unreadable or unknown output is not a pass.
  expect(gate(['--audit', write('empty.json', ''), '--allowlist', list([])]).status).toBe(1);
  expect(gate(['--audit', write('odd.json', { hello: 1 }), '--allowlist', list([])]).status).toBe(1);
});

test('the committed allowlists are well formed and none has expired', () => {
  const out = gate(['--check-allowlists']);
  expect(out.status, out.stderr).toBe(0);
  const bad = join(mkdtempSync(join(tmpdir(), 'ignore-')), 'ignore.yaml');
  writeFileSync(bad, 'vulnerabilities:\n  - id: CVE-2000-0001\n    statement: short\n');
  const refused = gate(['--check-allowlists', '--trivyignore', bad]);
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain('statement');
  expect(refused.stderr).toContain('expiry');
  const good = join(mkdtempSync(join(tmpdir(), 'ignore-')), 'ignore.yaml');
  writeFileSync(
    good,
    'vulnerabilities:\n  - id: CVE-2000-0001\n    statement: Not reachable, the binary is never run\n    expired_at: 2099-01-01\n',
  );
  expect(gate(['--check-allowlists', '--trivyignore', good]).status).toBe(0);
});

test('the scripts are executable', () => {
  for (const name of ['pin-base-images', 'pin-actions']) {
    expect(() =>
      execFileSync('test', ['-x', new URL(`../../../scripts/${name}`, import.meta.url).pathname]),
    ).not.toThrow();
  }
});
