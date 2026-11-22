import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { ConfigError, loadConfig } from './config.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.json', import.meta.url));

function tmpConfig(value: unknown): string {
  const path = join(mkdtempSync(join(tmpdir(), 'rf-')), 'config.json');
  writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
  return path;
}
const valid = () => ({
  modules: { plan: false, review: false, boardSummary: false },
  tracker: { kind: 'memory' },
  identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
  owningTeam: null,
});

test('demo.json loads', () => {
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
  const c = loadConfig(fileURLToPath(new URL('../../../config/example.jira.json', import.meta.url)));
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
    owningTeam: 'claims',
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
  const c = loadConfig(fileURLToPath(new URL('../../../config/example.plan-check.json', import.meta.url)));
  expect(c.agent.kind).toBe('command');
  if (c.agent.kind !== 'command') return;
  expect(c.agent.command).toContain('--sandbox');
  expect(c.agent.command.join(' ')).toContain('--mode plan');
  expect(c.agent.command.join(' ')).not.toMatch(/skip-permissions|yolo|accept-edits/);
});
