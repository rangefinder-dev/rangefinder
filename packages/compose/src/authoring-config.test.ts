import { expect, test } from 'vitest';
import { compose, makeTracker } from './compose.js';
import { RangefinderConfigSchema } from './config.js';

const local = { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } };
const raw = (tracker: Record<string, unknown>) =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    identity: local,
    tracker,
  });
const jira = (over: Record<string, unknown>) => ({
  kind: 'jira',
  baseUrl: 'https://example.atlassian.net',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap: { Backlog: 'backlog' },
  ...over,
});
const env = { JIRA_EMAIL: 'bot@example.com', JIRA_TOKEN: 'MARKER-shared-token-1c1c' };
const moves = { enabled: true, useConfiguredAccount: true };

test('with authoring left out or off there is no authoring object, on either tracker', () => {
  for (const authoring of [undefined, { enabled: false }]) {
    const over = authoring === undefined ? { moves } : { moves, authoring };
    expect(compose(raw({ kind: 'memory', ...over }), env).trackerAuthoring).toBeNull();
    expect(makeTracker(raw(jira(over)), env).trackerAuthoring).toBeNull();
  }
  expect(compose(raw({ kind: 'none' }), env).trackerAuthoring).toBeNull();
});

test('with authoring on there is one, for the sample data and for Jira', () => {
  const over = { moves, authoring: { enabled: true } };
  expect(compose(raw({ kind: 'memory', ...over }), env).trackerAuthoring).not.toBeNull();
  expect(makeTracker(raw(jira(over)), env).trackerAuthoring).not.toBeNull();
});
