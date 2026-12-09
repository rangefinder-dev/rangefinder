import { expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraTracker } from './jira-tracker.js';
import { JiraTrackerWriter } from './jira-tracker-writer.js';
import { fakeJira, type JiraIssue, STAGE_TO_STATUS, TEAM_FIELD } from './test-support/fake-jira.js';

// A release is an issue of its own, and what is recorded about it (its flag, its decision) is
// kept on it as a note: only on an issue of the configured release type.

const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
);
const NOW = Date.parse('2026-12-08T00:00:00.000Z');
const config = (over: Record<string, unknown> = {}) =>
  JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap,
    owningTeamField: TEAM_FIELD,
    writes: { enabled: true },
    ...over,
  });
const credentials = { email: 'bot@example.com', token: 'tok-secret' };
const issue = (key: string, type: string): JiraIssue => ({
  key,
  fields: {
    summary: `Ticket ${key}`,
    issuetype: { name: type, subtask: false },
    status: { name: STAGE_TO_STATUS.ready },
    updated: '2026-12-07T10:00:00.000+0000',
    labels: [],
  },
});
const actor = { id: 'u1', name: 'Ana Lima', email: 'ana@example.com' };
const note = { marker: 'release-flag', text: 'Release flag.\n{"v":1}', actor };

function over(releases: Record<string, unknown> | undefined) {
  const jira = fakeJira(
    { features: [], slices: [], tasks: [] },
    { extraIssues: [issue('CLAIM-950', 'Release'), issue('CLAIM-951', 'Story')], now: () => NOW },
  );
  const settings = config(releases ? { releases } : {});
  const tracker = new JiraTracker(settings, credentials, { fetch: jira.fetch, now: () => NOW });
  const writer = new JiraTrackerWriter(settings, credentials, { fetch: jira.fetch });
  return { jira, tracker, writer };
}

test('a note is written on the release issue and read back as ours; a story is not a release', async () => {
  const { jira, tracker, writer } = over({ issueType: 'Release' });
  expect(await writer.upsertItemNote('CLAIM-951', note)).toBeNull();
  expect(await writer.upsertItemNote('CLAIM-950', note)).toMatchObject({ created: true });
  expect(await writer.upsertItemNote('CLAIM-950', { ...note, text: 'Again.\n{"v":1,"n":2}' })).toMatchObject({
    created: false,
  });
  expect(jira.comments('CLAIM-950')).toHaveLength(1);
  expect(await tracker.getItemNote?.('CLAIM-950', 'release-flag')).toEqual({
    text: 'Again.\n{"v":1,"n":2}',
    by: 'Ana Lima',
  });
});

test('where no release issue type is set, no item note is read or written on a release', async () => {
  const { tracker, writer } = over(undefined);
  expect(tracker.getItemNote).toBeUndefined();
  expect(await writer.upsertItemNote('CLAIM-950', note)).toBeNull();
});
