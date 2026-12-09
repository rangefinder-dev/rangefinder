import { sampleData } from '@rangefinder-dev/adapter-memory';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { releasesContract } from '@rangefinder-dev/testing';
import { expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraReleases } from './jira-releases.js';
import { STAGE_TO_STATUS } from './test-support/fake-jira.js';
import {
  type FakeJiraReleasesOptions,
  fakeJiraReleases,
  SITE,
  singleProjectReleaseSeed,
} from './test-support/fake-jira-releases.js';

const NOW = () => Date.parse('2026-11-23T00:00:00.000Z');
const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
);
const config = (over: Record<string, unknown> = {}) =>
  JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: SITE,
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap,
    defects: {},
    ...over,
  });
const credentials = { email: 'bot@example.test', token: 'SECRET-token-value' };
const seed = singleProjectReleaseSeed(sampleData(undefined, { release: true }));

function make(options: FakeJiraReleasesOptions = {}, over: Record<string, unknown> = {}, darkLabel = 'dark') {
  const jira = fakeJiraReleases(seed, { ...options, darkLabel });
  const releases = new JiraReleases(config(over), credentials, { fetch: jira.fetch, now: NOW, darkLabel });
  return { jira, releases };
}

releasesContract(
  'JiraReleases',
  async (given, options) => {
    const jira = fakeJiraReleases(given, { darkLabel: options.darkLabel });
    const releases = new JiraReleases(config(), credentials, { fetch: jira.fetch, ...options });
    return { releases, failNext: () => jira.failNext(), requests: () => jira.calls.length };
  },
  seed,
  NOW,
);

const open = seed.releases?.versions.find((version) => !version.released)?.id ?? '';

test('every request goes to the configured site, with the credentials, a timeout, and redirects refused', async () => {
  const { jira, releases } = make();
  await releases.listVersions();
  await releases.listTickets(open);
  await releases.darkAmong(seed.releases?.dark ?? []);
  expect(jira.calls.length).toBeGreaterThan(3);
  for (const call of jira.calls) {
    expect(call.redirect).toBe('error');
    expect(call.headers.authorization).toBe(
      `Basic ${Buffer.from('bot@example.test:SECRET-token-value').toString('base64')}`,
    );
    expect(['GET', 'POST']).toContain(call.method);
  }
  // It reads, and nothing else: no request that could change a version or a ticket.
  expect(
    jira.calls
      .filter((call) => call.method === 'POST')
      .every((call) => call.path === '/rest/api/3/search/jql'),
  ).toBe(true);
});

test("the searches are for the configured project only, by the release's id, and the label is quoted", async () => {
  const { jira, releases } = make({}, {}, 'da"rk');
  await releases.listTickets(open);
  await releases.darkAmong(['CLAIM-1', 'OTHER-5', 'claim-2']);
  const jql = jira.calls
    .filter((call) => call.method === 'POST')
    .map((call) => (call.body as { jql: string }).jql);
  expect(jql[0]).toBe(`project = "CLAIM" AND fixVersion = ${open} ORDER BY key ASC`);
  // A key of another project is never asked about; the label cannot end its own quotes.
  expect(jql.at(-1)).toBe('project = "CLAIM" AND key IN (CLAIM-1, CLAIM-2) AND labels = "da\\"rk"');
});

test("a release of another project is not there: it is looked for among this project's releases first", async () => {
  const { jira, releases } = make({ foreignVersionIds: ['99999'] });
  expect(await releases.listTickets('99999')).toBeNull();
  expect(jira.calls.every((call) => call.method === 'GET')).toBe(true);
});

test('an archived release is left out, and odd shapes from Jira do not fail the list', async () => {
  const { releases } = make({
    pageSize: 50,
    extraVersions: [
      { id: '20001', name: 'Old and archived', released: false, archived: true },
      {
        id: '20002',
        name: `  A name\u0007 with <b>markup</b>\n${'x'.repeat(400)}`,
        released: false,
        description: 'd'.repeat(5000),
      },
      { id: 'not a number', name: 'Bad id', released: false },
      { id: '20003', name: 'Bad date', released: true, releaseDate: 'yesterday' },
      { name: 'No id at all' },
      'not an object',
    ],
  });
  const { versions } = await releases.listVersions();
  const names = versions.map((version) => version.name);
  expect(names).not.toContain('Old and archived');
  expect(names).not.toContain('Bad id');
  // Released with no day anyone can read: not "lately", so not listed.
  expect(names).not.toContain('Bad date');
  const odd = versions.find((version) => version.id === '20002');
  expect(odd?.name.length).toBeLessThanOrEqual(255);
  expect(odd?.name).not.toMatch(/[\u0000-\u001f]/);
  expect(odd?.description.length).toBeLessThanOrEqual(2000);
});

test('more tickets than are read is said as a cut, never passed over in silence', async () => {
  const many = structuredClone(seed);
  const id = open;
  const extra = many.slices[0];
  if (!extra || !many.releases) throw new Error('no slice');
  for (let i = 0; i < 230; i += 1) {
    many.slices.push({ ...extra, key: `CLAIM-${5000 + i}` });
    many.releases.tickets[id]?.push(`CLAIM-${5000 + i}`);
  }
  const jira = fakeJiraReleases(many, { pageSize: 100 });
  const releases = new JiraReleases(config(), credentials, {
    fetch: jira.fetch,
    now: NOW,
    darkLabel: 'dark',
  });
  const list = await releases.listTickets(id);
  expect(list?.tickets).toHaveLength(200);
  expect(list?.cut).toBe(true);
});

test('a status that is not mapped has no stage; a type that is none of ours is other', async () => {
  const jira = fakeJiraReleases(seed, { pageSize: 100 });
  const first = jira.issues.find((issue) => seed.releases?.tickets[open]?.includes(issue.key));
  if (!first) throw new Error('no issue');
  first.fields.status = { name: 'Somewhere odd' };
  first.fields.issuetype = { name: 'Spike' };
  const releases = new JiraReleases(config(), credentials, {
    fetch: jira.fetch,
    now: NOW,
    darkLabel: 'dark',
  });
  const ticket = (await releases.listTickets(open))?.tickets.find((one) => one.key === first.key);
  expect(ticket).toMatchObject({ kind: 'other', stage: null });
});

test('no failure says anything of the credentials or of what Jira answered', async () => {
  for (const failure of [500, 401, 'network', 'redirect'] as const) {
    const { jira, releases } = make();
    jira.failNext(failure);
    const error = await releases.listVersions().then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(PortUnavailableError);
    const said = `${String(error)} ${String((error as Error).cause)}`;
    expect(said).not.toContain('SECRET');
    expect(said).not.toContain('secret detail');
    expect(said).not.toContain(Buffer.from('bot@example.test:SECRET-token-value').toString('base64'));
  }
});

test('where tracker.deployment names a label prefix, a ticket names its deployment beside its fix version; with none set, no ticket does', async () => {
  const withPrefix = make({}, { deployment: { labelPrefix: 'deploy-' } }, 'deploy-2026.11');
  const named = (await withPrefix.releases.listTickets(open))?.tickets.filter((one) => one.deployment);
  expect(named?.length).toBeGreaterThan(0);
  expect(named?.every((one) => one.deployment === '2026.11')).toBe(true);
  const without = make({}, {}, 'deploy-2026.11');
  const plain = (await without.releases.listTickets(open))?.tickets ?? [];
  expect(plain.every((one) => one.deployment === undefined)).toBe(true);
});
