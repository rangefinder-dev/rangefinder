import { fileURLToPath } from 'node:url';
import { JiraTracker, JiraTrackerConfigSchema } from '@rangefinder-dev/adapter-jira';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { BoardColumnsResponseSchema, ReleaseResponseSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
// The stand-in for Jira is the adapter's own test support, which no package exports.
import {
  fakeJira,
  type JiraIssue,
  STAGE_TO_STATUS,
  TEAM_FIELD,
} from '../../adapter-jira/src/test-support/fake-jira.js';
import { createApp } from './app.js';
import { BoardResponseSchema } from './board.js';

// The Jira adapter and the views together: what the adapter's cut does to each board is only
// seen when its list goes through the reader and out of the server.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const quiet = { logError: () => undefined };
const NOW = '2026-11-23T00:00:00.000Z';

const bug = (key: string, status: string, extra: Record<string, unknown> = {}): JiraIssue => ({
  key,
  fields: {
    summary: `Bug ${key}`,
    issuetype: { name: 'Bug', subtask: false },
    status: { name: status },
    priority: { name: 'Medium' },
    updated: '2026-11-20T10:00:00.000+1100',
    ...extra,
  },
});
const bugs = (count: number, from: number, status: string, extra: Record<string, unknown> = {}) =>
  Array.from({ length: count }, (_, i) => bug(`CLAIM-${from + i}`, status, extra));

/** The server over a Jira project that holds only these issues. */
function over(issues: JiraIssue[]) {
  const jira = fakeJira({ features: [], slices: [], tasks: [] }, { extraIssues: issues });
  const tracker = new JiraTracker(
    JiraTrackerConfigSchema.parse({
      kind: 'jira',
      baseUrl: 'https://example.atlassian.net',
      projectKey: 'CLAIM',
      auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
      statusMap: Object.fromEntries(
        Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
      ),
      owningTeamField: TEAM_FIELD,
      defects: {},
    }),
    { email: 'bot@example.com', token: 'tok' },
    { fetch: jira.fetch },
  );
  const composed = compose(loadConfig(DEMO));
  const deps: Deps = {
    ...composed,
    tracker,
    trackerWriter: null,
    clock: { now: () => new Date(NOW) },
    config: { ...composed.config, modules: { ...composed.config.modules, boardSummary: true } },
  };
  const app = createApp(deps, quiet);
  const get = async (path: string) => {
    const res = await app.request(path);
    expect(res.status).toBe(200);
    return res.json();
  };
  return {
    release: async () => ReleaseResponseSchema.parse(await get('/api/release')),
    columns: async () => BoardColumnsResponseSchema.parse(await get('/api/board/columns')),
    summary: async () => BoardResponseSchema.parse(await get('/api/board')),
  };
}

test('a defect ready for release is listed on the Release board however many urgent defects the Team board has', async () => {
  // Old and not urgent: the Team board's cut alone would drop all three, and the board would be empty.
  const ready = bugs(3, 1, 'Ready for Release', { updated: '2025-01-01T10:00:00.000+1100' });
  const server = over([...ready, ...bugs(250, 100, 'In Dev', { priority: { name: 'Highest' } })]);
  const release = await server.release();
  expect(release.defects.map((d) => d.key)).toEqual(['CLAIM-1', 'CLAIM-2', 'CLAIM-3']);
  expect(release.defectCounts).toEqual({
    readyForRelease: { count: 3, urgent: 0 },
    inReleaseTesting: { count: 0, urgent: 0 },
  });
  // The Team board's list was cut, which is none of this board's business.
  expect(release.problems).toEqual([]);

  // And it is on the Team board too, as a slice at ready for release is.
  const columns = await server.columns();
  expect(columns.defects).toHaveLength(200);
  expect(columns.defects.filter((d) => d.stage === 'ready-for-release')).toHaveLength(3);
  expect(columns.columns.find((c) => c.stage === 'in-build')).toMatchObject({
    defects: 250,
    defectsUrgent: 250,
  });
  expect(columns.problems.map((p) => p.message)).toEqual([
    'Only 200 of the 253 defects on the Team board are listed: those ready for release, which the Release board lists too, then the urgent ones, then the most recently updated. The 53 not listed, 53 of them urgent, are still counted.',
  ]);
  expect((await server.summary()).problems).toEqual(columns.problems);
});

test('more defects ready for release than a stage holds squeeze out none in release testing, and each cut is said in the page’s own numbers', async () => {
  const server = over([
    ...bugs(203, 1, 'Ready for Release'),
    ...bugs(2, 500, 'Ready for Release', {
      priority: { name: 'High' },
      updated: '2025-01-01T10:00:00.000+1100',
    }),
    ...bugs(4, 900, 'Release Testing'),
    bug('CLAIM-950', 'Release Testing', { priority: { name: 'Highest' } }),
  ]);
  const release = await server.release();
  const at = (stage: string) => release.defects.filter((d) => d.stage === stage);
  expect(at('ready-for-release')).toHaveLength(200);
  expect(at('in-release-testing').map((d) => d.key)).toEqual([
    'CLAIM-950',
    'CLAIM-900',
    'CLAIM-901',
    'CLAIM-902',
    'CLAIM-903',
  ]);
  expect(release.defectCounts).toEqual({
    readyForRelease: { count: 205, urgent: 2 },
    inReleaseTesting: { count: 5, urgent: 1 },
  });
  // Once, and from the counts above: not the adapter's sentence and the server's as well.
  expect(release.problems).toEqual([
    {
      code: 'too_many_defects',
      cut: 'release-listed',
      count: 5,
      message:
        'Only 200 of the 205 defects ready for release are listed on the Release board, urgent ones first and then the most recently updated: the other 5 are counted but not listed.',
    },
  ]);

  // The Team board says its own cut, and nothing of release testing.
  const columns = await server.columns();
  expect(columns.defectsPastBoard).toBe(5);
  expect(columns.problems.map((p) => p.cut)).toEqual(['listed']);
  expect(JSON.stringify(columns.problems)).not.toMatch(
    /release testing|defects ready for release are listed on the Release board/,
  );
});

test('more defects in release testing than are listed are counted, with their urgent ones, and the Team board says nothing of the cut', async () => {
  const server = over([
    ...bugs(201, 1, 'Release Testing'),
    ...bugs(2, 500, 'Release Testing', {
      priority: { name: 'High' },
      updated: '2025-01-01T10:00:00.000+1100',
    }),
    bug('CLAIM-900', 'In Dev'),
  ]);
  const release = await server.release();
  expect(release.defects).toHaveLength(200);
  expect(release.defects.slice(0, 2).map((d) => d.key)).toEqual(['CLAIM-500', 'CLAIM-501']);
  expect(release.defectCounts.inReleaseTesting).toEqual({ count: 203, urgent: 2 });
  expect(release.problems.map((p) => p.message)).toEqual([
    'Only 200 of the 203 defects in release testing are listed on the Release board, urgent ones first and then the most recently updated: the other 3 are counted but not listed.',
  ]);
  const columns = await server.columns();
  expect(columns.problems).toEqual([]);
  expect((await server.summary()).problems).toEqual([]);
});
