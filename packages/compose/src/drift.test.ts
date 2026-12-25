import { expect, test } from 'vitest';
import { driftFrom } from './status-map.js';

const input = {
  statusMap: ['In Dev', 'Gone'],
  fields: [
    { setting: 'tracker.owningTeamField', id: 'customfield_10001' },
    { setting: 'tracker.flaggedField', id: 'customfield_999' },
  ],
  repos: ['acme/web', 'acme/lost', 'acme/*'],
  mainLine: ['main', 'trunk'],
};

test('values that the sites no longer hold are named, ignoring letter case, and what agrees is not', () => {
  const report = driftFrom(input, {
    statuses: ['in dev', 'Backlog', 'Done'],
    fieldIds: ['customfield_10001'],
    visibleRepos: ['Acme/Web'],
    defaultBranches: ['main'],
  });
  const said = report.items.map((one) => `${one.area}: ${one.message}`);
  expect(said).toEqual([
    'tracker.statusMap: Jira has no status called "Gone".',
    'tracker.statusMap: Jira has 2 statuses with no stage here: Backlog, Done.',
    'tracker.owningTeamField'.replace('owningTeamField', 'flaggedField') +
      ': The site has no field "customfield_999".',
    'sourceControl.repos: The credential cannot see "acme/lost".',
    'operate.mainLine: No listed repo has "trunk" as its default branch.',
  ]);
  expect(report.compared).toHaveLength(4);
});

test('nothing is reported for what could not be read, and a tracker or host of another kind says nothing was compared', () => {
  expect(driftFrom(input, {}).items).toEqual([]);
  expect(driftFrom(input, {}).notes.join(' ')).toContain('Nothing could be compared');
  expect(driftFrom(input, { visibleRepos: [], cut: true }).notes.join(' ')).toContain(
    'more repos than were read',
  );
});
