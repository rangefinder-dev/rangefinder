import { describe, expect, it } from 'vitest';
import type { JiraNames } from './names.js';
import { suggestStatusMap } from './status-map-suggestion.js';

function names(statuses: Record<string, string>): JiraNames {
  return {
    statuses: new Map(Object.entries(statuses)),
    categories: new Map([['1', 'new']]),
    types: new Map(),
    priorities: new Map(),
  };
}

describe('suggestStatusMap', () => {
  it('places a status whose name is a stage, ignoring case, hyphens and spacing', () => {
    const got = suggestStatusMap(
      names({ '1': 'Proposed', '2': 'IN_BUILD', '3': 'in testing', '4': 'Selected' }),
    );
    expect(got.map).toEqual({
      Proposed: 'proposed',
      IN_BUILD: 'in-build',
      'in testing': 'in-testing',
      Selected: 'selected',
    });
    expect(got.unplaced).toEqual([]);
  });

  it('reads the usual Jira names, and leaves a name that says no stage unplaced', () => {
    const got = suggestStatusMap(
      names({ '1': 'To Do', '2': 'In Progress', '3': 'Done', '4': 'Waiting on legal' }),
    );
    expect(got.map).toEqual({ 'To Do': 'ready', 'In Progress': 'in-build', Done: 'closed' });
    expect(got.unplaced).toEqual(['Waiting on legal']);
  });

  it('carries Jira’s category of a status, and never places by category alone', () => {
    const got = suggestStatusMap(names({ '1': 'Parked' }));
    expect(got.statuses).toEqual([{ status: 'Parked', stage: null, category: 'new' }]);
  });
});
