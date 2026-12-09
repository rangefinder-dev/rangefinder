import { sampleData, type TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { releaseRecordsContract } from '@rangefinder-dev/testing';
import { expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraReleaseRecords } from './jira-release-records.js';
import { STAGE_TO_STATUS } from './test-support/fake-jira.js';
import {
  type FakeJiraReleaseRecordsOptions,
  fakeJiraReleaseRecords,
  RELEASE_SITE,
} from './test-support/fake-jira-release-records.js';

const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
);
const RELEASES = {
  issueType: 'Release',
  linkType: 'Release',
  neededByField: 'customfield_10040',
  ownerField: 'customfield_10041',
};
const config = (over: Record<string, unknown> = {}) =>
  JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: RELEASE_SITE,
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap,
    releases: RELEASES,
    ...over,
  });
const credentials = { email: 'bot@example.test', token: 'SECRET-token-value' };
const fakeOptions: FakeJiraReleaseRecordsOptions = {
  neededByField: RELEASES.neededByField,
  ownerField: RELEASES.ownerField,
};

/** The sample's release, and two more, all in the one project a Jira site has here. */
const inProject = (seed: TrackerSeed): TrackerSeed => ({
  ...seed,
  releaseRecords: (seed.releaseRecords ?? []).map((one, i) => ({ ...one, key: `CLAIM-90${i + 1}` })),
});
const base = inProject(sampleData(undefined, { release: true }));
const seed: TrackerSeed = {
  ...base,
  releaseRecords: [
    ...(base.releaseRecords ?? []),
    {
      key: 'CLAIM-910',
      name: 'Empty release',
      url: null,
      outcome: '',
      owner: null,
      neededBy: null,
      sliceKeys: [],
      status: 'Done',
      done: true,
    },
  ],
};

releaseRecordsContract(
  'JiraReleaseRecords',
  async (given, options) => {
    const jira = fakeJiraReleaseRecords(given, fakeOptions);
    const records = new JiraReleaseRecords(
      options.typeSet ? config() : config({ releases: undefined }),
      credentials,
      { fetch: jira.fetch },
    );
    return { records, failNext: () => jira.failNext(), requests: () => jira.calls.length };
  },
  seed,
);

const make = (over: Record<string, unknown> = {}, options: FakeJiraReleaseRecordsOptions = fakeOptions) => {
  const jira = fakeJiraReleaseRecords(seed, options);
  return { jira, records: new JiraReleaseRecords(config(over), credentials, { fetch: jira.fetch }) };
};

test('the whole list is ONE search, and one release is ONE read: the cost is pinned', async () => {
  const { jira, records } = make();
  const list = await records.list();
  expect(list.releases).toHaveLength(2);
  expect(jira.calls).toHaveLength(1);
  expect(jira.calls[0]?.method).toBe('POST');
  expect(jira.calls[0]?.path).toBe('/rest/api/3/search/jql');
  await records.get('CLAIM-901');
  expect(jira.calls).toHaveLength(2);
  expect(jira.calls[1]?.method).toBe('GET');
});

test('the search is for the configured project and type only, with the type quoted, and every request goes to the site with redirects refused', async () => {
  const { jira, records } = make({ releases: { ...RELEASES, issueType: 'Rel"ease' } });
  await records.list().catch(() => undefined);
  // The fake refuses a type it was not built for, so what matters here is the text sent.
  const jql = (jira.calls[0]?.body as { jql: string } | undefined)?.jql;
  expect(jql).toBe(
    'project = "CLAIM" AND issuetype = "Rel\\"ease" AND (statusCategory != Done OR updated >= -90d) ORDER BY key ASC',
  );
  expect(jira.calls.every((call) => call.redirect === 'error')).toBe(true);
});

test('what a release holds is read from the links of the configured type, owner and needed-by from their fields', async () => {
  const { records } = make();
  const first = (await records.list()).releases.find((one) => one.key === 'CLAIM-901');
  expect(first).toMatchObject({
    name: 'Claims pilot',
    owner: 'Priya Nair',
    sliceKeys: ['CLAIM-1', 'CLAIM-2'],
    done: false,
  });
  expect(first?.neededBy).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});

test('a link of another type holds nothing, a slice of another project is passed over, and the link may be named by its wording', async () => {
  const jira = fakeJiraReleaseRecords(seed, fakeOptions);
  const release = jira.issues.find((one) => one.key === 'CLAIM-901');
  const links = release?.fields.issuelinks as Array<Record<string, unknown>>;
  links.push(
    {
      type: { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
      inwardIssue: { key: 'CLAIM-77' },
    },
    {
      type: { name: 'Release', inward: 'is released with', outward: 'releases' },
      outwardIssue: { key: 'OTHER-5' },
    },
  );
  const byName = new JiraReleaseRecords(config(), credentials, { fetch: jira.fetch });
  expect((await byName.list()).releases[0]?.sliceKeys).toEqual(['CLAIM-1', 'CLAIM-2']);
  const byWording = new JiraReleaseRecords(
    config({ releases: { ...RELEASES, linkType: 'Is Released With' } }),
    credentials,
    { fetch: jira.fetch },
  );
  expect((await byWording.list()).releases[0]?.sliceKeys).toEqual(['CLAIM-1', 'CLAIM-2']);
});

test('with no link type set, no slice is known, and the page is told so', async () => {
  const { records } = make({ releases: { issueType: 'Release' } });
  const list = await records.list();
  expect(list.releases.every((one) => one.sliceKeys.length === 0)).toBe(true);
  expect(list.notes.join(' ')).toMatch(/tracker\.releases\.linkType/);
});

test('with the issue type unset, nothing is asked of Jira at all, and it is said plainly', async () => {
  const { jira, records } = make({ releases: { linkType: 'Release' } });
  const list = await records.list();
  expect(list.releases).toEqual([]);
  expect(list.notes).toEqual([
    'No release issue type is set (tracker.releases.issueType), so no release can be read.',
  ]);
  expect(await records.get('CLAIM-901')).toBeNull();
  expect(jira.calls).toHaveLength(0);
});

test('needed-by and owner may be read from labels instead of fields; a label that is no day says none', async () => {
  const jira = fakeJiraReleaseRecords(seed, {});
  const release = jira.issues.find((one) => one.key === 'CLAIM-901');
  if (!release) throw new Error('no release');
  release.fields.labels = ['needed-by:2027-03-01', 'owner:priya', 'other'];
  const second = jira.issues.find((one) => one.key === 'CLAIM-910');
  if (second) second.fields.labels = ['needed-by:soon'];
  const records = new JiraReleaseRecords(
    config({
      releases: {
        issueType: 'Release',
        linkType: 'Release',
        neededByLabelPrefix: 'needed-by:',
        ownerLabelPrefix: 'owner:',
      },
    }),
    credentials,
    { fetch: jira.fetch },
  );
  const [one, two] = (await records.list()).releases;
  expect([one?.neededBy, one?.owner]).toEqual(['2027-03-01', 'priya']);
  expect([two?.neededBy, two?.owner]).toEqual([null, null]);
});

test('more releases than are listed is said as a cut', async () => {
  const many = fakeJiraReleaseRecords(seed, fakeOptions);
  const [first] = many.issues;
  if (!first) throw new Error('no release');
  for (let i = 0; i < 105; i += 1) many.issues.push({ ...first, key: `CLAIM-${2000 + i}` });
  const records = new JiraReleaseRecords(config(), credentials, { fetch: many.fetch });
  const list = await records.list();
  expect(list.releases).toHaveLength(100);
  expect(list.notes.join(' ')).toMatch(/Only 100 releases are listed/);
});

test('an issue of another type that the search returned is not a release, and odd text is bounded', async () => {
  const jira = fakeJiraReleaseRecords(seed, fakeOptions);
  jira.issues.push({
    key: 'CLAIM-950',
    fields: {
      summary: 'not a release',
      issuetype: { name: 'Story' },
      status: { name: 'Open' },
      labels: [],
      issuelinks: [],
    },
  });
  const odd = jira.issues.find((one) => one.key === 'CLAIM-901');
  if (odd) odd.fields.summary = `  A name\u0007 with <b>markup</b>\n${'x'.repeat(400)}`;
  const list = await new JiraReleaseRecords(config(), credentials, { fetch: jira.fetch }).list();
  expect(list.releases.map((one) => one.key)).not.toContain('CLAIM-950');
  const name = list.releases.find((one) => one.key === 'CLAIM-901')?.name ?? '';
  expect(name.length).toBeLessThanOrEqual(255);
  expect(name).not.toMatch(/[\u0000-\u001f]/);
});

test('no failure says anything of the credentials or of what Jira answered', async () => {
  for (const failure of [500, 401, 'network'] as const) {
    const { jira, records } = make();
    jira.failNext(failure);
    const error = await records.list().then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(PortUnavailableError);
    const said = `${String(error)} ${String((error as Error).cause)}`;
    expect(said).not.toContain('SECRET');
    expect(said).not.toContain('secret detail');
  }
});

test('the settings: a release type that is also a slice, a task or a defect type is refused, by name', () => {
  expect(() => config({ releases: { issueType: 'story' } })).toThrow(/tracker\.issueTypes\.slice/);
  expect(() => config({ releases: { issueType: 'Bug' }, defects: {} })).toThrow(
    /tracker\.defects\.issueType/,
  );
  expect(() => config({ deployment: {} })).toThrow(/field or a label prefix/);
  expect(config({ deployment: { field: 'customfield_10050' } }).deployment?.field).toBe('customfield_10050');
  expect(() => config({ releases: { neededByField: 'not a field' } })).toThrow();
  expect(config({ releases: undefined }).releases).toBeUndefined();
});
