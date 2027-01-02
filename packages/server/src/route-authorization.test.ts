import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { composeLive, RangefinderConfigSchema, settingSchemas } from '@rangefinder-dev/compose';
import { newKey, openMemoryStore, readKey } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

/**
 * Every route the app registers has a recorded decision. A route that reads or changes settings,
 * suggestions, the vault, the history or the drafting tests must refuse anyone who is not an admin,
 * and every route refuses a caller who is not signed in. Adding a route fails this file until the
 * route is put in one of the two lists below: that is the decision, made on purpose.
 */

/** Admin only: they read or change what the Settings page holds, or reach out with the deployment's credentials. */
const ADMIN_ONLY = [
  'DELETE /api/secrets/:name',
  'DELETE /api/tokens/:id',
  'DELETE /api/settings/:key',
  'GET /api/audit',
  'GET /api/audit-log',
  'GET /api/audit-log/export',
  'GET /api/audit-log/status',
  'GET /api/audit-log/verify',
  'GET /api/openapi.json',
  'GET /api/scim',
  'GET /api/tokens',
  'GET /api/v1/audit',
  'GET /api/secrets',
  'GET /api/check',
  'GET /api/check/section/:name',
  'GET /api/check/sections',
  'GET /api/check/symptoms',
  'GET /api/diagnostics',
  'GET /api/jobs',
  'GET /api/onboarding',
  'GET /api/settings/drift',
  'GET /api/people/deactivated',
  'GET /api/sessions',
  'GET /api/settings/suggest/admins',
  'GET /api/settings/suggest/board-limits',
  'GET /api/settings/suggest/fields',
  'GET /api/settings/suggest/identity',
  'GET /api/settings/suggest/main-line',
  'GET /api/settings/suggest/platform-stories',
  'GET /api/settings/suggest/repos',
  'GET /api/settings/suggest/status-map',
  'GET /api/settings/suggest/team-ids',
  'GET /api/settings/telemetry',
  'GET /api/settings/unlinked-slices',
  'GET /api/tenant-settings',
  'POST /api/plan/server-draft/test-model',
  'POST /api/plan/server-draft/test-repos',
  'POST /api/people/deactivate',
  'POST /api/people/reactivate',
  'POST /api/sessions/revoke',
  'POST /api/sessions/revoke-all',
  'POST /api/sessions/revoke-person',
  'POST /api/tenant-settings/check',
  'POST /api/tenant-settings/github-repos',
  'POST /api/tenant-settings/jira-statuses',
  'POST /api/tenant-settings/jira-list',
  'POST /api/tenant-settings/revert',
  'POST /api/tokens',
  'PUT /api/secrets/:name',
  'PUT /api/tenant-settings',
  'PUT /api/settings/:key',
];

/**
 * Any signed-in person may ask. Each reads what the boards show, or acts as the person with their
 * own credential. `GET /api/settings` and `GET /api/settings/export` are here on purpose: the values in use are no secret (docs/settings.md), and the export holds nothing the page does not show.
 */
const SIGNED_IN = [
  'DELETE /api/connection',
  'DELETE /api/connection/github',
  'DELETE /api/slices/:key',
  'GET /api/board',
  'GET /api/board/columns',
  'GET /api/board/send',
  'GET /api/board/top-row',
  'GET /api/changes',
  'GET /api/connection',
  'GET /api/connection/github',
  'GET /api/connection/github/callback',
  'GET /api/connection/oauth/callback',
  'GET /api/deployment-board',
  'GET /api/features/:key/shape',
  'GET /api/features/:key/slicing',
  'GET /api/incidents/:key',
  'GET /api/issues/:key/priorities',
  'GET /api/jobs/:id',
  'GET /api/learn',
  'GET /api/learn/due',
  'GET /api/learn/mine',
  'GET /api/learn/released',
  'GET /api/learn/reviews.ics',
  'GET /api/learn/undecided',
  'GET /api/me',
  'GET /api/me/sessions',
  'GET /api/position-whys',
  'GET /api/pr-merge/:owner/:rest{.+}/:number',
  'GET /api/proof/tester',
  'GET /api/release',
  'GET /api/release-records',
  'GET /api/release-records/:key',
  'GET /api/release-records/:key/decision',
  'GET /api/release-records/:key/flag',
  'GET /api/release/marks',
  'GET /api/releases',
  'GET /api/releases/:id',
  'GET /api/releases/:id/health-signals',
  'GET /api/releases/:id/open-defects',
  'GET /api/replenishment',
  'GET /api/reporting/checkpoint',
  'GET /api/reporting/flow',
  'GET /api/reporting/gates',
  'GET /api/reporting/rework-causes',
  'GET /api/reporting/report',
  'GET /api/reporting/capitalisation',
  'GET /api/reporting/rituals',
  'GET /api/reviews/:owner/:rest{.+}/:number',
  'GET /api/roadmap',
  'GET /api/roadmap.md',
  'GET /api/settings',
  'GET /api/settings/export',
  'GET /api/shaped-ahead',
  'GET /api/shapes',
  'GET /api/slice-cards',
  'GET /api/slices',
  'GET /api/slices/:key',
  'GET /api/slices/:key/authority',
  'GET /api/slices/:key/card',
  'GET /api/slices/:key/cloud-handoff',
  'GET /api/slices/:key/cloud-plan-draft',
  'GET /api/slices/:key/context',
  'GET /api/slices/:key/gate-log',
  'GET /api/slices/:key/handoff',
  'GET /api/slices/:key/jobs',
  'GET /api/slices/:key/learn',
  'GET /api/slices/:key/note-signing',
  'GET /api/slices/:key/plan',
  'GET /api/slices/:key/plan/reviewers',
  'GET /api/slices/:key/plan/second-opinion',
  'GET /api/slices/:key/position-why',
  'GET /api/slices/:key/proof',
  'GET /api/slices/:key/pull-requests',
  'GET /api/slices/:key/shape',
  'GET /api/slices/:key/specify',
  'GET /api/slices/:key/specify/terms-check',
  'GET /api/systems',
  'GET /api/teams',
  'GET /api/ticket-audit',
  'GET /api/toil',
  'GET /api/upstream',
  'GET /api/v1/board',
  'GET /api/v1/features/:key',
  'GET /api/v1/me',
  'GET /api/v1/release',
  'GET /api/v1/releases',
  'GET /api/v1/reports/flow',
  'GET /api/v1/reports/report',
  'GET /api/v1/slices',
  'GET /api/v1/slices/:key',
  'GET /api/v1/slices/:key/tasks',
  'PATCH /api/slices/:key',
  'POST /api/board/send',
  'POST /api/connection/github/start',
  'POST /api/connection/github/test',
  'POST /api/connection/oauth/start',
  'POST /api/connection/test',
  'POST /api/diagnosis',
  'POST /api/features',
  'POST /api/features/:key/dismissed-suggestions',
  'POST /api/features/:key/fund',
  'POST /api/features/:key/link-checks',
  'POST /api/features/:key/rough-count',
  'POST /api/features/:key/shape',
  'POST /api/features/:key/slice-candidates',
  'POST /api/features/:key/slices',
  'POST /api/features/:key/slices/order',
  'POST /api/incidents/:key/first-diagnosis',
  'POST /api/incidents/:key/left-behind',
  'POST /api/incidents/:key/move',
  'POST /api/issues/:key/move',
  'POST /api/issues/:key/priority',
  'POST /api/issues/:key/rank',
  'POST /api/jobs',
  'POST /api/jobs/:id/cancel',
  'POST /api/me/sessions/end',
  'POST /api/me/sessions/end-all',
  'POST /api/pr-merge/:owner/:rest{.+}/:number',
  'POST /api/release-records/:key/decision',
  'POST /api/release-records/:key/flag',
  'POST /api/release-records/:key/flag-removal',
  'POST /api/releases/:id/decision',
  'POST /api/requests/overlap',
  'POST /api/requests/summary',
  'POST /api/reviews/:owner/:rest{.+}/:number/decisions',
  'POST /api/reviews/:owner/:rest{.+}/:number/run',
  'POST /api/slices/:key/authority',
  'POST /api/slices/:key/card',
  'POST /api/slices/:key/rework-cause',
  'POST /api/slices/:key/claim',
  'POST /api/slices/:key/cloud-handoff',
  'POST /api/slices/:key/cloud-handoff/check',
  'POST /api/slices/:key/cloud-plan-draft',
  'POST /api/slices/:key/cloud-plan-draft/check',
  'POST /api/slices/:key/context/clear',
  'POST /api/slices/:key/handoff',
  'POST /api/slices/:key/handoff/discard',
  'POST /api/slices/:key/learn/decision',
  'POST /api/slices/:key/learn/expectation',
  'POST /api/slices/:key/learn/flag-removal-task',
  'POST /api/slices/:key/link-checks',
  'POST /api/slices/:key/notes/keep',
  'POST /api/slices/:key/notes/take-up',
  'POST /api/slices/:key/plan',
  'POST /api/slices/:key/plan/approve',
  'POST /api/slices/:key/plan/check',
  'POST /api/slices/:key/plan/draft',
  'POST /api/slices/:key/plan/second-opinion',
  'POST /api/slices/:key/plan/second-opinion/keep',
  'POST /api/slices/:key/plan/tasks',
  'POST /api/slices/:key/position-why',
  'POST /api/slices/:key/proof/confirm',
  'POST /api/slices/:key/proof/evidence',
  'POST /api/slices/:key/proof/exploratory',
  'POST /api/slices/:key/proof/flag',
  'POST /api/slices/:key/proof/flag-name',
  'POST /api/slices/:key/proof/system',
  'POST /api/slices/:key/proof/tester',
  'POST /api/slices/:key/shape',
  'POST /api/slices/:key/specify',
  'POST /api/slices/:key/specify/accessibility',
  'POST /api/slices/:key/specify/gather',
  'POST /api/slices/:key/specify/terms-check',
  'POST /api/slices/:key/specify/try',
  'POST /api/toil/:key/occurrences',
  'PUT /api/connection',
];

const ADA = 'ada.admin@example.com';
const BOB = 'bob@example.com';

function build() {
  const dir = mkdtempSync(join(tmpdir(), 'rf-routes-'));
  const config = RangefinderConfigSchema.parse({
    modules: {
      plan: true,
      review: false,
      boardSummary: true,
      release: true,
      specify: true,
      reporting: true,
      operate: true,
      roadmap: true,
    },
    tracker: { kind: 'memory' },
    identity: {
      kind: 'trusted-proxy',
      header: 'x-proxy-assertion',
      jwksUrl: 'https://proxy.example/keys',
      issuer: 'https://proxy.example',
      audience: 'rangefinder',
    },
    admins: [ADA],
    store: { path: join(dir, 'store', 'store.db'), keyEnv: 'STORE_KEY' },
    plan: {
      serverDraft: {
        dir: join(dir, 'clones'),
        allowedModelHosts: ['api.model.example'],
        allowedGitHosts: ['git.example.com'],
        allowedRepos: ['insurer/*'],
      },
    },
  });
  const store = openMemoryStore({ key: readKey(newKey(), 'K'), schemas: settingSchemas() });
  const live = composeLive(config, {}, { store, logError: () => {} });
  const identity = {
    identify: async ({ headers }: { headers: Record<string, string | undefined> }) => {
      const email = headers['x-test-email'];
      return email ? { id: email, name: email, email, emailVerified: true } : null;
    },
  };
  return createApp({ ...live.deps(), identity }, { live, logError: () => {} });
}

const app = build();
const registered = [
  ...new Set(
    app.routes
      .filter((route) => route.method !== 'ALL' && route.path.startsWith('/api'))
      .map((route) => `${route.method} ${route.path}`),
  ),
].sort();

const concrete = (path: string) =>
  path
    .replace(/\{[^}]*\}/g, '')
    .replace(':owner', 'o')
    .replace(':repo', 'r')
    .replace(':number', '1')
    .replace(/:\w+/g, 'X-1');

async function call(route: string, email: string | null) {
  const [method = 'GET', path = ''] = route.split(' ');
  const res = await app.request(concrete(path), {
    method,
    headers: {
      ...(method === 'GET' ? {} : { 'content-type': 'application/json' }),
      ...(email ? { 'x-test-email': email } : {}),
    },
    ...(method === 'GET' || method === 'DELETE' ? {} : { body: '{}' }),
  });
  await res.text();
  return res.status;
}

test('every registered /api route is recorded as admin only or open to anyone signed in, and nothing else', () => {
  expect([...ADMIN_ONLY, ...SIGNED_IN].sort()).toEqual(registered);
  expect(ADMIN_ONLY.filter((route) => SIGNED_IN.includes(route))).toEqual([]);
});

test('no route about settings, the vault, the history or drafting tests is left out of the admin list', () => {
  const sensitive =
    /^[A-Z]+ \/api\/(settings|secrets|audit|plan\/server-draft|tenant-settings|sessions|people|tokens|openapi|scim)/;
  const unlisted = registered.filter(
    (route) =>
      sensitive.test(route) &&
      !ADMIN_ONLY.includes(route) &&
      route !== 'GET /api/settings' &&
      route !== 'GET /api/settings/export',
  );
  expect(unlisted).toEqual([]);
});

test.each(registered)('%s refuses a caller who is not signed in', async (route) => {
  expect(await call(route, null)).toBe(401);
});

test.each(ADMIN_ONLY)('%s refuses a signed-in person who is not an admin', async (route) => {
  expect(await call(route, BOB)).toBe(403);
});

test.each(ADMIN_ONLY)('%s does not refuse an admin as one who is not', async (route) => {
  const status = await call(route, ADA);
  expect(status).not.toBe(401);
  expect(status).not.toBe(403);
});
