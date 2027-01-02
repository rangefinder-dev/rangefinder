// A test-only file: it imports the app's real config loader, so that the fragment this script prints is
// checked against the real schema. The script itself imports nothing from the app.
import { loadConfigText } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { buildFragment } from './fragment.js';
import { fakeJira } from './test-support/fake-jira.js';
import { BASE, runAgainst } from './test-support/harness.js';

/** The smallest full config that holds the fragment: everything else is what the loader needs. */
const wrap = (fragment: string): string =>
  [
    'modules:',
    '  plan: false',
    '  review: false',
    '  boardSummary: false',
    'identity:',
    '  kind: local',
    '  user:',
    '    id: u',
    '    name: U',
    '    email: u@example.com',
    'defaultTeam: null',
    fragment,
  ].join('\n');

const load = (fragment: string) => loadConfigText(wrap(fragment), 'the fragment');

test('the fragment of a fresh team-managed site loads', async () => {
  const jira = fakeJira();
  const ran = await runAgainst(jira, [...BASE, '--apply', '--config-out', 'rf.yaml']);
  const config = load(ran.files['rf.yaml'] as string);
  expect(config.tracker.kind).toBe('jira');
});

test('the fragment of a fully prepared company-managed site loads, with every setting it found', async () => {
  const jira = fakeJira({
    style: 'classic',
    issueTypes: ['Epic', 'Story', 'Sub-task', 'Bug'],
    statuses: ['Backlog', 'To Do', 'In Progress', 'In QA', 'Ready for Release', 'Released'],
  });
  const args = [...BASE, '--team', 'Platform', '--team', 'Claims', '--apply', '--config-out', 'rf.yaml'];
  await runAgainst(jira, [...args.slice(0, -2), '--config-out', 'first.yaml']);
  // The Release type is on the site and needs a person to add it to the scheme: do that.
  for (const type of jira.state.issueTypes) type.inProject = true;
  const ran = await runAgainst(jira, args);
  const config = load(ran.files['rf.yaml'] as string);
  expect(config.tracker.kind).toBe('jira');
  if (config.tracker.kind !== 'jira') return;
  const owning = jira.state.fields.find((f) => f.name === 'Owning team')?.id;
  const neededBy = jira.state.fields.find((f) => f.name === 'Needed by')?.id;
  expect(config.tracker.owningTeamField).toBe(owning);
  expect(config.tracker.releases).toEqual({
    issueType: 'Release',
    linkType: 'Release contains',
    neededByField: neededBy,
  });
  expect(config.tracker.issueTypes).toEqual({ feature: 'Epic', slice: 'Story', task: 'Sub-task' });
  expect(config.tracker.statusMap).toMatchObject({
    Backlog: 'backlog',
    'To Do': 'backlog',
    'In Progress': 'in-build',
    'In QA': 'in-testing',
    'Ready for Release': 'proved',
    Released: 'released',
  });
});

test('an unusual inward wording on Blocks goes into blockedByLinkName', async () => {
  const jira = fakeJira({ linkTypes: [{ name: 'Blocks', inward: 'is held up by', outward: 'holds up' }] });
  const ran = await runAgainst(jira, [...BASE, '--apply', '--config-out', 'rf.yaml']);
  const config = load(ran.files['rf.yaml'] as string);
  if (config.tracker.kind !== 'jira') throw new Error('not jira');
  expect(config.tracker.blockedByLinkName).toBe('is held up by');
});

test('names that need quoting stay one valid line each', () => {
  const fragment = buildFragment({
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'RF',
    mapping: 'feature-epic',
    issueTypes: { feature: 'Epic: big "ones"', slice: 'Story', task: 'Sub-task' },
    statusMap: [
      ['In: progress # now', 'in-build'],
      ['Done', 'released'],
      ['Line\nbreak\u2028\u0085x\ud800', 'proved'],
    ],
    manual: ['a note\nwith a break and a # hash'],
    dryRun: false,
  });
  const config = load(fragment);
  if (config.tracker.kind !== 'jira') throw new Error('not jira');
  expect(config.tracker.issueTypes?.feature).toBe('Epic: big "ones"');
  expect(Object.keys(config.tracker.statusMap)).toEqual(['In: progress # now', 'Done', 'Linebreakx']);
  expect(fragment.split('\n').filter((l) => l.includes('with a break'))).toHaveLength(1);
});

test('a field id that is not an id is left out and not written', () => {
  const fragment = buildFragment({
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'RF',
    mapping: 'feature-epic',
    issueTypes: {},
    owningTeamField: 'not an id\nowningTeamField: x',
    statusMap: [['Done', 'released']],
    manual: [],
    dryRun: false,
  });
  expect(load(fragment).tracker.kind).toBe('jira');
  expect(fragment).not.toContain('owningTeamField');
});

test('the project key is quoted, and names lose control characters and lone surrogates', () => {
  const fragment = buildFragment({
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'RF',
    mapping: 'feature-epic',
    issueTypes: { slice: 'Sto\u2028ry\u0085' },
    releaseIssueType: 'Rel\ud83dease',
    statusMap: [['Done', 'released']],
    manual: [],
    dryRun: false,
  });
  expect(fragment).toContain('projectKey: "RF"');
  expect(fragment).not.toMatch(/[\u0080-\u009f\u2028\u2029]/);
  const config = load(fragment);
  if (config.tracker.kind !== 'jira') throw new Error('not jira');
  expect(config.tracker.issueTypes?.slice).toBe('Story');
  expect(config.tracker.releases?.issueType).toBe('Release');
});

test('feature-link writes the mapping and the link type, and the config loads', () => {
  const fragment = buildFragment({
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'RF',
    mapping: 'feature-link',
    issueTypes: { feature: 'Epic', slice: 'Story', task: 'Task' },
    statusMap: [['Done', 'released']],
    manual: [],
    dryRun: false,
  });
  expect(fragment).toContain('mapping: feature-link');
  const config = load(fragment);
  if (config.tracker.kind !== 'jira') throw new Error('not jira');
  expect(config.tracker.taskLink).toBe('Relates');
});
