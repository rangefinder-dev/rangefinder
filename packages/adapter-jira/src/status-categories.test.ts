import { sampleData } from '@rangefinder-dev/adapter-memory';
import { expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraTracker } from './jira-tracker.js';
import { fakeJira, STAGE_TO_STATUS, singleProjectSeed, TEAM_FIELD } from './test-support/fake-jira.js';

const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
);
const config = JiraTrackerConfigSchema.parse({
  kind: 'jira',
  baseUrl: 'https://example.atlassian.net',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap,
  owningTeamField: TEAM_FIELD,
});

test('the tracker says which category Jira puts each status in, by the status name, one read of the statuses', async () => {
  const jira = fakeJira(singleProjectSeed(sampleData()), {
    statusCategories: { [STAGE_TO_STATUS.proved]: 'done', [STAGE_TO_STATUS['in-build']]: 'indeterminate' },
  });
  const tracker = new JiraTracker(
    config,
    { email: 'bot@example.com', token: 'tok-secret' },
    { fetch: jira.fetch },
  );
  const categories = await tracker.statusCategories();
  expect(categories.get(STAGE_TO_STATUS.proved)).toBe('done');
  expect(categories.get(STAGE_TO_STATUS['in-build'])).toBe('indeterminate');
  // A status Jira says nothing of is left out, never guessed.
  expect(categories.has(STAGE_TO_STATUS.planning)).toBe(false);
});
