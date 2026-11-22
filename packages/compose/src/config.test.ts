import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

function tmpConfig(value: unknown): string {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-')), 'config.json');
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  return path;
}
const valid = () => ({
  modules: { plan: false, review: false, boardSummary: false },
  tracker: { kind: 'memory' },
  identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
  defaultTeam: null,
});

test('demo.yaml loads', () => {
  const c = loadConfig(DEMO);
  expect(c.tracker.kind).toBe('memory');
  expect(c.server.port).toBe(4400);
  expect(c.demo).toBe(true);
});
test('server and demo take their defaults when omitted', () => {
  const c = loadConfig(tmpConfig(valid()));
  expect(c.server).toEqual({ host: '127.0.0.1', port: 4400 });
  expect(c.demo).toBe(false);
});
test('a missing file fails naming the path', () => {
  expect(() => loadConfig('nope.json')).toThrow(ConfigError);
  expect(() => loadConfig('nope.json')).toThrow(/nope\.json/);
});
test('a file that is not JSON fails naming the path', () => {
  const path = tmpConfig('{ not json');
  expect(() => loadConfig(path)).toThrow(ConfigError);
  expect(() => loadConfig(path)).toThrow(/not valid JSON/);
});
test('a wrong value fails naming the field', () => {
  expect(() => loadConfig(tmpConfig({ ...valid(), tracker: { kind: 'trello' } }))).toThrow(/tracker\.kind/);
});
test('a missing field fails naming the field', () => {
  const { modules: _omitted, ...rest } = valid();
  expect(() => loadConfig(tmpConfig(rest))).toThrow(/modules/);
});
test('an unknown key is rejected, so a typo is never silently ignored', () => {
  expect(() => loadConfig(tmpConfig({ ...valid(), owningTeem: 'claims' }))).toThrow(/owningTeem/);
});
test('a port out of range fails naming the field', () => {
  expect(() => loadConfig(tmpConfig({ ...valid(), server: { host: '127.0.0.1', port: 70000 } }))).toThrow(
    /server\.port/,
  );
});

test('the example Jira config in the repo is valid', () => {
  const c = loadConfig(fileURLToPath(new URL('../../../config/example.jira.yaml', import.meta.url)));
  expect(c.tracker.kind).toBe('jira');
  expect(c.demo).toBe(false);
});

test('a mistake inside the Jira settings is named by its full path', () => {
  const path = tmpConfig({
    ...valid(),
    tracker: {
      kind: 'jira',
      baseUrl: 'http://x.atlassian.net',
      projectKey: 'CLAIM',
      auth: { emailEnv: 'A', tokenEnv: 'B' },
      statusMap: { Done: 'released' },
    },
  });
  expect(() => loadConfig(path)).toThrow(/tracker\.baseUrl: must use https/);
});

test('a team filter with no team field configured is refused, not silently empty', () => {
  const path = tmpConfig({
    ...valid(),
    defaultTeam: 'claims',
    tracker: {
      kind: 'jira',
      baseUrl: 'https://x.atlassian.net',
      projectKey: 'CLAIM',
      auth: { emailEnv: 'A', tokenEnv: 'B' },
      statusMap: { Done: 'released' },
    },
  });
  expect(() => loadConfig(path)).toThrow(/tracker\.owningTeamField/);
});

test('the example plan-check config in the repo is valid, and its agent runs read-only', () => {
  const c = loadConfig(fileURLToPath(new URL('../../../config/example.plan-check.yaml', import.meta.url)));
  expect(c.agent.kind).toBe('command');
  if (c.agent.kind !== 'command') return;
  expect(c.agent.command).toContain('--sandbox');
  expect(c.agent.command.join(' ')).toContain('--mode plan');
  expect(c.agent.command.join(' ')).not.toMatch(/skip-permissions|yolo|accept-edits/);
});

// --- YAML ---

function tmpFile(name: string, text: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-yaml-')), name);
  writeFileSync(path, text);
  return path;
}
const YAML_CONFIG = `
# Comments are the reason to prefer YAML.
modules: { plan: false, review: false, boardSummary: true }
tracker:
  kind: memory
identity:
  kind: local
  user: { id: demo, name: Demo User, email: demo@example.com }
defaultTeam: null
`;

test('a .yaml or .yml file is read as YAML, with comments', () => {
  for (const name of ['c.yaml', 'c.yml', 'C.YAML']) {
    const c = loadConfig(tmpFile(name, YAML_CONFIG));
    expect(c.tracker.kind).toBe('memory');
    expect(c.modules.boardSummary).toBe(true);
    expect(c.defaultTeam).toBeNull();
  }
});

test('a .json file is still read as JSON, and any other extension is refused by name', () => {
  expect(loadConfig(tmpFile('c.json', JSON.stringify(valid()))).tracker.kind).toBe('memory');
  expect(() => loadConfig(tmpFile('c.toml', ''))).toThrow(/\.yaml, \.yml or \.json/);
});

test('YAML that is not valid fails naming the path and the line, and quotes none of the file', () => {
  const path = tmpFile('c.yaml', 'modules:\n  plan: [unclosed\nsecret: hunter2\n');
  expect(() => loadConfig(path)).toThrow(ConfigError);
  expect(() => loadConfig(path)).toThrow(/not valid YAML.*line \d+/);
  expect(() => loadConfig(path)).not.toThrow(/hunter2/);
});

test('a wrong value in YAML still names the field', () => {
  expect(() => loadConfig(tmpFile('c.yaml', YAML_CONFIG.replace('kind: memory', 'kind: trello')))).toThrow(
    /tracker\.kind/,
  );
});

test('YAML that tries to be clever is refused: no merge bombs, no custom tags, one document', () => {
  const bomb = `a: &a [x, x, x, x, x, x, x, x, x]\nb: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a]\nc: &c [*b, *b, *b, *b, *b, *b, *b, *b, *b]\nd: &d [*c, *c, *c, *c, *c, *c, *c, *c, *c]\ne: [*d, *d, *d, *d, *d, *d, *d, *d, *d]\n`;
  expect(() => loadConfig(tmpFile('c.yaml', bomb))).toThrow(ConfigError);
  expect(() => loadConfig(tmpFile('c.yaml', `${YAML_CONFIG}\n---\nmodules: {}\n`))).toThrow(/one document/);
  expect(() => loadConfig(tmpFile('c.yaml', 'x'.repeat(1_100_000)))).toThrow(/too large/);
});

test('YAML does not turn plain words into surprises: "no" and "on" stay words', () => {
  const c = loadConfig(
    tmpFile('c.yaml', YAML_CONFIG.replace('name: Demo User', 'name: no').replace('id: demo', 'id: on')),
  );
  expect(c.identity.kind === 'local' && c.identity.user).toMatchObject({ id: 'on', name: 'no' });
});

test('every example config in the repo is valid', () => {
  const dir = fileURLToPath(new URL('../../../config/', import.meta.url));
  const files = readdirSync(dir);
  expect(files.length).toBeGreaterThanOrEqual(4);
  expect(files.every((f) => f.endsWith('.yaml'))).toBe(true);
  for (const file of files) expect(() => loadConfig(join(dir, file))).not.toThrow();
});
