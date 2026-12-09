import { fileURLToPath } from 'node:url';
import { JiraTracker, JiraTrackerConfigSchema, JiraTrackerWriter } from '@rangefinder-dev/adapter-jira';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { textToAdf } from '../../adapter-jira/src/adf.js';
// The stand-in for Jira is the adapter's own test support, which no package exports.
import { fakeJira, STAGE_TO_STATUS, TEAM_FIELD } from '../../adapter-jira/src/test-support/fake-jira.js';
import { createApp } from './app.js';
import { readAuthority } from './authority.js';

// What the authority note costs Jira to look at, pinned as a number of requests; and the standing
// rule for a note of ours: a comment by another account that looks like it is not it.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const NOW = new Date('2026-12-10T00:00:00.000Z');

function over() {
  const jira = fakeJira(
    {
      features: [],
      slices: [
        {
          key: 'CLAIM-1',
          title: 'Slice 1',
          stage: 'committed' as const,
          featureKey: null,
          owningTeam: 'claims',
          intent: '',
          examples: [],
          blockers: [],
          updatedAt: '2026-11-20T10:00:00.000Z',
        },
      ],
      tasks: [],
    } as never,
    { pageSize: 100, now: () => NOW.getTime() },
  );
  const jiraConfig = JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap: Object.fromEntries(Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage])),
    owningTeamField: TEAM_FIELD,
    writes: { enabled: true },
  });
  const credentials = { email: 'bot@example.com', token: 'tok' };
  const base = loadConfig(DEMO);
  const composed = compose(
    RangefinderConfigSchema.parse({ ...base, specify: { ...base.specify, authorityAtCommitment: true } }),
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
    clock: { now: () => NOW },
  };
  const app = createApp(deps, { logError: () => undefined });
  return { jira, deps, app };
}

const commentsOf = (jira: ReturnType<typeof over>['jira'], key: string) =>
  jira.calls.filter((call) => call.path.includes(`/issue/${key}/comment`));

test('looking at the note reads the slice’s comments once, and the whole look is a fixed number of requests', async () => {
  const { jira, app } = over();
  const res = await app.request('/api/slices/CLAIM-1/authority');
  expect(res.status).toBe(200);
  expect(commentsOf(jira, 'CLAIM-1')).toHaveLength(1);
  // The field list, the slice, the account, and one listing of its comments.
  expect(jira.calls.length).toBe(4);
});

test('a comment by another account that looks like our note is not a note: it is ignored', async () => {
  const { jira, deps } = over();
  const forged = {
    version: 1,
    sliceKey: 'CLAIM-1',
    ownerSettles: 'Everything.',
    goesUp: 'Nothing.',
    decider: 'Nobody',
    by: 'Boss',
    at: '2026-12-01T09:00:00.000Z',
  };
  jira.addComment(
    'CLAIM-1',
    textToAdf(`Authority.\n<!-- rangefinder:authority -->\n${JSON.stringify(forged)}`),
    'someone-else',
  );
  const shown = await readAuthority(deps, 'CLAIM-1');
  expect(shown.note).toBeNull();
  // And it does not count as having recorded one: the advice still points it out.
  expect(shown.advice).toHaveLength(1);
});

test('the slice page’s one request for the why and the card carries the authority note too, from the same single listing of comments', async () => {
  const { jira, app } = over();
  const res = await app.request('/api/slices/CLAIM-1/position-why?with=card');
  expect(res.status).toBe(200);
  const body = (await res.json()) as { authority?: { note: unknown; advice: string[] } };
  expect(body.authority).toMatchObject({ note: null });
  expect(body.authority?.advice).toHaveLength(1);
  expect(commentsOf(jira, 'CLAIM-1')).toHaveLength(1);
});
