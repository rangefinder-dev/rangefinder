import { sampleData } from '@rangefinder-dev/adapter-memory';
import { trackerContract, trackerWriterContract } from '@rangefinder-dev/testing';
import { JiraServerConfigSchema } from './config.js';
import { JiraServerTracker } from './jira-server-tracker.js';
import { JiraServerTrackerWriter } from './jira-server-tracker-writer.js';
import {
  BASE,
  EPIC_FIELD,
  fakeJiraServer,
  jiraServerSeed,
  PROJECT_KEY,
  RANK_FIELD,
  STATUS_MAP,
  TEAM_FIELD,
  TOKEN,
} from './test-support/fake-jira-server.js';

export const config = (overrides: Record<string, unknown> = {}) =>
  JiraServerConfigSchema.parse({
    kind: 'jira-server',
    baseUrl: BASE,
    projectKey: PROJECT_KEY,
    tokenEnv: 'JIRA_SERVER_TOKEN',
    statusMap: STATUS_MAP,
    epicLinkField: EPIC_FIELD,
    owningTeamField: TEAM_FIELD,
    rankField: RANK_FIELD,
    writes: { enabled: true },
    ...overrides,
  });

const credentials = { token: TOKEN };

trackerContract(
  'JiraServerTracker (fake Jira Server, page size 2)',
  async (given) =>
    new JiraServerTracker(config(), credentials, { fetch: fakeJiraServer(given, { pageSize: 2 }).fetch }),
  jiraServerSeed(sampleData()),
);

trackerWriterContract(
  'JiraServerTrackerWriter (fake Jira Server)',
  async (given) => {
    const fake = fakeJiraServer(given, { pageSize: 2 });
    const tracker = new JiraServerTracker(config(), credentials, { fetch: fake.fetch });
    return {
      writer: new JiraServerTrackerWriter(config(), credentials, { fetch: fake.fetch }),
      tracker,
      notes: async (sliceKey) =>
        fake.comments(sliceKey).flatMap((comment) => {
          const lines = comment.body
            .replace(/^\{noformat\}\n/, '')
            .replace(/\n\{noformat\}$/, '')
            .split('\n');
          const marker = /^rangefinder:(.+)$/.exec(lines.at(-1) ?? '')?.[1];
          if (!marker) return [];
          const by = /^Recorded by Rangefinder on behalf of (.+)\.$/.exec(lines.at(-2) ?? '')?.[1] ?? null;
          return [{ marker, text: lines.slice(0, -3).join('\n'), by }];
        }),
      taskDescription: async (taskKey) =>
        String(fake.issue(taskKey)?.fields.description ?? '')
          .replace(/^\{noformat\}\n/, '')
          .replace(/\n\{noformat\}$/, ''),
      failNext: () => fake.failNext('network'),
    };
  },
  jiraServerSeed(sampleData()),
);
