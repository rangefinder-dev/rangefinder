import { PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraTracker, reposInDevelopment } from './jira-tracker.js';
import { RANK_FIELD, TEAM_FIELD } from './test-support/fake-jira.js';

// What the suggestions do when Jira answers with something it should not: the wrong types, far too
// much, names that mean something to JavaScript, and an error that could carry the credential.

const TOKEN = 'MARKER-jira-token-5c1d';
const credentials = { email: 'bot@example.com', token: TOKEN };
const config = JiraTrackerConfigSchema.parse({
  kind: 'jira',
  baseUrl: 'https://example.atlassian.net',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap: { 'In Dev': 'in-build', Released: 'released' },
  owningTeamField: TEAM_FIELD,
  rankField: RANK_FIELD,
});
const answer = (body: unknown, status = 200) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
const trackerAnswering = (reply: (path: string) => Response | Promise<Response>) =>
  new JiraTracker(config, credentials, {
    fetch: (async (url: string | URL | Request) => reply(new URL(String(url)).pathname)) as typeof fetch,
  });
const issue = (key: string, fields: Record<string, unknown>) => ({ id: '1', key, fields });

test('site admins: a list that holds things that are not people is read without failing', async () => {
  const tracker = trackerAnswering(() =>
    answer({
      values: [
        null,
        7,
        'text',
        [],
        { displayName: 'Ada', emailAddress: 'ada@example.com', accountType: 'atlassian' },
        { displayName: { nested: true }, emailAddress: ['x@y'], accountType: 'atlassian' },
        { displayName: 'App', accountType: 'app' },
        { displayName: 'Gone', active: false },
      ],
    }),
  );
  expect(await tracker.siteAdmins()).toEqual([
    { name: 'Ada', email: 'ada@example.com' },
    { name: '', email: null },
  ]);
});

test('site admins: a huge list is cut, and a very long name or address is cut', async () => {
  const many = Array.from({ length: 50_000 }, (_, n) => ({
    displayName: `Person ${n}`,
    emailAddress: `p${n}@example.com`,
    accountType: 'atlassian',
  }));
  const tracker = trackerAnswering(() => answer({ values: many }));
  expect(await tracker.siteAdmins()).toHaveLength(100);
  const long = trackerAnswering(() =>
    answer({
      values: [
        { displayName: 'n'.repeat(100_000), emailAddress: `${'e'.repeat(5000)}@x`, accountType: 'atlassian' },
      ],
    }),
  );
  const [one] = await long.siteAdmins();
  expect(one?.name.length).toBeLessThanOrEqual(100);
  expect(one?.email === null || one.email.length <= 254).toBe(true);
});

test('site admins: an answer that is not an object at all gives nobody', async () => {
  for (const body of [null, 'x', 5, [], { values: 'nope' }, { values: { 0: 'a' } }]) {
    expect(await trackerAnswering(() => answer(JSON.stringify(body))).siteAdmins()).toEqual([]);
  }
});

test('team values: names that mean something to JavaScript are never offered, and long ones are cut', async () => {
  const tickets = [
    issue('CLAIM-1', { [TEAM_FIELD]: { id: 'a', name: '__proto__' } }),
    issue('CLAIM-2', { [TEAM_FIELD]: { id: 'b', name: 'constructor' } }),
    issue('CLAIM-3', { [TEAM_FIELD]: { id: 'c', name: 'prototype' } }),
    issue('CLAIM-4', { [TEAM_FIELD]: { id: 'd', name: 'x'.repeat(5000) } }),
    issue('CLAIM-5', { [TEAM_FIELD]: { id: 'e'.repeat(5000), name: 'Web' } }),
    issue('CLAIM-6', { [TEAM_FIELD]: { id: 'f', name: 'Fine' } }),
    issue('CLAIM-7', { [TEAM_FIELD]: null }),
    issue('CLAIM-8', { [TEAM_FIELD]: [null] }),
    issue('CLAIM-9', { [TEAM_FIELD]: { id: { nested: 1 }, name: 5 } }),
  ];
  const tracker = trackerAnswering(() => answer({ issues: tickets }));
  expect(await tracker.teamValues()).toEqual([
    { name: 'Fine', id: 'f' },
    { name: 'Web', id: null },
  ]);
});

test('team values: a JSON body that sets __proto__ on an issue does not reach the prototype', async () => {
  const raw = `{"issues":[{"id":"1","key":"CLAIM-1","fields":{"${TEAM_FIELD}":{"id":"a","name":"Web"},"__proto__":{"polluted":true}},"__proto__":{"polluted":true}}]}`;
  const tracker = trackerAnswering(() => answer(raw));
  await tracker.teamValues();
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
});

test('development repos: only github addresses are taken, a deep or wide answer is cut, no key can pollute', async () => {
  const deep: Record<string, unknown> = {};
  let at = deep;
  for (let n = 0; n < 5000; n += 1) {
    const next: Record<string, unknown> = {};
    at.child = next;
    at = next;
  }
  at.url = 'https://github.com/deep/repo';
  expect(reposInDevelopment(deep)).toEqual([]);
  const wide = {
    detail: [
      {
        repositories: Array.from({ length: 5000 }, (_, n) => ({ url: `https://github.com/acme/r${n}` })),
      },
    ],
  };
  expect(reposInDevelopment(wide).length).toBeLessThanOrEqual(50);
  const odd = JSON.parse(
    '{"__proto__":{"url":"https://github.com/evil/proto"},"detail":[{"url":"https://github.com/acme/ok.git"},{"url":"https://evil.example/github.com/x/y"},{"url":"javascript:alert(1)"},{"url":5},null]}',
  );
  expect(reposInDevelopment(odd)).toContain('acme/ok');
  expect(reposInDevelopment(odd).every((repo) => /^[\w.-]+\/[\w.-]+$/.test(repo))).toBe(true);
  expect(reposInDevelopment(odd)).not.toContain('evil/x');
  expect(({} as Record<string, unknown>).url).toBeUndefined();
});

test('board columns: a hostile board answer gives few, short, well-typed columns', async () => {
  const columns = [
    null,
    5,
    { name: '', max: 3 },
    { name: 'A'.repeat(10_000), max: 2 ** 60, statuses: 'no' },
    { name: 'B', max: -4, statuses: [null, { id: 5 }] },
    { name: '__proto__', max: 1.5 },
    ...Array.from({ length: 5000 }, (_, n) => ({ name: `C${n}`, max: 1 })),
  ];
  const tracker = trackerAnswering((path) => {
    if (path.endsWith('/configuration')) return answer({ name: 'N'.repeat(5000), columnConfig: { columns } });
    if (path.includes('/statuses')) return answer([]);
    if (path.endsWith('/priority')) return answer([]);
    return answer({ values: [{ id: 7, name: 'Board' }] });
  });
  const got = await tracker.boardColumns();
  expect(got.columns.length).toBeLessThanOrEqual(30);
  expect(got.board?.name.length).toBeLessThanOrEqual(100);
  for (const column of got.columns) {
    expect(column.name.length).toBeLessThanOrEqual(100);
    expect(column.max === null || Number.isInteger(column.max)).toBe(true);
  }
});

test('board columns: a board id that is not a plain whole number is not asked for', async () => {
  let asked = 0;
  const tracker = trackerAnswering(() => {
    asked += 1;
    return answer({});
  });
  for (const id of [0, -1, 1.5, Number.NaN, 2 ** 60]) {
    expect(await tracker.boardColumns(id)).toEqual({ board: null, columns: [] });
  }
  expect(asked).toBe(0);
});

test('a refusal from Jira never carries the credential, whatever the answer or the failure says', async () => {
  const echo = `Basic ${Buffer.from(`bot@example.com:${TOKEN}`).toString('base64')} ${TOKEN}`;
  const bodies = [
    () => answer({ errorMessages: [echo] }, 400),
    () => answer(echo, 500),
    () => {
      throw new Error(`connect failed ${echo}`);
    },
  ];
  for (const reply of bodies) {
    const calls = [
      (t: JiraTracker) => t.siteAdmins(),
      (t: JiraTracker) => t.teamValues(),
      (t: JiraTracker) => t.sliceTitles(),
      (t: JiraTracker) => t.boardColumns(),
      (t: JiraTracker) => t.developmentRepos(['CLAIM-1']),
    ];
    for (const call of calls) {
      const error = await call(trackerAnswering(reply)).then(
        () => null,
        (one: unknown) => one,
      );
      if (error === null) continue;
      expect(error).toBeInstanceOf(PortUnavailableError);
      const shown = [
        String(error),
        (error as Error).message,
        String((error as Error).cause),
        JSON.stringify(error),
      ].join('\n');
      expect(shown).not.toContain(TOKEN);
      expect(shown).not.toContain(Buffer.from(`bot@example.com:${TOKEN}`).toString('base64'));
    }
  }
});
