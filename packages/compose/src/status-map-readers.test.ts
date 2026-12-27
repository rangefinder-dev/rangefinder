import { GitHubSourceControl } from '@rangefinder-dev/adapter-github';
import { JiraTracker } from '@rangefinder-dev/adapter-jira';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import {
  checkDriftFrom,
  suggestAdminsFrom,
  suggestBoardLimitsFrom,
  suggestIdentityFrom,
  suggestMainLineFrom,
  suggestPlatformStoriesFrom,
  suggestReposFrom,
  suggestStatusMapFrom,
  suggestTeamIdsFrom,
} from './status-map.js';

/**
 * The readers an admin's Setup page asks of Jira and GitHub. They read and never write, they say nothing
 * where the system is not the kind they read, and they put a failure of one site in words without holding
 * up the other. The adapters have their own tests; these are about what compose makes of what they return.
 */

// An instance of the real class with only the reads under test answered: `instanceof` is what compose checks.
function jira(reads: Record<string, unknown>): JiraTracker {
  return Object.assign(Object.create(JiraTracker.prototype), reads) as JiraTracker;
}
function github(reads: Record<string, unknown>): GitHubSourceControl {
  return Object.assign(Object.create(GitHubSourceControl.prototype), reads) as GitHubSourceControl;
}

const NOT_THE_KIND: Array<[string, unknown]> = [
  ['null', null],
  ['undefined', undefined],
  ['a string', 'jira'],
  ['an empty object', {}],
  ['an object that looks like a tracker', { names: async () => ({}), boardColumns: async () => ({}) }],
  ['a number', 7],
];

describe('a system of another kind is not read', () => {
  test.each(NOT_THE_KIND)('%s gives nothing for every Jira reader', async (_label, value) => {
    expect(await suggestStatusMapFrom(value)).toBeNull();
    expect(await suggestTeamIdsFrom(value)).toBeNull();
    expect(await suggestBoardLimitsFrom(value)).toBeNull();
    expect(await suggestPlatformStoriesFrom(value)).toBeNull();
  });
  test.each(NOT_THE_KIND)('%s gives nothing for every GitHub reader', async (_label, value) => {
    expect(await suggestReposFrom(value)).toBeNull();
    expect(await suggestMainLineFrom(value)).toBeNull();
  });
});

describe('board limits', () => {
  const columns = (list: Array<{ name: string; max: number | null; stage: string | null }>) =>
    jira({ boardColumns: async () => ({ board: { id: 7, name: 'Claims' }, columns: list }) });

  test('a Team board column that exactly one board column comes to takes that column maximum', async () => {
    const got = await suggestBoardLimitsFrom(
      columns([
        { name: 'Doing', max: 4, stage: 'in-build' },
        { name: 'Review', max: 2, stage: 'in-review' },
        { name: 'Waiting', max: null, stage: 'ready' },
      ]),
    );
    expect(got?.limits).toEqual({ 'in-build': 4, 'in-review': 2 });
    expect(got?.notes).toEqual([]);
  });

  test('two columns that come to one stage give no limit for it, and say so', async () => {
    const got = await suggestBoardLimitsFrom(
      columns([
        { name: 'Dev', max: 3, stage: 'in-build' },
        { name: 'Dev 2', max: 5, stage: 'in-build' },
      ]),
    );
    expect(got?.limits).toEqual({});
    expect(got?.notes.join(' ')).toContain('Dev and Dev 2 both come to in-build');
  });

  test('a stage that is not a Team board column never takes a limit', async () => {
    const got = await suggestBoardLimitsFrom(columns([{ name: 'Live', max: 9, stage: 'deployed' }]));
    expect(got?.limits).toEqual({});
  });

  test('a column with a maximum and no stage is named, not guessed at', async () => {
    const got = await suggestBoardLimitsFrom(columns([{ name: 'Parking', max: 6, stage: null }]));
    expect(got?.limits).toEqual({});
    expect(got?.notes.join(' ')).toContain('Parking (6) have a maximum but come to no stage');
  });

  test('a project with no board says so', async () => {
    const got = await suggestBoardLimitsFrom(
      jira({ boardColumns: async () => ({ board: null, columns: [] }) }),
    );
    expect(got?.board).toBeNull();
    expect(got?.notes).toEqual(['No board was found for this project.']);
  });

  test('the board asked for is the board the tracker is asked about', async () => {
    const asked: unknown[] = [];
    await suggestBoardLimitsFrom(
      jira({
        boardColumns: async (id?: number) => {
          asked.push(id);
          return { board: null, columns: [] };
        },
      }),
      42,
    );
    expect(asked).toEqual([42]);
  });
});

describe('admins', () => {
  test('Jira admins with a shown address are listed once, in lower case and in order; hidden ones by name', async () => {
    const got = await suggestAdminsFrom(
      jira({
        siteAdmins: async () => [
          { name: 'Zed', email: 'Zed@Example.com' },
          { name: 'Ann', email: 'ann@example.com' },
          { name: 'Zed again', email: 'zed@example.com' },
          { name: 'Shy', email: null },
          { name: '', email: null },
        ],
      }),
      github({ orgOwners: async () => [{ org: 'acme', logins: ['octo'] }] }),
    );
    expect(got.emails).toEqual(['ann@example.com', 'zed@example.com']);
    expect(got.hidden).toEqual(['Shy', 'Unnamed']);
    expect(got.owners).toEqual([{ org: 'acme', logins: ['octo'] }]);
    expect(got.notes.join(' ')).toContain('GitHub gives logins, not email addresses');
  });

  test('a site that cannot be read says so in the notes and does not stop the other being read', async () => {
    const got = await suggestAdminsFrom(
      jira({
        siteAdmins: async () => {
          throw new Error('answered 403 with a body that holds token-abc123');
        },
      }),
      github({ orgOwners: async () => [{ org: 'acme', logins: ['octo'] }] }),
    );
    expect(got.emails).toEqual([]);
    expect(got.owners).toHaveLength(1);
    expect(got.notes).toContain('Jira did not say who its site admins are.');
    // What the failure said is never repeated.
    expect(JSON.stringify(got)).not.toContain('token-abc123');
  });

  test('a GitHub that cannot be read is named and Jira is still answered', async () => {
    const got = await suggestAdminsFrom(
      jira({ siteAdmins: async () => [{ name: 'Ann', email: 'ann@example.com' }] }),
      github({
        orgOwners: async () => {
          throw new Error('boom');
        },
      }),
    );
    expect(got.emails).toEqual(['ann@example.com']);
    expect(got.notes).toContain('GitHub did not say who its organisation owners are.');
  });

  test('other kinds of tracker and source control are named, not read', async () => {
    const got = await suggestAdminsFrom({}, {});
    expect(got.notes.join(' ')).toContain('The tracker is not Jira');
    expect(got.notes.join(' ')).toContain('Source control is not GitHub');
  });
});

describe('main line', () => {
  test('the branches are distinct, in order, and at most ten', async () => {
    const repos = [
      ...Array.from({ length: 14 }, (_, i) => ({
        repo: `acme/r${i}`,
        branch: `b${String(i).padStart(2, '0')}`,
      })),
      { repo: 'acme/dup', branch: 'b00' },
    ];
    const got = await suggestMainLineFrom(github({ defaultBranches: async () => repos }));
    expect(got?.branches).toHaveLength(10);
    expect(got?.branches[0]).toBe('b00');
    expect(new Set(got?.branches).size).toBe(10);
    expect(got?.repos).toHaveLength(15);
  });
});

describe('team ids', () => {
  test('only teams with an id go into the map', async () => {
    const got = await suggestTeamIdsFrom(
      jira({
        teamValues: async () => [
          { name: 'Alpha', id: 'a-1' },
          { name: 'Text only', id: null },
        ],
      }),
    );
    expect(got?.map).toEqual({ Alpha: 'a-1' });
    expect(got?.teams).toHaveLength(2);
  });
});

describe('identity discovery', () => {
  test('a Cloudflare team name is turned into its addresses without a request', async () => {
    const got = await suggestIdentityFrom({ team: 'acme' });
    expect('found' in got).toBe(true);
  });
  test('neither a team nor an issuer is refused in words', async () => {
    expect(await suggestIdentityFrom({})).toEqual({
      refused: 'Give a Cloudflare team name or an issuer address.',
    });
  });
  test('an issuer that is not an address is refused, not thrown', async () => {
    const got = await suggestIdentityFrom({ issuer: 'file:///etc/passwd' });
    expect('refused' in got).toBe(true);
  });
  test('an issuer on a private address is refused before any request is made', async () => {
    let asked = 0;
    const got = await suggestIdentityFrom({ issuer: 'https://169.254.169.254/' }, {
      fetch: (async () => {
        asked += 1;
        return new Response('{}');
      }) as typeof fetch,
    } as never);
    expect('refused' in got).toBe(true);
    expect(asked).toBe(0);
  });
});

describe('drift against the sites', () => {
  const input = {
    statusMap: ['In Dev'],
    fields: [{ setting: 'tracker.flaggedField', id: 'customfield_9' }],
    repos: ['acme/web'],
    mainLine: ['main'],
  };

  test("an outage says why in the adapter's own words, and a stray error says nothing of itself", async () => {
    const outage = () =>
      new PortUnavailableError(
        'tracker',
        new Error('Jira answered 401, a web page, not data: a sign-in page is in front'),
      );
    const report = await checkDriftFrom(
      input,
      jira({
        names: async () => {
          throw outage();
        },
        fieldList: async () => {
          throw new TypeError('secret-token-in-a-stray-message');
        },
      }),
      github({}),
    );
    expect(report.notes).toContain(
      'Jira did not say what its statuses are (Jira answered 401, a web page, not data: a sign-in page is in front).',
    );
    expect(report.notes).toContain('Jira did not say what its fields are.');
    expect(JSON.stringify(report)).not.toContain('secret-token');
  });

  test('what each site cannot say is a note, and the other site is still compared', async () => {
    const report = await checkDriftFrom(
      input,
      jira({
        names: async () => {
          throw new Error('down');
        },
        fieldList: async () => {
          throw new Error('down');
        },
      }),
      github({
        suggestRepos: async () => ({ repos: ['acme/other'], cut: false }),
        defaultBranches: async () => [{ repo: 'acme/web', branch: 'trunk' }],
      }),
    );
    expect(report.notes).toEqual(
      expect.arrayContaining([
        'Jira did not say what its statuses are.',
        'Jira did not say what its fields are.',
      ]),
    );
    const said = report.items.map((one) => one.area);
    expect(said).toContain('sourceControl.repos');
    expect(said).toContain('operate.mainLine');
  });

  test('a field list that is not a list is read as holding no field', async () => {
    const report = await checkDriftFrom(
      input,
      jira({
        names: async () => ({ statuses: ['In Dev'], statusCategories: new Map() }),
        fieldList: async () => ({ not: 'a list' }),
      }),
      null,
    );
    expect(report.items.map((one) => one.message).join(' ')).toContain('customfield_9');
  });

  test('entries of a field list that have no string id are ignored, not trusted', async () => {
    const report = await checkDriftFrom(
      input,
      jira({
        names: async () => ({ statuses: ['In Dev'], statusCategories: new Map() }),
        fieldList: async () => [null, 7, { id: 5 }, { id: 'customfield_9' }],
      }),
      null,
    );
    expect(report.items.map((one) => one.message).join(' ')).not.toContain('customfield_9');
  });
});
