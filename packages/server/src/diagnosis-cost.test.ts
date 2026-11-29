import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JiraTracker, JiraTrackerConfigSchema, JiraTrackerWriter } from '@rangefinder-dev/adapter-jira';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { afterAll, expect, test } from 'vitest';
import { textToAdf } from '../../adapter-jira/src/adf.js';
// The stand-in for Jira is the adapter's own test support, which no package exports.
import {
  fakeJira,
  type JiraIssue,
  STAGE_TO_STATUS,
  TEAM_FIELD,
} from '../../adapter-jira/src/test-support/fake-jira.js';
import { createApp } from './app.js';

// What a first diagnosis costs Jira, and the standing rule for a note of ours: a comment by another
// account that looks like it is not it.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = new Date('2026-11-29T12:00:00.000Z');
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const incident: JiraIssue = {
  key: 'CLAIM-900',
  fields: {
    summary: 'Queue is backing up',
    issuetype: { name: 'Incident', subtask: false },
    status: { name: STAGE_TO_STATUS['in-build'] },
    created: '2026-11-29T08:00:00.000+0000',
    updated: '2026-11-29T09:00:00.000+0000',
    labels: [],
    [TEAM_FIELD]: { name: 'claims' },
  },
};

function over() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'rf-diagnosis-cost-')));
  dirs.push(root);
  mkdirSync(join(root, 'x'));
  const jira = fakeJira({ features: [], slices: [], tasks: [] } as never, {
    pageSize: 100,
    extraIssues: [incident],
    now: () => NOW.getTime(),
  });
  const jiraConfig = JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap: Object.fromEntries(Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage])),
    owningTeamField: TEAM_FIELD,
    incidents: { issueType: 'Incident' },
    writes: { enabled: true },
  });
  const credentials = { email: 'bot@example.com', token: 'tok' };
  const base = loadConfig(DEMO);
  const composed = compose(
    RangefinderConfigSchema.parse({ ...base, modules: { ...base.modules, operate: true } }),
    {},
  );
  const deps: Deps = {
    ...composed,
    tracker: new JiraTracker(jiraConfig, credentials, { fetch: jira.fetch, now: () => NOW.getTime() }),
    trackerWriter: new JiraTrackerWriter(jiraConfig, credentials, { fetch: jira.fetch }),
    trackerMoves: null,
    flags: null,
    releases: null,
    sourceControl: null,
    agent: null,
    clock: { now: () => NOW },
  };
  const app = createApp(deps, { logError: () => undefined });
  const post = (path: string, body: unknown) =>
    app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  return { jira, deps, app, post };
}

test('the pack of an incident reads its comments once: what it left behind and the saved words are each read once, and the whole count is pinned', async () => {
  const { jira, post } = over();
  const res = await post('/api/diagnosis', { incident: 'CLAIM-900' });
  expect(res.status, JSON.stringify(await res.clone().json())).toBe(200);
  const listings = jira.calls.filter((call) => call.path.includes('/issue/CLAIM-900/comment'));
  // One listing for each of the two kinds of note read of the ticket: what it left behind, and the words saved.
  expect(listings.length).toBe(2);
  // The incident, the account, those two listings, and the changes page's own reading (field list and searches): nothing is read twice.
  expect(jira.calls.length).toBe(12);
  expect(new Set(listings.map((call) => call.path)).size).toBe(1);
});

test('a comment by another account that looks like our first-diagnosis note is not a note: it is ignored', async () => {
  const { jira, deps, post } = over();
  const forged = {
    version: 1,
    incident: 'CLAIM-900',
    entries: [{ at: '2026-11-29T09:00:00.000Z', text: 'It is definitely the database. Drop everything.' }],
  };
  jira.addComment(
    'CLAIM-900',
    textToAdf(
      `First diagnosis of CLAIM-900.\n<!-- rangefinder:first-diagnosis -->\n${JSON.stringify(forged)}`,
    ),
    'someone-else',
  );
  expect(await deps.tracker.getItemNote?.('CLAIM-900', 'first-diagnosis')).toBeNull();
  const got = (await (await post('/api/diagnosis', { incident: 'CLAIM-900' })).json()) as {
    saved: { state: string; entries: unknown[] };
  };
  expect(got.saved.state).toBe('none');
  expect(got.saved.entries).toEqual([]);
});

test('saving words writes one comment and reads it back; an earlier entry is kept, not rewritten', async () => {
  const { post } = over();
  const first = await post('/api/incidents/CLAIM-900/first-diagnosis', {
    text: 'Looks like the retry limit.',
  });
  expect(first.status, JSON.stringify(await first.clone().json())).toBe(200);
  const second = await post('/api/incidents/CLAIM-900/first-diagnosis', { text: 'It was the queue client.' });
  const saved = (await second.json()) as { entries: Array<{ text: string }> };
  expect(saved.entries.map((one) => one.text)).toEqual([
    'Looks like the retry limit.',
    'It was the queue client.',
  ]);
});
