import { sampleData } from '@rangefinder-dev/adapter-memory';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { CONTRACT_ACTOR as ACTOR } from '@rangefinder-dev/testing';
import { expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraTrackerWriter } from './jira-tracker-writer.js';
import { fakeJira, STAGE_TO_STATUS, singleProjectSeed } from './test-support/fake-jira.js';

// What the writer does when Jira refuses a write and its words carry the credential back.

const TOKEN = 'MARKER-jira-writer-token-7e2a';
const credentials = { email: 'bot@example.com', token: TOKEN };
const config = JiraTrackerConfigSchema.parse({
  kind: 'jira',
  baseUrl: 'https://example.atlassian.net',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap: Object.fromEntries(Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage])),
  writes: { enabled: true },
});
const BASE64 = Buffer.from(`bot@example.com:${TOKEN}`).toString('base64');
const forms = [TOKEN, `bot@example.com:${TOKEN}`, BASE64];

test('a refused write never carries the credential, in any form it can take', async () => {
  for (const echo of [`Basic ${BASE64}`, TOKEN, `bot@example.com:${TOKEN}`, `${TOKEN} and ${BASE64}`]) {
    const jira = fakeJira(singleProjectSeed(sampleData()));
    const writer = new JiraTrackerWriter(config, credentials, {
      fetch: (async (url: string | URL | Request, init?: RequestInit) =>
        init?.method === 'POST' || init?.method === 'PUT'
          ? new Response(JSON.stringify({ errorMessages: [echo], errors: { summary: echo } }), {
              status: 400,
            })
          : jira.fetch(url, init)) as typeof fetch,
    });
    const error = await writer.upsertNote('CLAIM-1', { actor: ACTOR, marker: 'plan', text: 'A plan.' }).then(
      () => null,
      (one: unknown) => one,
    );
    expect(error).toBeInstanceOf(PortUnavailableError);
    const shown = [
      String(error),
      (error as Error).message,
      String((error as Error).cause),
      JSON.stringify(error),
      JSON.stringify((error as Error).cause, Object.getOwnPropertyNames((error as Error).cause ?? {})),
    ].join('\n');
    for (const form of forms) expect(shown).not.toContain(form);
    expect(shown).toContain('[removed]');
  }
});
