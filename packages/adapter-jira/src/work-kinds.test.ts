import { sampleData } from '@rangefinder-dev/adapter-memory';
import { CONTRACT_ACTOR as ACTOR } from '@rangefinder-dev/testing';
import { describe, expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraTracker } from './jira-tracker.js';
import { JiraTrackerWriter } from './jira-tracker-writer.js';
import { fakeJira, STAGE_TO_STATUS, singleProjectSeed, TEAM_FIELD } from './test-support/fake-jira.js';

const statusMap = Object.fromEntries(
  Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
);
const config = (overrides: Record<string, unknown> = {}) =>
  JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap,
    owningTeamField: TEAM_FIELD,
    writes: { enabled: true },
    ...overrides,
  });
/** The day the sample's own dates are read on: fixed, never the real clock. */
const NOW = Date.parse('2026-11-23T09:00:00.000Z');
const credentials = { email: 'bot@example.com', token: 'tok-secret' };

function make(overrides: Record<string, unknown> = {}) {
  // The sample's own spike and enabling work are left out: each test says which ticket is which.
  const seed = singleProjectSeed(sampleData());
  seed.slices = seed.slices.filter((slice) => slice.kind === undefined);
  const jira = fakeJira(seed, { now: () => NOW });
  const tracker = new JiraTracker(config(overrides), credentials, { fetch: jira.fetch, now: () => NOW });
  const writer = new JiraTrackerWriter(config(overrides), credentials, { fetch: jira.fetch });
  const label = (key: string, name: string) => {
    const issue = jira.issue(key);
    if (issue) issue.fields.labels = [...((issue.fields.labels as string[] | undefined) ?? []), name];
  };
  const retype = (key: string, name: string) => {
    const issue = jira.issue(key);
    if (issue) issue.fields.issuetype = { name };
  };
  const kinds = async () =>
    Object.fromEntries(
      (await tracker.listSlices({})).slices.flatMap((slice) => (slice.kind ? [[slice.key, slice.kind]] : [])),
    );
  return { jira, tracker, writer, label, retype, kinds };
}

describe('tracker.workKinds in the config file', () => {
  test('names an issue type or a label for a spike and for enabling work; left out, nothing is recognised', () => {
    expect(config().workKinds).toBeUndefined();
    expect(
      config({ workKinds: { spike: { issueType: 'Spike' }, enabling: { label: 'enabling' } } }).workKinds,
    ).toEqual({ spike: { issueType: 'Spike' }, enabling: { label: 'enabling' } });
  });

  test.each([
    [{ spike: {} }, /an issue type or a label/],
    [{ spike: { issueType: 'Story' } }, /also tracker\.issueTypes\.slice/],
    [{ spike: { issueType: 'sub-task' } }, /also tracker\.issueTypes\.task/],
    [{ enabling: { issueType: 'Epic' } }, /also tracker\.issueTypes\.feature/],
    [{ spike: { issueType: 'Spike' }, enabling: { issueType: 'spike' } }, /cannot be both/],
    [{ spike: { label: 'x' }, enabling: { label: 'X' } }, /cannot be both/],
    [{ spike: { label: 'has space' } }, /label/],
    [{ spike: { issueType: 'Spike', other: 1 } }, /./],
    [{ research: { label: 'x' } }, /./],
  ])('refuses %j', (workKinds, message) => {
    expect(() => config({ workKinds })).toThrow(message);
  });

  test('an issue type that is also the defect type is refused', () => {
    expect(() => config({ defects: {}, workKinds: { spike: { issueType: 'Bug' } } })).toThrow(
      /also tracker\.defects\.issueType/,
    );
  });
});

describe('recognised by a label on a story', () => {
  test('a story carrying the label is listed among the slices as a spike, or as enabling work; every other slice says nothing', async () => {
    const { tracker, label, kinds } = make({
      workKinds: { spike: { label: 'spike' }, enabling: { label: 'Enabling' } },
    });
    label('CLAIM-2', 'Spike');
    label('CLAIM-3', 'enabling');
    expect(await kinds()).toEqual({ 'CLAIM-2': 'spike', 'CLAIM-3': 'enabling' });
    expect((await tracker.getSlice('CLAIM-2'))?.kind).toBe('spike');
    expect(await tracker.getSlice('CLAIM-1')).not.toHaveProperty('kind');
  });

  test('without the setting the same labels mean nothing, and nothing more is asked of Jira', async () => {
    const { label, kinds } = make();
    label('CLAIM-2', 'spike');
    expect(await kinds()).toEqual({});
  });
});

describe('recognised by an issue type', () => {
  const SPIKE = { workKinds: { spike: { issueType: 'Spike' } } };

  test('an issue of the type is listed among the slices, in flight and by its key, and the search names both types', async () => {
    const { jira, tracker, retype, kinds } = make(SPIKE);
    retype('CLAIM-2', 'Spike');
    expect(await kinds()).toEqual({ 'CLAIM-2': 'spike' });
    expect((await tracker.getSlice('CLAIM-2'))?.kind).toBe('spike');
    expect(await tracker.isSlice('CLAIM-2')).toBe(true);
    const searches = jira.calls
      .filter((call) => call.path.startsWith('/rest/api/3/search'))
      .map((call) => String((call.body as { jql?: string } | null)?.jql ?? ''));
    expect(searches.some((jql) => jql.includes('issuetype IN ("Story", "Spike")'))).toBe(true);
  });

  test('without the setting an issue of that type is not a slice, and the search is as it always was', async () => {
    const { jira, tracker, retype } = make();
    retype('CLAIM-2', 'Spike');
    expect((await tracker.listSlices({})).slices.map((slice) => slice.key)).not.toContain('CLAIM-2');
    expect(await tracker.getSlice('CLAIM-2')).toBeNull();
    const searches = jira.calls
      .filter((call) => call.path.startsWith('/rest/api/3/search'))
      .map((call) => String((call.body as { jql?: string } | null)?.jql ?? ''));
    expect(searches.every((jql) => !jql.includes('issuetype IN'))).toBe(true);
  });

  test('a note can be kept on it, as on any slice', async () => {
    const { writer, tracker, retype } = make(SPIKE);
    retype('CLAIM-2', 'Spike');
    expect(
      (await writer.upsertNote('CLAIM-2', { actor: ACTOR, marker: 'gate-log', text: 'one' }))?.created,
    ).toBe(true);
    expect((await tracker.getNote('CLAIM-2', 'gate-log'))?.text).toBe('one');
  });

  test('its history is read, and says what kind of work it is, so a report can count it apart', async () => {
    const { tracker, retype, label } = make({
      workKinds: { spike: { issueType: 'Spike' }, enabling: { label: 'enabling' } },
    });
    retype('CLAIM-2', 'Spike');
    label('CLAIM-3', 'enabling');
    const history = await tracker.stageHistory({}, { since: new Date(NOW - 14 * 24 * 3600_000) });
    const kindOf = Object.fromEntries(history.items.map((item) => [item.key, item.kind]));
    expect([kindOf['CLAIM-2'], kindOf['CLAIM-3'], kindOf['CLAIM-1']]).toEqual(['spike', 'enabling', 'slice']);
  });
});

describe('improvement work, recognised beside the spike and enabling work', () => {
  const improved = async (tracker: JiraTracker) =>
    (await tracker.listSlices({})).slices.flatMap((slice) => (slice.improvement ? [slice.key] : []));

  test('names an issue type or a label; left out, nothing is recognised, and the other kinds still read as they did', () => {
    expect(config({ workKinds: { spike: { label: 'spike' } } }).workKinds).toEqual({
      spike: { label: 'spike' },
    });
    expect(config({ workKinds: { improvement: { label: 'improvement' } } }).workKinds).toEqual({
      improvement: { label: 'improvement' },
    });
    expect(() => config({ workKinds: { improvement: {} } })).toThrow(/an issue type or a label/);
    expect(() => config({ workKinds: { improvement: { issueType: 'Story' } } })).toThrow(
      /also tracker\.issueTypes\.slice/,
    );
  });

  test('a story carrying the label is still a slice, marked as improvement work, and no kind is set on it', async () => {
    const { tracker, label, kinds } = make({ workKinds: { improvement: { label: 'Improvement' } } });
    label('CLAIM-2', 'improvement');
    expect(await improved(tracker)).toEqual(['CLAIM-2']);
    expect((await tracker.getSlice('CLAIM-2'))?.improvement).toBe(true);
    expect((await tracker.getSlice('CLAIM-2'))?.kind).toBeUndefined();
    expect(await kinds()).toEqual({});
    expect(await tracker.getSlice('CLAIM-1')).not.toHaveProperty('improvement');
  });

  test('without the setting the same label means nothing', async () => {
    const { tracker, label } = make();
    label('CLAIM-2', 'improvement');
    expect(await improved(tracker)).toEqual([]);
  });

  test('a spike that is also labelled improvement is both: a spike, and improvement work', async () => {
    const { tracker, label } = make({
      workKinds: { spike: { label: 'spike' }, improvement: { label: 'improvement' } },
    });
    label('CLAIM-2', 'spike');
    label('CLAIM-2', 'improvement');
    const slice = await tracker.getSlice('CLAIM-2');
    expect([slice?.kind, slice?.improvement]).toEqual(['spike', true]);
  });

  test('by issue type, the search names the type, as it does for a spike', async () => {
    const { jira, tracker, retype } = make({ workKinds: { improvement: { issueType: 'Improvement' } } });
    retype('CLAIM-2', 'Improvement');
    expect(await improved(tracker)).toEqual(['CLAIM-2']);
    const searches = jira.calls
      .filter((call) => call.path.startsWith('/rest/api/3/search'))
      .map((call) => String((call.body as { jql?: string } | null)?.jql ?? ''));
    expect(searches.some((jql) => jql.includes('issuetype IN ("Story", "Improvement")'))).toBe(true);
  });
});
