import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { refreshEverything } from './cache';
import { SettingsPage } from './SettingsPage';
import { jsonResponse, mockFetch } from './test/fixtures';

const MARKER = 'MARKER-s3cret-7f3a9c';
const ada = { name: 'Ada Admin', email: 'ada@example.com' };

const setting = (over: Record<string, unknown>) => ({
  label: 'A setting',
  description: 'What it does.',
  source: 'file',
  by: null,
  at: null,
  applies: true,
  whyNot: null,
  ...over,
});
const limits = { ready: 6, 'in-build': 4, 'in-review': null, handover: null, 'in-testing': 3 };
const settings = (
  over: Record<string, unknown> = {},
  each: Record<string, Record<string, unknown>> = {},
) => ({
  admin: true,
  demo: false,
  store: { configured: true, problem: null },
  problems: [],
  settings: [
    setting({
      key: 'board.limits',
      label: 'Work-in-progress limits',
      description: 'The most work each column of the Team board may hold; empty means no limit.',
      hint: { kind: 'number-map', keys: Object.keys(limits), min: 1, max: 1000, nullable: true },
      value: limits,
      fileValue: limits,
      ...each['board.limits'],
    }),
    setting({
      key: 'board.releasedWithinDays',
      label: 'Days a released slice stays listed',
      description: 'How long a released slice stays on the Upstream and Release boards.',
      hint: { kind: 'number', min: 1, max: 90, nullable: false },
      value: 14,
      fileValue: 14,
      ...each['board.releasedWithinDays'],
    }),
    setting({
      key: 'board.upstreamLimit',
      label: 'Limit on slices in delivery',
      description: 'The most slices that may be in delivery at once; empty means no limit.',
      hint: { kind: 'number', min: 1, max: 1000, nullable: true },
      value: null,
      fileValue: null,
      ...each['board.upstreamLimit'],
    }),
    setting({
      key: 'tracker.defects.urgentPriorities',
      label: 'Priorities that make a defect urgent',
      description: 'The priority names that mean "fix first".',
      hint: { kind: 'text-list', maxItems: 10, maxLength: 100 },
      value: ['Highest', 'High'],
      fileValue: ['Highest', 'High'],
      ...each['tracker.defects.urgentPriorities'],
    }),
    setting({
      key: 'tracker.stageLabels',
      label: 'Labels that say a stage',
      description: 'A Jira label for each upstream stage the workflow has no status for.',
      hint: { kind: 'text-map', keys: ['proposed', 'being-sliced', 'sliced', 'committed', 'closed'] },
      value: { committed: 'rf-committed' },
      fileValue: { committed: 'rf-committed' },
      ...each['tracker.stageLabels'],
    }),
  ],
  ...over,
});

interface Sent {
  method: string;
  url: string;
  body: unknown;
  contentType: string | null;
}

/** Answers GETs from `reads` (by path) and everything else from `write`, and remembers what was sent. */
function start(
  reads: Record<string, unknown>,
  write: (sent: Sent) => Response = () => jsonResponse(200, settings()),
) {
  const sent: Sent[] = [];
  const asked: string[] = [];
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (method === 'GET') {
      asked.push(url);
      const body = reads[url];
      return body === undefined ? jsonResponse(404, { error: 'not_found' }) : jsonResponse(200, body);
    }
    const one: Sent = {
      method,
      url,
      body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
      contentType: new Headers(init?.headers).get('content-type'),
    };
    sent.push(one);
    return write(one);
  });
  render(
    <MemoryRouter initialEntries={['/settings']}>
      <SettingsPage />
    </MemoryRouter>,
  );
  return { sent, asked, reads };
}
const adminReads = (over: Record<string, unknown> = {}) => ({
  '/api/settings': settings(),
  '/api/secrets': { secrets: [] },
  '/api/audit': { entries: [] },
  ...over,
});
const sectionOf = async (name: string) => {
  const found = await screen.findByRole('region', { name });
  // Secrets is folded until asked for; these tests work with what is inside it.
  if (name === 'Secrets') for (const fold of found.querySelectorAll('details')) fold.open = true;
  return found;
};

/** The buttons that do something: a setting's own open-and-fold button is not one of them. */
const actionButtons = (root: { queryAllByRole: (role: 'button') => HTMLElement[] }) =>
  root.queryAllByRole('button').filter((button) => !button.hasAttribute('aria-expanded'));

describe('the settings page, for everyone', () => {
  it('points an admin, and nobody else, to the setup check', async () => {
    start(adminReads());
    expect(await screen.findByRole('link', { name: 'Setup check' })).toHaveAttribute('href', '/check');
  });

  it('points an admin to the first-run checklist, and keeps its put-away flag out of the list of settings', async () => {
    const flag = setting({
      key: 'onboarding.dismissed',
      label: 'First-run checklist put away',
      hint: { kind: 'flag' },
      value: false,
      fileValue: false,
    });
    const base = settings();
    start(adminReads({ '/api/settings': { ...base, settings: [...base.settings, flag] } }));
    expect(await screen.findByRole('link', { name: 'first-run checklist' })).toHaveAttribute(
      'href',
      '/first-run',
    );
    await sectionOf('Work-in-progress limits');
    expect(screen.queryByRole('region', { name: 'First-run checklist put away' })).toBeNull();
  });

  it('shows no first-run checklist link to someone who is not an admin', async () => {
    start({ '/api/settings': settings({ admin: false }) });
    await sectionOf('Work-in-progress limits');
    expect(screen.queryByRole('link', { name: 'first-run checklist' })).toBeNull();
  });

  it('shows no setup check link to someone who is not an admin', async () => {
    start({ '/api/settings': settings({ admin: false }) });
    await sectionOf('Work-in-progress limits');
    expect(screen.queryByRole('link', { name: 'Setup check' })).toBeNull();
  });

  it('offers the settings in use as a YAML download, for anyone', async () => {
    start({ '/api/settings': settings({ admin: false }) });
    const link = await screen.findByRole('link', { name: 'Download the settings in use as YAML' });
    expect(link).toHaveAttribute('href', '/api/settings/export');
    expect(link).toHaveAttribute('download', 'rangefinder-settings.yaml');
  });

  it("says which limits are the book's suggestions and not the config file's", async () => {
    start({
      '/api/settings': settings({ admin: false }, { 'board.limits': { suggested: ['ready', 'in-testing'] } }),
    });
    const wip = await sectionOf('Work-in-progress limits');
    expect(
      within(wip).getByText(
        'Planning and In testing: suggested by the book, in use because no limit is set for them. The rest: from the config file.',
      ),
    ).toBeVisible();
    expect(within(wip).queryByText('From the config file.')).toBeNull();
    // A setting with nothing suggested says where it came from as before.
    const upstream = await sectionOf('Limit on slices in delivery');
    expect(within(upstream).getByText('From the config file.')).toBeVisible();
  });

  it('with one suggested limit, says it of the one', async () => {
    start({ '/api/settings': settings({ admin: false }, { 'board.limits': { suggested: ['in-build'] } }) });
    const wip = await sectionOf('Work-in-progress limits');
    expect(
      within(wip).getByText(
        'In build: suggested by the book, in use because no limit is set for it. The rest: from the config file.',
      ),
    ).toBeVisible();
  });

  it('shows each setting with its label, what it does, its value and where the value came from', async () => {
    start({
      '/api/settings': settings(
        { admin: false },
        {
          'board.releasedWithinDays': {
            value: 30,
            source: 'app',
            by: ada,
            at: '2026-11-20T03:04:05.000Z',
          },
        },
      ),
    });
    const days = await sectionOf('Days a released slice stays listed');
    expect(within(days).getByText(/How long a released slice stays/)).toBeVisible();
    expect(within(days).getByText('30')).toBeVisible();
    expect(within(days).getByText(/Changed in the app by Ada Admin on 2026-11-20/)).toBeVisible();
    const upstream = await sectionOf('Limit on slices in delivery');
    expect(within(upstream).getByText('No limit')).toBeVisible();
    expect(within(upstream).getByText('From the config file.')).toBeVisible();
    const wip = await sectionOf('Work-in-progress limits');
    expect(within(wip).getByText('In build')).toBeVisible();
    const urgent = await sectionOf('Priorities that make a defect urgent');
    expect(within(urgent).getByText('Highest, High')).toBeVisible();
    expect(document.title).toBe('Settings - Rangefinder');
  });

  it("gives a person who is not an admin nothing to edit, and asks for nothing that is the admins' alone", async () => {
    const { asked } = start({ '/api/settings': settings({ admin: false }) });
    await sectionOf('Limit on slices in delivery');
    expect(screen.getByText(/Only an admin can change them/)).toBeVisible();
    expect(actionButtons(screen)).toHaveLength(0);
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Secrets' })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Changes' })).not.toBeInTheDocument();
    expect(asked).toEqual(['/api/settings']);
  });

  it('says how to turn the store on when there is none, and offers nothing to edit', async () => {
    start(adminReads({ '/api/settings': settings({ store: { configured: false, problem: null } }) }));
    expect(await screen.findByText(/No store is configured/)).toBeVisible();
    expect(screen.getByText(/docs\/settings\.md/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /Save/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Secrets' })).not.toBeInTheDocument();
  });

  it('says so when the store cannot be read, and when a stored value no longer fits', async () => {
    start(
      adminReads({
        '/api/settings': settings({
          store: {
            configured: true,
            problem: "The store could not be read, so the config file's values are in use until it can be.",
          },
          problems: [{ key: 'tracker.stageLabels', message: 'no longer fits the setting' }],
        }),
      }),
    );
    expect(await screen.findByText(/The store could not be read/)).toBeVisible();
    expect(screen.getByText(/tracker\.stageLabels no longer fits the setting/)).toBeVisible();
  });

  it('says why a setting does not apply here, and offers no form for it', async () => {
    start(
      adminReads({
        '/api/settings': settings(
          {},
          {
            'tracker.stageLabels': {
              applies: false,
              value: null,
              fileValue: null,
              whyNot: 'It is a setting of the Jira tracker, and the tracker here is not Jira.',
            },
          },
        ),
      }),
    );
    const labels = await sectionOf('Labels that say a stage');
    expect(within(labels).getByText(/the tracker here is not Jira/)).toBeVisible();
    expect(actionButtons(within(labels))).toHaveLength(0);
  });

  it('shows what a setting holds as text, whatever it holds', async () => {
    start({
      '/api/settings': settings(
        { admin: false },
        { 'tracker.defects.urgentPriorities': { value: ['<img src=x onerror=alert(1)>'] } },
      ),
    });
    const urgent = await sectionOf('Priorities that make a defect urgent');
    expect(within(urgent).getByText('<img src=x onerror=alert(1)>')).toBeVisible();
    expect(document.querySelector('img')).toBeNull();
  });

  it('says what went wrong when the settings cannot be loaded, with a way to try again', async () => {
    mockFetch(new TypeError('Failed to fetch'));
    render(
      <MemoryRouter>
        <SettingsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Rangefinder could not be reached')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeVisible();
  });
});

describe('the settings page, for an admin', () => {
  it('saves a number, sent as JSON, and says it was saved without moving the keyboard', async () => {
    const user = userEvent.setup();
    const { sent } = start(adminReads(), () =>
      jsonResponse(
        200,
        settings(
          {},
          {
            'board.releasedWithinDays': { value: 30, source: 'app', by: ada, at: '2026-11-24T01:00:00.000Z' },
          },
        ),
      ),
    );
    const days = await sectionOf('Days a released slice stays listed');
    const box = within(days).getByRole('spinbutton', { name: 'Days a released slice stays listed' });
    expect(box).toHaveValue(14);
    await user.clear(box);
    await user.type(box, '30');
    const save = within(days).getByRole('button', { name: 'Save' });
    await user.click(save);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      method: 'PUT',
      url: '/api/settings/board.releasedWithinDays',
      body: { value: 30 },
      contentType: 'application/json',
    });
    expect(await within(days).findByText(/Changed in the app by Ada Admin/)).toBeVisible();
    const status = within(days).getByRole('status');
    expect(status).toHaveTextContent('Saved.');
    expect(within(status).queryByRole('button')).not.toBeInTheDocument();
    expect(save).toHaveFocus();
  });

  it('turns the signing of notes on and off with a plain On or Off, and sends true or false', async () => {
    const user = userEvent.setup();
    const signing = setting({
      key: 'tracker.noteSigning.enabled',
      label: 'Sign the notes Rangefinder writes',
      hint: { kind: 'flag' },
      value: false,
      fileValue: false,
    });
    const base = settings();
    const { sent } = start(
      adminReads({ '/api/settings': { ...base, settings: [...base.settings, signing] } }),
      () =>
        jsonResponse(200, {
          ...base,
          settings: [
            ...base.settings,
            { ...signing, value: true, source: 'app', by: ada, at: '2026-11-24T01:00:00.000Z' },
          ],
        }),
    );
    const section = await sectionOf('Sign the notes Rangefinder writes');
    const box = within(section).getByRole('combobox', { name: 'Sign the notes Rangefinder writes' });
    expect(box).toHaveValue('off');
    await user.selectOptions(box, 'on');
    await user.click(within(section).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      method: 'PUT',
      url: '/api/settings/tracker.noteSigning.enabled',
      body: { value: true },
      contentType: 'application/json',
    });
    expect(await within(section).findByText(/Changed in the app by Ada Admin/)).toBeVisible();
  });

  it('sends an empty box of a limit that may be lifted as no limit', async () => {
    const user = userEvent.setup();
    const { sent } = start(
      adminReads({ '/api/settings': settings({}, { 'board.upstreamLimit': { value: 5 } }) }),
    );
    const upstream = await sectionOf('Limit on slices in delivery');
    const box = within(upstream).getByRole('spinbutton');
    expect(within(upstream).getByText(/Leave empty for no limit/)).toBeVisible();
    await user.clear(box);
    await user.click(within(upstream).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ value: null });
  });

  it('edits the limit of each column in a box of its own', async () => {
    const user = userEvent.setup();
    const { sent } = start(adminReads());
    const wip = await sectionOf('Work-in-progress limits');
    const group = within(wip).getByRole('group', { name: 'Work-in-progress limits' });
    const ready = within(group).getByRole('spinbutton', { name: 'Planning' });
    const review = within(group).getByRole('spinbutton', { name: 'In review' });
    expect(ready).toHaveValue(6);
    expect(review).toHaveValue(null);
    await user.clear(ready);
    await user.type(review, '2');
    await user.click(within(wip).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      url: '/api/settings/board.limits',
      body: { value: { ready: null, 'in-build': 4, 'in-review': 2, handover: null, 'in-testing': 3 } },
    });
  });

  it('edits a list of text one line at a time', async () => {
    const user = userEvent.setup();
    const { sent } = start(adminReads());
    const urgent = await sectionOf('Priorities that make a defect urgent');
    const box = within(urgent).getByRole('textbox', { name: /Priorities that make a defect urgent/ });
    expect(box).toHaveValue('Highest\nHigh');
    await user.clear(box);
    await user.type(box, 'Blocker\n\n  Critical  \n');
    await user.click(within(urgent).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ value: ['Blocker', 'Critical'] });
  });

  it('edits a map of text, leaving out what is left empty', async () => {
    const user = userEvent.setup();
    const { sent } = start(adminReads());
    const labels = await sectionOf('Labels that say a stage');
    const group = within(labels).getByRole('group', { name: 'Labels that say a stage' });
    expect(within(group).getByRole('textbox', { name: 'Committed' })).toHaveValue('rf-committed');
    await user.clear(within(group).getByRole('textbox', { name: 'Committed' }));
    await user.type(within(group).getByRole('textbox', { name: 'Selected' }), 'rf-shaping');
    await user.click(within(labels).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ value: { 'being-sliced': 'rf-shaping' } });
  });

  it('edits the status map a row at a time, and fills it from Jira without saving', async () => {
    const user = userEvent.setup();
    const stages = ['backlog', 'proposed', 'selected', 'in-build', 'ready', 'closed'];
    const map = setting({
      key: 'tracker.statusMap',
      label: 'Jira statuses and their stages',
      description: 'Which stage each Jira status is.',
      hint: { kind: 'status-map', stages },
      value: { 'To Do': 'ready' },
      fileValue: { 'To Do': 'ready' },
    });
    const base = settings();
    const { sent } = start(
      adminReads({
        '/api/settings': { ...base, settings: [...base.settings, map] },
        '/api/settings/suggest/status-map': {
          statuses: [],
          map: { 'To Do': 'ready', 'In Progress': 'in-build' },
          unplaced: ['Parked'],
        },
      }),
    );
    const section = await sectionOf('Jira statuses and their stages');
    expect(within(section).getByRole('textbox', { name: 'Jira status' })).toHaveValue('To Do');
    await user.click(within(section).getByRole('button', { name: 'Suggest from Jira' }));
    expect(await within(section).findAllByRole('textbox', { name: 'Jira status' })).toHaveLength(2);
    expect(
      await within(section).findByText(/Not placed, because their names say no stage: Parked/),
    ).toBeVisible();
    // Filling it in saves nothing.
    expect(sent).toEqual([]);
    await user.click(within(section).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ value: { 'To Do': 'ready', 'In Progress': 'in-build' } });
  });

  it('fills a field id from Jira only where one field fits, and otherwise names the candidates', async () => {
    const user = userEvent.setup();
    const field = (key: string, label: string, role: string) =>
      setting({
        key,
        label,
        description: 'A field.',
        hint: { kind: 'field-id', role },
        value: null,
        fileValue: null,
      });
    const base = settings();
    const { sent } = start(
      adminReads({
        '/api/settings': {
          ...base,
          settings: [
            ...base.settings,
            field('tracker.owningTeamField', 'Field that holds the owning team', 'owningTeam'),
            field('tracker.flaggedField', 'Field that says a ticket is flagged', 'flagged'),
          ],
        },
        '/api/settings/suggest/fields': {
          owningTeam: [
            { id: 'customfield_1', name: 'Team' },
            { id: 'customfield_2', name: 'Owning team' },
          ],
          flagged: [{ id: 'customfield_10021', name: 'Flagged' }],
          sliceOwner: [],
        },
      }),
    );
    const flagged = await sectionOf('Field that says a ticket is flagged');
    await user.click(within(flagged).getByRole('button', { name: 'Suggest from Jira' }));
    await waitFor(() =>
      expect(
        within(flagged).getByRole('textbox', { name: /Field that says a ticket is flagged/ }),
      ).toHaveValue('customfield_10021'),
    );
    const team = await sectionOf('Field that holds the owning team');
    await user.click(within(team).getByRole('button', { name: 'Suggest from Jira' }));
    expect(await within(team).findByText(/More than one field fits, so none is chosen/)).toBeVisible();
    expect(within(team).getByRole('textbox', { name: /Field that holds the owning team/ })).toHaveValue('');
    expect(sent).toEqual([]);
  });

  it('edits the measures a first diagnosis reads a row at a time, and refuses a name used twice', async () => {
    const user = userEvent.setup();
    const held = [
      {
        name: 'checkout-errors',
        label: 'Checkout error rate',
        query: 'sum(rate(errors[5m]))',
        unit: '%',
        mode: 'range',
      },
    ];
    const measures = setting({
      key: 'observability.queries',
      label: 'Measures read around an incident',
      description: 'The queries.',
      hint: { kind: 'measures', maxItems: 12, maxQueryLength: 500 },
      value: held,
      fileValue: held,
    });
    const base = settings();
    const { sent } = start(
      adminReads({ '/api/settings': { ...base, settings: [...base.settings, measures] } }),
    );
    const section = await sectionOf('Measures read around an incident');
    expect(within(section).getByRole('textbox', { name: 'Name' })).toHaveValue('checkout-errors');
    await user.click(within(section).getByRole('button', { name: 'Add a measure' }));
    const names = within(section).getAllByRole('textbox', { name: 'Name' });
    await user.type(names[1] as HTMLElement, 'checkout-errors');
    await user.type(
      within(section).getAllByRole('textbox', { name: 'Words for it' })[1] as HTMLElement,
      'Again',
    );
    await user.type(within(section).getAllByRole('textbox', { name: 'Query' })[1] as HTMLElement, 'up');
    await user.click(within(section).getByRole('button', { name: 'Save' }));
    expect(await within(section).findByText('This name is on another row.')).toBeVisible();
    expect(sent).toEqual([]);
    await user.clear(names[1] as HTMLElement);
    await user.type(names[1] as HTMLElement, 'up-now');
    await user.selectOptions(
      within(section).getAllByRole('combobox', { name: 'Read as' })[1] as HTMLElement,
      'instant',
    );
    await user.click(within(section).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({
      value: [...held, { name: 'up-now', label: 'Again', query: 'up', unit: null, mode: 'instant' }],
    });
  });

  it('edits Jira team ids a row at a time, and fills them from recent tickets without saving', async () => {
    const user = userEvent.setup();
    const ids = setting({
      key: 'tracker.teamIds',
      label: 'Jira team ids',
      description: 'Each team and its Jira id.',
      hint: { kind: 'team-ids' },
      value: { Payments: 'p-1' },
      fileValue: { Payments: 'p-1' },
    });
    const base = settings();
    const { sent } = start(
      adminReads({
        '/api/settings': { ...base, settings: [...base.settings, ids] },
        '/api/settings/suggest/team-ids': {
          teams: [
            { name: 'Payments', id: 'p-1' },
            { name: 'Platform', id: 'pl-2' },
            { name: 'Growth', id: null },
          ],
          map: { Payments: 'p-1', Platform: 'pl-2' },
        },
      }),
    );
    const section = await sectionOf('Jira team ids');
    expect(within(section).getByRole('textbox', { name: 'Team name' })).toHaveValue('Payments');
    await user.click(within(section).getByRole('button', { name: 'Suggest from Jira' }));
    expect(await within(section).findAllByRole('textbox', { name: 'Team name' })).toHaveLength(2);
    expect(await within(section).findByText(/carried no id.*Growth/)).toBeVisible();
    expect(sent).toEqual([]);
    await user.click(within(section).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ value: { Payments: 'p-1', Platform: 'pl-2' } });
  });

  it('adds the repos GitHub shows to the list without removing any, and saves nothing until asked', async () => {
    const user = userEvent.setup();
    const repos = setting({
      key: 'sourceControl.repos',
      label: 'GitHub repos',
      description: 'The repos.',
      hint: { kind: 'repo-list', maxItems: 500, maxLength: 200 },
      value: ['acme/web'],
      fileValue: ['acme/web'],
    });
    const base = settings();
    const { sent } = start(
      adminReads({
        '/api/settings': { ...base, settings: [...base.settings, repos] },
        '/api/settings/suggest/repos': { repos: ['acme/api', 'acme/web'], cut: false },
      }),
    );
    const section = await sectionOf('GitHub repos');
    await user.click(within(section).getByRole('button', { name: 'Suggest from GitHub' }));
    await waitFor(() =>
      expect(within(section).getByRole('textbox', { name: /GitHub repos/ })).toHaveValue(
        'acme/web\nacme/api',
      ),
    );
    expect(sent).toEqual([]);
    await user.click(within(section).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ value: ['acme/web', 'acme/api'] });
  });

  it('lists the slices with no repo link, with what was cut, when asked', async () => {
    const user = userEvent.setup();
    start(
      adminReads({
        '/api/settings/unlinked-slices': {
          checked: 30,
          unlinked: [{ key: 'RAN-5', title: 'Lonely slice' }],
          notes: ['41 slices are in delivery; only the first 30 were checked.'],
        },
      }),
    );
    await screen.findByRole('heading', { name: 'Slices with no repo link' });
    await user.click(screen.getByRole('button', { name: 'Check the slices' }));
    expect(await screen.findByText('1 of 30 slices checked have no repo link.')).toBeVisible();
    expect(screen.getByText(/only the first 30 were checked/)).toBeVisible();
    expect(screen.getByRole('link', { name: 'RAN-5' })).toBeVisible();
  });

  it('fills the main line from the default branches, and saves nothing until asked', async () => {
    const user = userEvent.setup();
    const line = setting({
      key: 'operate.mainLine',
      label: 'Main line branches',
      description: 'The main line.',
      hint: { kind: 'branch-list', maxItems: 10, maxLength: 200 },
      value: ['main', 'master'],
      fileValue: ['main', 'master'],
    });
    const base = settings();
    const { sent } = start(
      adminReads({
        '/api/settings': { ...base, settings: [...base.settings, line] },
        '/api/settings/suggest/main-line': {
          repos: [{ repo: 'acme/web', branch: 'trunk' }],
          branches: ['trunk'],
        },
      }),
    );
    const section = await sectionOf('Main line branches');
    await user.click(within(section).getByRole('button', { name: 'Suggest from GitHub' }));
    await waitFor(() =>
      expect(within(section).getByRole('textbox', { name: /Main line branches/ })).toHaveValue('trunk'),
    );
    expect(sent).toEqual([]);
    await user.click(within(section).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ value: ['trunk'] });
  });

  it('fills limits from the Jira board without touching the other boxes, and saves nothing until asked', async () => {
    const user = userEvent.setup();
    const { sent } = start(
      adminReads({
        '/api/settings/suggest/board-limits': {
          board: { id: 7, name: 'Team board' },
          columns: [{ name: 'Doing', max: 4, stage: 'in-build' }],
          limits: { 'in-build': 4 },
          notes: ['Done (3) have a maximum but come to no stage by the status map.'],
        },
      }),
    );
    const section = await sectionOf('Work-in-progress limits');
    await user.click(within(section).getByRole('button', { name: 'Suggest from the Jira board' }));
    await waitFor(() => expect(within(section).getByLabelText('In build')).toHaveValue(4));
    expect((await within(section).findAllByText(/the board "Team board"/)).length).toBeGreaterThan(0);
    expect(sent).toEqual([]);
  });

  it('shows who Jira and GitHub say could be admins, to copy into the file, and offers no way to add them', async () => {
    const user = userEvent.setup();
    start(
      adminReads({
        '/api/settings/suggest/admins': {
          emails: ['ada@example.com'],
          hidden: ['Bob Hidden'],
          owners: [{ org: 'acme', logins: ['octo', 'cat'] }],
          notes: ['GitHub gives logins, not email addresses.'],
        },
      }),
    );
    await screen.findByRole('heading', { name: 'Who could be an admin' });
    await user.click(screen.getByRole('button', { name: 'Look up who runs Jira and GitHub' }));
    expect(await screen.findByText(/ada@example.com/)).toBeVisible();
    expect(screen.getByText(/Bob Hidden/)).toBeVisible();
    expect(screen.getByText(/octo, cat/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /make .* admin|add .* admin/i })).toBeNull();
  });

  it('shows the groups platform prefixes would make, and offers no switch to turn them on', async () => {
    const user = userEvent.setup();
    start(
      adminReads({
        '/api/settings/suggest/platform-stories': {
          groups: [{ title: 'Sign in', prefixes: ['[And]', '[iOS]'] }],
          prefixes: [{ prefix: '[iOS]', groups: 1 }],
          notes: ['Check each group first.'],
        },
      }),
    );
    await screen.findByRole('heading', { name: 'Stories that are really tasks' });
    await user.click(screen.getByRole('button', { name: 'Look for platform stories' }));
    expect(await screen.findByText(/Sign in: \[And\] \[iOS\]/)).toBeVisible();
    expect(screen.queryByRole('button', { name: /turn on|enable/i })).toBeNull();
  });

  it('looks up sign-in details for a team name and shows them to copy', async () => {
    const user = userEvent.setup();
    start(
      adminReads({
        '/api/settings/suggest/identity?team=acme': {
          found: {
            issuer: 'https://acme.cloudflareaccess.com',
            jwksUrl: 'https://acme.cloudflareaccess.com/cdn-cgi/access/certs',
            header: 'cf-access-jwt-assertion',
            algorithms: ['RS256'],
            notes: ['Enter the audience yourself.'],
          },
        },
      }),
    );
    await screen.findByRole('heading', { name: 'Find sign-in details' });
    await user.type(screen.getByLabelText(/Team name or issuer address/), 'acme');
    await user.click(screen.getByRole('button', { name: 'Look up' }));
    expect(await screen.findByText(/jwksUrl: https:\/\/acme.cloudflareaccess.com/)).toBeVisible();
    expect(screen.getByText(/Enter the audience yourself/)).toBeVisible();
  });

  it('checks the configured values against Jira and GitHub and lists where they differ', async () => {
    const user = userEvent.setup();
    start(
      adminReads({
        '/api/settings/drift': {
          compared: ['Status map against the workflow statuses'],
          items: [{ area: 'tracker.statusMap', message: 'Jira has no status called "Gone".' }],
          notes: [],
        },
      }),
    );
    await screen.findByRole('heading', { name: 'Check against Jira and GitHub' });
    await user.click(screen.getByRole('button', { name: 'Check now' }));
    expect(await screen.findByText(/Jira has no status called "Gone"/)).toBeVisible();
  });

  it('says in plain words what is wrong with a number before sending anything', async () => {
    const user = userEvent.setup();
    const { sent } = start(adminReads());
    const days = await sectionOf('Days a released slice stays listed');
    const box = within(days).getByRole('spinbutton');
    await user.clear(box);
    await user.type(box, '500');
    await user.click(within(days).getByRole('button', { name: 'Save' }));
    const error = await within(days).findByText('Must be a whole number from 1 to 90.');
    expect(error).toBeVisible();
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(box).toHaveAccessibleDescription(expect.stringContaining('Must be a whole number from 1 to 90.'));
    expect(sent).toEqual([]);
    // Typing again clears the complaint.
    await user.clear(box);
    await user.type(box, '5');
    expect(within(days).queryByText('Must be a whole number from 1 to 90.')).not.toBeInTheDocument();
  });

  it('shows what the server refused beside the field it is about', async () => {
    const user = userEvent.setup();
    start(adminReads(), () =>
      jsonResponse(400, {
        error: 'invalid_setting',
        issues: [{ path: 'committed', message: 'must be one Jira label: 1 to 255 characters, no spaces' }],
      }),
    );
    const labels = await sectionOf('Labels that say a stage');
    const committed = within(labels).getByRole('textbox', { name: 'Committed' });
    await user.type(committed, ' two words');
    await user.click(within(labels).getByRole('button', { name: 'Save' }));
    expect(await within(labels).findByText(/must be one Jira label/)).toBeVisible();
    expect(committed).toHaveAttribute('aria-invalid', 'true');
    expect(committed).toHaveAccessibleDescription(expect.stringContaining('must be one Jira label'));
    expect(within(labels).getByRole('textbox', { name: 'Proposed' })).not.toHaveAttribute(
      'aria-invalid',
      'true',
    );
    // What was typed is still there to be put right.
    expect(committed).toHaveValue('rf-committed two words');
  });

  it('says so in words when a save is refused for another reason', async () => {
    const user = userEvent.setup();
    start(adminReads(), () => jsonResponse(403, { error: 'not_admin' }));
    const days = await sectionOf('Days a released slice stays listed');
    await user.click(within(days).getByRole('button', { name: 'Save' }));
    expect(await within(days).findByRole('alert')).toHaveTextContent(/Only an admin can change this/);
  });

  it("returns a setting to the config file's value, and puts the keyboard on the setting's heading", async () => {
    const user = userEvent.setup();
    const { sent } = start(
      adminReads({
        '/api/settings': settings(
          {},
          {
            'board.releasedWithinDays': { value: 30, source: 'app', by: ada, at: '2026-11-20T03:04:05.000Z' },
          },
        ),
      }),
    );
    const days = await sectionOf('Days a released slice stays listed');
    // Offered only where there is something to return from.
    const upstream = await sectionOf('Limit on slices in delivery');
    expect(
      within(upstream).queryByRole('button', { name: /Return to the config file/ }),
    ).not.toBeInTheDocument();
    await user.click(within(days).getByRole('button', { name: "Return to the config file's value" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      method: 'DELETE',
      url: '/api/settings/board.releasedWithinDays',
      body: undefined,
      contentType: 'application/json',
    });
    expect(await within(days).findByText('From the config file.')).toBeVisible();
    expect(within(days).getByRole('spinbutton')).toHaveValue(14);
    expect(within(days).getByRole('heading', { name: 'Days a released slice stays listed' })).toHaveFocus();
    expect(within(days).getByRole('status')).toHaveTextContent("Returned to the config file's value.");
  });

  it('forgets what the other pages hold after a change, so a board is read again with it', async () => {
    const user = userEvent.setup();
    const { remembered } = await import('./cache');
    let reads = 0;
    const read = () => remembered('/api/board/columns', async () => ++reads);
    await read();
    await read();
    expect(reads).toBe(1);
    start(adminReads());
    const days = await sectionOf('Days a released slice stays listed');
    await user.click(within(days).getByRole('button', { name: 'Save' }));
    await within(days).findByText('Saved.');
    await read();
    expect(reads).toBe(2);
  });
});

describe('secrets', () => {
  const held = {
    secrets: [
      { name: 'MODEL_API_KEY', by: ada, at: '2026-11-20T03:04:05.000Z' },
      { name: 'OTHER_KEY', by: ada, at: '2026-11-21T03:04:05.000Z' },
    ],
  };

  it('lists names with who set them and when, and says plainly that a value is never shown again', async () => {
    start(adminReads({ '/api/secrets': held }));
    const secrets = await sectionOf('Secrets');
    expect(await within(secrets).findByText('MODEL_API_KEY')).toBeVisible();
    expect(within(secrets).getAllByText(/Ada Admin/).length).toBeGreaterThan(0);
    expect(within(secrets).getByText(/2026-11-20 03:04 UTC/)).toBeVisible();
    expect(within(secrets).getByText(/can never be shown again/)).toBeVisible();
  });

  it('adds a secret through a password box that is never filled in for you', async () => {
    const user = userEvent.setup();
    const { sent } = start(adminReads(), () => jsonResponse(200, held));
    const secrets = await sectionOf('Secrets');
    const name = within(secrets).getByLabelText('Name');
    const value = within(secrets).getByLabelText('Value');
    expect(value).toHaveAttribute('type', 'password');
    expect(value).toHaveAttribute('autocomplete', 'new-password');
    expect(value).toHaveValue('');
    await user.type(name, 'MODEL_API_KEY');
    await user.type(value, MARKER);
    const save = within(secrets).getByRole('button', { name: 'Save the secret' });
    // What it is for must be said: nothing is sent until it is, and the keyboard goes to the question.
    await user.click(save);
    expect(within(secrets).getByText('Say what the secret is for.')).toBeVisible();
    expect(within(secrets).getByLabelText('What it is for')).toHaveFocus();
    expect(sent).toHaveLength(0);
    await user.selectOptions(within(secrets).getByLabelText('What it is for'), "A model's key");
    await user.click(save);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      method: 'PUT',
      url: '/api/secrets/MODEL_API_KEY',
      body: { value: MARKER, purpose: 'model-key' },
      contentType: 'application/json',
    });
    // Once sent it is gone from the page: the box is empty and nothing shows it.
    expect(await within(secrets).findByText(/Saved MODEL_API_KEY/)).toBeVisible();
    expect(within(secrets).getByLabelText('Value')).toHaveValue('');
    expect(within(secrets).getByLabelText('Name')).toHaveValue('');
    expect(document.body.innerHTML).not.toContain(MARKER);
    expect(save).toHaveFocus();
    expect(await within(secrets).findByText('OTHER_KEY')).toBeVisible();
  });

  it('replaces the value of a secret from its Edit button, keeping its name and purpose', async () => {
    const user = userEvent.setup();
    const { sent } = start(adminReads({ '/api/secrets': held }), () => jsonResponse(200, held));
    const secrets = await sectionOf('Secrets');
    await user.click(await within(secrets).findByRole('button', { name: 'Edit MODEL_API_KEY' }));
    const box = within(secrets).getByLabelText('New value for MODEL_API_KEY');
    expect(box).toHaveAttribute('type', 'password');
    expect(box).toHaveValue('');
    await user.type(box, MARKER);
    await user.click(within(secrets).getByRole('button', { name: 'Save the new value of MODEL_API_KEY' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.method).toBe('PUT');
    expect(sent[0]?.url).toBe('/api/secrets/MODEL_API_KEY');
    expect(sent[0]?.body).toEqual({ value: MARKER, purpose: 'other' });
    expect(await within(secrets).findByText(/Saved MODEL_API_KEY/)).toBeVisible();
    expect(document.body.innerHTML).not.toContain(MARKER);
  });

  it('refuses a name that is not one before sending, and never repeats what was typed as a value', async () => {
    const user = userEvent.setup();
    const { sent } = start(adminReads());
    const secrets = await sectionOf('Secrets');
    await user.type(within(secrets).getByLabelText('Name'), 'not a name');
    await user.type(within(secrets).getByLabelText('Value'), MARKER);
    await user.click(within(secrets).getByRole('button', { name: 'Save the secret' }));
    expect(
      await within(secrets).findByText(/A name is upper-case letters, digits and underscores/),
    ).toBeVisible();
    expect(within(secrets).getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
    expect(sent).toEqual([]);
    await user.clear(within(secrets).getByLabelText('Name'));
    await user.type(within(secrets).getByLabelText('Name'), 'A_NAME');
    await user.clear(within(secrets).getByLabelText('Value'));
    await user.click(within(secrets).getByRole('button', { name: 'Save the secret' }));
    expect(await within(secrets).findByText(/Give the value/)).toBeVisible();
    expect(sent).toEqual([]);
  });

  it('says so when the server refuses a secret, without showing it', async () => {
    const user = userEvent.setup();
    start(adminReads(), () => jsonResponse(400, { error: 'bad_secret_value' }));
    const secrets = await sectionOf('Secrets');
    await user.type(within(secrets).getByLabelText('Name'), 'A_NAME');
    await user.selectOptions(
      within(secrets).getByLabelText('What it is for'),
      'A connection (Jira, GitHub, Confluence, Slack)',
    );
    await user.type(within(secrets).getByLabelText('Value'), MARKER);
    await user.click(within(secrets).getByRole('button', { name: 'Save the secret' }));
    expect(await within(secrets).findByRole('alert')).toHaveTextContent(/1 to 8192 bytes/);
    expect(document.body.textContent).not.toContain(MARKER);
  });

  it('deletes only after a second, deliberate step, and looks after the keyboard at each one', async () => {
    const user = userEvent.setup();
    const { sent } = start(adminReads({ '/api/secrets': held }), () =>
      jsonResponse(200, { secrets: [held.secrets[1]] }),
    );
    const secrets = await sectionOf('Secrets');
    const remove = await within(secrets).findByRole('button', { name: 'Delete MODEL_API_KEY' });
    await user.click(remove);
    expect(sent).toEqual([]);
    expect(
      within(secrets).getByText(/Delete MODEL_API_KEY\? Anything that uses it will stop working/),
    ).toBeVisible();
    const cancel = within(secrets).getByRole('button', { name: 'Keep MODEL_API_KEY' });
    expect(cancel).toHaveFocus();
    await user.click(cancel);
    expect(sent).toEqual([]);
    expect(within(secrets).getByRole('button', { name: 'Delete MODEL_API_KEY' })).toHaveFocus();
    await user.click(within(secrets).getByRole('button', { name: 'Delete MODEL_API_KEY' }));
    await user.click(within(secrets).getByRole('button', { name: 'Yes, delete MODEL_API_KEY' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      method: 'DELETE',
      url: '/api/secrets/MODEL_API_KEY',
      contentType: 'application/json',
    });
    await waitFor(() => expect(within(secrets).queryByText('MODEL_API_KEY')).not.toBeInTheDocument());
    expect(within(secrets).getByRole('heading', { name: 'Secrets' })).toHaveFocus();
    expect(within(secrets).getByRole('status')).toHaveTextContent('Deleted MODEL_API_KEY.');
  });

  it('says there are none when there are none', async () => {
    start(adminReads());
    const secrets = await sectionOf('Secrets');
    expect(await within(secrets).findByText('No secrets are kept yet.')).toBeVisible();
  });
});

describe('changes', () => {
  const entry = (over: Record<string, unknown>) => ({
    id: 1,
    at: '2026-11-20T03:04:05.000Z',
    by: ada,
    kind: 'setting',
    target: 'board.upstreamLimit',
    action: 'set',
    before: null,
    after: '3',
    ...over,
  });

  it('lists who changed what and when, newest first as the server sent them', async () => {
    start(
      adminReads({
        '/api/audit': {
          entries: [
            entry({ id: 4, kind: 'secret', target: 'MODEL_API_KEY', action: 'delete', after: null }),
            entry({ id: 3, action: 'remove', before: '5', after: null }),
            entry({ id: 2, before: '3', after: '5' }),
            entry({ id: 1 }),
          ],
        },
      }),
    );
    const changes = await sectionOf('Changes');
    changes.querySelector('details')?.setAttribute('open', '');
    const rows = await within(changes).findAllByRole('row');
    expect(rows.slice(1).map((row) => within(row).getAllByRole('cell')[2]?.textContent)).toEqual([
      'Deleted the secret MODEL_API_KEY',
      "Returned board.upstreamLimit to the config file's value (it was 5)",
      'Changed board.upstreamLimit from 3 to 5',
      'Set board.upstreamLimit to 3',
    ]);
    expect(within(rows[1] as HTMLElement).getByText('2026-11-20 03:04 UTC')).toBeVisible();
    expect(within(rows[1] as HTMLElement).getByText(/Ada Admin/)).toBeVisible();
    expect(within(changes).getByRole('region', { name: 'List of changes' })).toHaveAttribute('tabindex', '0');
  });

  it('is read again after a change is made on the page', async () => {
    const user = userEvent.setup();
    const { asked } = start(adminReads());
    const days = await sectionOf('Days a released slice stays listed');
    await within(await sectionOf('Changes')).findByText('Nothing has been changed in the app yet.');
    const before = asked.filter((url) => url === '/api/audit').length;
    await user.click(within(days).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(asked.filter((url) => url === '/api/audit').length).toBe(before + 1));
  });
});

describe('the way in', () => {
  const me = {
    user: { id: 'u', name: 'Demo User', email: 'demo@example.com' },
    modules: { plan: false, review: false, boardSummary: false },
  };

  it('is a tab that everyone has, marked as the page being shown', async () => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input) => {
      const url = String(input);
      if (url === '/api/me') return jsonResponse(200, me);
      if (url === '/api/settings') return jsonResponse(200, settings({ admin: false }));
      return jsonResponse(200, { slices: [], problems: [], teams: [] });
    });
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <App />
      </MemoryRouter>,
    );
    const link = await screen.findByRole('link', { name: 'Settings' });
    expect(link).not.toHaveAttribute('aria-current');
    await user.click(link);
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
  });
});

describe('after review', () => {
  /** A page whose answers can be changed, and made to fail, between one read and the next. */
  function changing(first: unknown) {
    const world = { settings: first as unknown, failing: false, sent: [] as Sent[] };
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (method !== 'GET') {
        world.sent.push({
          method,
          url,
          body: init?.body === undefined ? undefined : JSON.parse(String(init.body)),
          contentType: new Headers(init?.headers).get('content-type'),
        });
        return jsonResponse(200, world.settings);
      }
      if (url === '/api/settings') {
        return world.failing ? jsonResponse(502, { error: 'internal' }) : jsonResponse(200, world.settings);
      }
      if (url === '/api/secrets') return jsonResponse(200, { secrets: [] });
      return jsonResponse(200, { entries: [] });
    });
    render(
      <MemoryRouter initialEntries={['/settings']}>
        <SettingsPage />
      </MemoryRouter>,
    );
    return world;
  }

  it('keeps what is being typed when a Refresh fails, says so above the forms, and keeps it when Retry works', async () => {
    const user = userEvent.setup();
    const world = changing(settings());
    const days = await sectionOf('Days a released slice stays listed');
    const box = within(days).getByRole('spinbutton');
    await user.clear(box);
    await user.type(box, '33');
    const secrets = await sectionOf('Secrets');
    await user.type(within(secrets).getByLabelText('Name'), 'HALF_TYPED');

    world.failing = true;
    refreshEverything();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Something went wrong');
    // The very same boxes, with what was typed still in them.
    expect(box).toBeInTheDocument();
    expect(box).toHaveValue(33);
    expect(within(secrets).getByLabelText('Name')).toHaveValue('HALF_TYPED');
    // The notice comes before the forms, not in place of them.
    expect(alert.compareDocumentPosition(days) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    world.failing = false;
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(box).toBeInTheDocument();
    expect(box).toHaveValue(33);
    expect(within(secrets).getByLabelText('Name')).toHaveValue('HALF_TYPED');
  });

  it('does not replace what you are typing when someone else changes the value: it says what the saved value now is', async () => {
    const user = userEvent.setup();
    const world = changing(settings());
    const days = await sectionOf('Days a released slice stays listed');
    const upstream = await sectionOf('Limit on slices in delivery');
    const box = within(days).getByRole('spinbutton');
    await user.clear(box);
    await user.type(box, '20');
    // Another admin changes both; this page reads again.
    world.settings = settings(
      {},
      {
        'board.releasedWithinDays': { value: 45, source: 'app', by: ada, at: '2026-11-24T01:00:00.000Z' },
        'board.upstreamLimit': { value: 8, source: 'app', by: ada, at: '2026-11-24T01:00:00.000Z' },
      },
    );
    refreshEverything();
    // The box nobody was typing in simply shows the new value.
    await waitFor(() => expect(within(upstream).getByRole('spinbutton')).toHaveValue(8));
    expect(box).toHaveValue(20);
    const note = within(days).getByText(/The saved value has changed since you began typing: it is now 45\./);
    expect(note).toBeVisible();
    expect(box).toHaveAccessibleDescription(expect.stringContaining('it is now 45'));
    // Saving your own value settles it.
    world.settings = settings(
      {},
      { 'board.releasedWithinDays': { value: 20, source: 'app', by: ada, at: '2026-11-24T02:00:00.000Z' } },
    );
    await user.click(within(days).getByRole('button', { name: 'Save' }));
    await within(days).findByText('Saved.');
    expect(world.sent[0]?.body).toEqual({ value: 20 });
    expect(within(days).queryByText(/The saved value has changed/)).not.toBeInTheDocument();
    expect(box).toHaveValue(20);
  });

  it('keeps each box of a group apart: only the one being typed in is left alone', async () => {
    const user = userEvent.setup();
    const world = changing(settings());
    const wip = await sectionOf('Work-in-progress limits');
    const ready = within(wip).getByRole('spinbutton', { name: 'Planning' });
    await user.clear(ready);
    await user.type(ready, '9');
    world.settings = settings({}, { 'board.limits': { value: { ...limits, ready: 2, 'in-testing': 7 } } });
    refreshEverything();
    await waitFor(() => expect(within(wip).getByRole('spinbutton', { name: 'In testing' })).toHaveValue(7));
    expect(ready).toHaveValue(9);
    expect(within(wip).getByText(/it is now 2\./)).toBeVisible();
    expect(within(wip).getAllByText(/The saved value has changed/)).toHaveLength(1);
  });

  it('shows an admin each value once, in its form; a person who cannot edit sees it as text', async () => {
    start(adminReads());
    const days = await sectionOf('Days a released slice stays listed');
    expect(within(days).getByRole('spinbutton')).toHaveValue(14);
    expect(within(days).queryByText('14')).not.toBeInTheDocument();
    expect(within(days).getByText('From the config file.')).toBeVisible();
    const wip = await sectionOf('Work-in-progress limits');
    expect(within(wip).queryByRole('term')).not.toBeInTheDocument();
  });

  it('puts the name and value of a secret in one named group, and says beside the name that it is not private', async () => {
    const user = userEvent.setup();
    const { sent } = start(adminReads());
    const secrets = await sectionOf('Secrets');
    const group = within(secrets).getByRole('group', { name: 'Add or replace a secret' });
    const name = within(group).getByLabelText('Name');
    const value = within(group).getByLabelText('Value');
    expect(value).toHaveAttribute('type', 'password');
    expect(value).toHaveAttribute('autocomplete', 'new-password');
    expect(name).toHaveAccessibleDescription(
      expect.stringMatching(
        /shown to everyone who can see settings.*kept in the history for good.*never put a secret/s,
      ),
    );
    // Upper case only: a lower-case name is put right before anything is sent.
    await user.type(name, 'model_api_key');
    await user.type(value, MARKER);
    await user.click(within(group).getByRole('button', { name: 'Save the secret' }));
    expect(await within(group).findByText(/upper-case letters, digits and underscores/)).toBeVisible();
    expect(sent).toEqual([]);
  });

  it('says in a demo that a demo cannot have a store, not how to turn one on', async () => {
    start({ '/api/settings': settings({ demo: true, store: { configured: false, problem: null } }) });
    expect(await screen.findByText(/This is a demo, and a demo cannot have a store/)).toBeVisible();
    expect(screen.queryByText(/To turn this on/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Save/ })).not.toBeInTheDocument();
  });

  it('lets an admin clear a stored value that is not in use, and nobody else', async () => {
    const user = userEvent.setup();
    const problems = [
      { key: 'board.oldSetting', message: 'is no longer a setting that can be changed in the app' },
    ];
    const { sent } = start(adminReads({ '/api/settings': settings({ problems }) }), () =>
      jsonResponse(200, settings()),
    );
    const clear = await screen.findByRole('button', { name: 'Remove the stored value for board.oldSetting' });
    await user.click(clear);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      method: 'DELETE',
      url: '/api/settings/board.oldSetting',
      contentType: 'application/json',
    });
    await waitFor(() => expect(screen.queryByText(/board\.oldSetting/)).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { level: 1, name: 'Settings' })).toHaveFocus();
  });

  it('offers a person who is not an admin no way to clear one', async () => {
    const problems = [
      { key: 'board.oldSetting', message: 'is no longer a setting that can be changed in the app' },
    ];
    start({ '/api/settings': settings({ admin: false, problems }) });
    expect(await screen.findByText(/board\.oldSetting/)).toBeVisible();
    expect(actionButtons(screen)).toHaveLength(0);
  });
});

describe('the settings of drafting on the server', () => {
  const MODEL = {
    provider: 'anthropic',
    baseUrl: 'https://api.model.example',
    model: 'drafter-1',
    keySecret: 'MODEL_KEY',
  };
  const bounds = {
    allowedModelHosts: ['api.model.example'],
    allowedGitHosts: ['git.example.com'],
    allowedRepos: ['acme/*'],
  };
  const drafting = (
    over: Record<string, unknown> = {},
    values: { model?: unknown; repos?: unknown; gitSecret?: unknown } = {},
  ) => ({
    ...settings(),
    serverDraft: bounds,
    settings: [
      setting({
        key: 'plan.serverDraft.model',
        label: 'Model that drafts plans',
        description: 'Which model API drafts plans on the server.',
        hint: { kind: 'model' },
        value: values.model ?? null,
        fileValue: null,
      }),
      setting({
        key: 'plan.serverDraft.repos',
        label: 'Repos listed by hand',
        description: 'Repos to clone for a task repo name that is not owner/repo.',
        hint: { kind: 'repos' },
        value: values.repos ?? {},
        fileValue: {},
      }),
      setting({
        key: 'plan.serverDraft.gitSecret',
        label: 'Secret that holds the token for cloning',
        description: 'The name of the vault secret whose token repos are cloned with.',
        hint: { kind: 'secret-name', purpose: 'git-token' },
        value: values.gitSecret ?? null,
        fileValue: null,
      }),
    ],
    ...over,
  });
  const vault = {
    secrets: [
      { name: 'GIT_TOKEN', purpose: 'git-token', by: ada, at: '2026-11-24T09:00:00.000Z' },
      { name: 'JIRA_TOKEN', purpose: 'other', by: ada, at: '2026-11-24T09:00:00.000Z' },
      { name: 'MODEL_KEY', purpose: 'model-key', by: ada, at: '2026-11-24T09:00:00.000Z' },
    ],
  };
  const reads = (page: unknown) => ({
    '/api/settings': page,
    '/api/secrets': vault,
    '/api/audit': { entries: [] },
  });
  const section = (name: string) => screen.findByRole('region', { name });

  it('the model is a provider, an address, a model id and a secret chosen by name from the vault', async () => {
    const user = userEvent.setup();
    const { sent } = start(reads(drafting()), () => jsonResponse(200, drafting({}, { model: MODEL })));
    const model = within(await section('Model that drafts plans'));
    expect(
      model.getByText(/The config file allows a model API at: api\.model\.example\./),
    ).toBeInTheDocument();
    await user.selectOptions(model.getByRole('combobox', { name: 'Provider' }), 'openai-compatible');
    await user.type(model.getByRole('textbox', { name: 'Base address' }), 'https://api.model.example/v1');
    await user.type(model.getByRole('textbox', { name: 'Model' }), 'drafter-1');
    const secret = model.getByRole('combobox', { name: 'Secret that holds the key' });
    await waitFor(() =>
      expect(within(secret).getByRole('option', { name: 'MODEL_KEY' })).toBeInTheDocument(),
    );
    // Only secrets saved as a model's key are offered: the tracker's token and the git token are not.
    expect(within(secret).queryByRole('option', { name: 'JIRA_TOKEN' })).not.toBeInTheDocument();
    expect(within(secret).queryByRole('option', { name: 'GIT_TOKEN' })).not.toBeInTheDocument();
    // Names only: there is no box a key could be typed into.
    expect(model.queryByLabelText(/key/i, { selector: 'input' })).not.toBeInTheDocument();
    await user.selectOptions(secret, 'MODEL_KEY');
    await user.click(model.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      method: 'PUT',
      url: '/api/settings/plan.serverDraft.model',
      body: {
        value: {
          provider: 'openai-compatible',
          baseUrl: 'https://api.model.example/v1',
          model: 'drafter-1',
          keySecret: 'MODEL_KEY',
        },
      },
    });
  });

  it('an empty box is said beside it and nothing is sent; a refusal from the server is put beside the address', async () => {
    const user = userEvent.setup();
    const { sent } = start(reads(drafting({}, { model: MODEL })), () =>
      jsonResponse(400, {
        error: 'invalid_setting',
        issues: [
          {
            path: 'baseUrl',
            message: 'names a host that is not allowed here. The config file allows: api.model.example',
          },
        ],
      }),
    );
    const model = within(await section('Model that drafts plans'));
    const address = model.getByRole('textbox', { name: 'Base address' });
    await user.clear(address);
    await user.click(model.getByRole('button', { name: 'Save' }));
    expect(model.getByText('Must not be empty.')).toBeInTheDocument();
    expect(sent).toHaveLength(0);
    await user.type(address, 'https://evil.example');
    await user.click(model.getByRole('button', { name: 'Save' }));
    expect(
      await model.findByText(
        'This names a host that is not allowed here. The config file allows: api.model.example.',
      ),
    ).toBeInTheDocument();
    expect(address).toHaveAccessibleDescription(/names a host that is not allowed here/);
  });

  it('repos are rows of name, address and branch; a row can be added, and an emptied name takes a row out', async () => {
    const user = userEvent.setup();
    const before = { legacy: { url: 'https://git.example.com/acme/legacy', ref: 'main' } };
    const { sent } = start(reads(drafting({}, { repos: before })), () => jsonResponse(200, drafting()));
    const repos = within(await section('Repos listed by hand'));
    expect(
      repos.getByText(/The config file allows these repos to be cloned, from git\.example\.com: acme\/\*\./),
    ).toBeInTheDocument();
    const first = within(repos.getByRole('group', { name: 'Repo 1' }));
    expect(first.getByRole('textbox', { name: 'Address' })).toHaveValue(
      'https://git.example.com/acme/legacy',
    );
    expect(first.getByRole('textbox', { name: 'Branch or tag' })).toHaveValue('main');
    await user.click(repos.getByRole('button', { name: 'Add a repo' }));
    const second = within(repos.getByRole('group', { name: 'Repo 2' }));
    await waitFor(() =>
      expect(second.getByRole('textbox', { name: 'Name, as tasks name the repo' })).toHaveFocus(),
    );
    await user.type(second.getByRole('textbox', { name: 'Name, as tasks name the repo' }), 'web');
    await user.click(repos.getByRole('button', { name: 'Save' }));
    expect(
      second.getByText('Must be the address of the repo, such as https://host/owner/repo.'),
    ).toBeInTheDocument();
    expect(sent).toHaveLength(0);
    await user.type(second.getByRole('textbox', { name: 'Address' }), 'https://git.example.com/acme/web');
    await user.clear(first.getByRole('textbox', { name: 'Name, as tasks name the repo' }));
    await user.click(repos.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      method: 'PUT',
      url: '/api/settings/plan.serverDraft.repos',
      body: { value: { web: { url: 'https://git.example.com/acme/web' } } },
    });
  });

  it('says plainly when the config file allows no repo to be cloned', async () => {
    start(reads(drafting({ serverDraft: { ...bounds, allowedRepos: [] } })));
    const repos = within(await section('Repos listed by hand'));
    expect(repos.getByText(/No repo can be cloned here: the config file allows none/)).toBeInTheDocument();
  });

  it('the token for cloning is chosen by name, or none', async () => {
    const user = userEvent.setup();
    const { sent } = start(reads(drafting({}, { gitSecret: 'OLD_TOKEN' })), () =>
      jsonResponse(200, drafting()),
    );
    const git = within(await section('Secret that holds the token for cloning'));
    const choice = git.getByRole('combobox', { name: 'Secret that holds the token for cloning' });
    // A name in use that the vault no longer has is still shown, and said to be missing.
    expect(within(choice).getByRole('option', { name: 'OLD_TOKEN (not in the vault)' })).toBeInTheDocument();
    await waitFor(() =>
      expect(within(choice).getByRole('option', { name: 'GIT_TOKEN' })).toBeInTheDocument(),
    );
    await user.selectOptions(choice, 'None: no token is sent');
    await user.click(git.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({ value: null });
  });

  it('Test asks the server about what is saved, sends nothing typed, and shows the server’s words', async () => {
    const user = userEvent.setup();
    const { sent } = start(reads(drafting({}, { model: MODEL })), (one) =>
      one.url.endsWith('test-model')
        ? jsonResponse(200, { ok: false, message: 'The model did not answer: the model API answered 401.' })
        : jsonResponse(200, {
            repos: [
              { name: 'legacy', ok: true, message: 'Cloned.' },
              { name: 'web', ok: false, message: 'Could not be cloned.' },
            ],
          }),
    );
    const model = within(await section('Model that drafts plans'));
    await user.type(model.getByRole('textbox', { name: 'Model' }), '-typed-and-not-saved');
    await user.click(model.getByRole('button', { name: 'Test the saved model' }));
    expect(
      await model.findByText('The model did not answer: the model API answered 401.'),
    ).toBeInTheDocument();
    expect(sent[0]).toMatchObject({
      method: 'POST',
      url: '/api/plan/server-draft/test-model',
      body: {},
      contentType: 'application/json',
    });
    for (const status of model.getAllByRole('status')) {
      expect(within(status).queryByRole('button')).not.toBeInTheDocument();
    }
    const repos = within(await section('Repos listed by hand'));
    await user.click(repos.getByRole('button', { name: 'Test the saved repos' }));
    expect(await repos.findByText('legacy: Cloned.')).toBeInTheDocument();
    expect(repos.getByText('web: Could not be cloned.')).toBeInTheDocument();
  });

  it('a person who is not an admin sees the values as text, and nothing to edit or test', async () => {
    start(
      reads(
        drafting(
          { admin: false },
          { model: MODEL, repos: { legacy: { url: 'https://git.example.com/acme/legacy', ref: 'main' } } },
        ),
      ),
    );
    const model = within(await section('Model that drafts plans'));
    expect(
      model.getByText(
        'drafter-1 (anthropic) at https://api.model.example, with its key in the secret MODEL_KEY',
      ),
    ).toBeInTheDocument();
    expect(actionButtons(model)).toHaveLength(0);
    const repos = within(await section('Repos listed by hand'));
    expect(repos.getByText('legacy: https://git.example.com/acme/legacy at main')).toBeInTheDocument();
    expect(actionButtons(repos)).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /Test the saved/ })).not.toBeInTheDocument();
  });
});

describe('what a secret is for', () => {
  it('is listed beside each secret and said in the history', async () => {
    start({
      '/api/settings': settings(),
      '/api/secrets': {
        secrets: [
          { name: 'GIT_TOKEN', purpose: 'git-token', by: ada, at: '2026-11-24T09:00:00.000Z' },
          { name: 'OLD_ONE', by: ada, at: '2026-11-24T09:00:00.000Z' },
        ],
      },
      '/api/audit': {
        entries: [
          {
            id: 2,
            at: '2026-11-24T09:00:00.000Z',
            by: ada,
            kind: 'secret',
            target: 'GIT_TOKEN',
            action: 'set',
            before: null,
            after: null,
            purpose: 'git-token',
          },
        ],
      },
    });
    const secrets = await screen.findByRole('region', { name: 'Secrets' });
    const rows = await within(secrets).findAllByRole('row');
    expect(rows[1]).toHaveTextContent('GIT_TOKEN');
    expect(rows[1]).toHaveTextContent('A token for cloning repos');
    // A secret from before purposes were is for nothing in particular.
    expect(rows[2]).toHaveTextContent('A connection (Jira, GitHub, Confluence, Slack)');
    const history = await screen.findByRole('region', { name: 'Changes' });
    history.querySelector('details')?.setAttribute('open', '');
    expect(await screen.findByText('Set the secret GIT_TOKEN, as: a token for cloning repos')).toBeVisible();
  });
});

describe('the settings page: a long page that is easy to move about in', () => {
  it('has an index of links to every section, and a link takes the keyboard to its heading', async () => {
    const user = userEvent.setup();
    start(adminReads());
    const index = await screen.findByRole('navigation', { name: 'Settings sections' });
    const links = within(index).getAllByRole('link');
    const names = links.map((link) => link.textContent);
    expect(names).toEqual(
      expect.arrayContaining([
        'The board and its limits',
        'Who could be an admin',
        'Find sign-in details',
        'Stories that are really tasks',
        'Slices with no repo link',
        'Secrets',
        'Changes',
      ]),
    );
    // Every link points at a section that is on the page.
    for (const link of links) {
      const id = link.getAttribute('href')?.slice(1) ?? '';
      expect(document.getElementById(id), `section for ${link.textContent}`).not.toBeNull();
    }
    await user.click(within(index).getByRole('link', { name: 'Secrets' }));
    expect(screen.getByRole('heading', { name: 'Secrets' })).toHaveFocus();
  });

  it('lists only the sections a person who cannot edit can see', async () => {
    start({ '/api/settings': settings({ admin: false }) });
    const index = await screen.findByRole('navigation', { name: 'Settings sections' });
    const names = within(index)
      .getAllByRole('link')
      .map((link) => link.textContent);
    expect(names).not.toContain('Secrets');
    expect(names).toContain('The board and its limits');
  });

  it('moves the keyboard to what a lookup found, and says what it is', async () => {
    const user = userEvent.setup();
    start(
      adminReads({
        '/api/settings/suggest/admins': { emails: ['ada@example.com'], hidden: [], owners: [], notes: [] },
      }),
    );
    await screen.findByRole('heading', { name: 'Who could be an admin' });
    await user.click(screen.getByRole('button', { name: 'Look up who runs Jira and GitHub' }));
    const result = await screen.findByRole('region', { name: 'Who could be an admin: result' });
    await waitFor(() => expect(result).toHaveFocus());
    expect(within(result).getByText(/ada@example.com/)).toBeVisible();
  });

  it('announces a lookup that failed, and one the server refused', async () => {
    const user = userEvent.setup();
    start(adminReads());
    await screen.findByRole('heading', { name: 'Find sign-in details' });
    await user.type(screen.getByLabelText(/Team name or issuer address/), 'acme');
    await user.click(screen.getByRole('button', { name: 'Look up' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The provider could not be asked.');
  });

  it('announces a refusal that came back with the answer', async () => {
    const user = userEvent.setup();
    start(adminReads({ '/api/settings/suggest/identity?team=acme': { refused: 'That is not a team.' } }));
    await screen.findByRole('heading', { name: 'Find sign-in details' });
    await user.type(screen.getByLabelText(/Team name or issuer address/), 'acme');
    await user.click(screen.getByRole('button', { name: 'Look up' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That is not a team.');
  });

  it('gives every box and menu a name, and keeps the headings in order', async () => {
    start(adminReads());
    await screen.findByRole('navigation', { name: 'Settings sections' });
    for (const box of [
      ...screen.getAllByRole('textbox'),
      ...screen.getAllByRole('spinbutton'),
      ...screen.getAllByRole('combobox'),
    ]) {
      expect(box, box.outerHTML).toHaveAccessibleName(/\S/);
    }
    const levels = screen.getAllByRole('heading').map((heading) => Number(heading.tagName.slice(1)));
    expect(levels[0]).toBe(1);
    expect(levels.filter((level) => level === 1)).toHaveLength(1);
    // Never a jump of more than one level down.
    levels.forEach((level, i) => {
      if (i > 0) expect(level - (levels[i - 1] ?? 0)).toBeLessThanOrEqual(1);
    });
  });
});

describe('the settings page on GitLab, and on a source control that cannot help', () => {
  const help = (over: Record<string, unknown> = {}) => ({
    label: 'GitLab',
    repos: true,
    mainLine: true,
    admins: true,
    drift: true,
    ...over,
  });
  const projects = setting({
    key: 'sourceControl.repos',
    label: 'GitLab projects',
    description: 'The projects.',
    hint: { kind: 'repo-list', maxItems: 500, maxLength: 200 },
    value: ['insurer/claims-service'],
    fileValue: ['insurer/claims-service'],
  });
  const line = setting({
    key: 'operate.mainLine',
    label: 'Main line branches',
    description: 'The main line.',
    hint: { kind: 'branch-list', maxItems: 10, maxLength: 200 },
    value: ['main'],
    fileValue: ['main'],
  });
  const page = (sourceControl: unknown, extra: Record<string, unknown> = {}) => {
    const base = settings();
    return adminReads({
      '/api/settings': { ...base, sourceControl, settings: [...base.settings, projects, line] },
      ...extra,
    });
  };

  it('labels the buttons "Suggest from GitLab" and adds projects, subgroups included, without removing any', async () => {
    const user = userEvent.setup();
    const { sent, asked } = start(
      page(help(), {
        '/api/settings/suggest/repos': {
          repos: ['insurer/claims-service', 'insurer/mobile/ios-app'],
          cut: false,
        },
      }),
    );
    const section = await sectionOf('GitLab projects');
    expect(within(section).getByText(/group\/project or group\/subgroup\/project/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Suggest from GitHub' })).toBeNull();
    await user.click(within(section).getByRole('button', { name: 'Suggest from GitLab' }));
    await waitFor(() =>
      expect(within(section).getByRole('textbox', { name: /GitLab projects/ })).toHaveValue(
        'insurer/claims-service\ninsurer/mobile/ios-app',
      ),
    );
    expect(await within(section).findByText(/from what the GitLab token can see/)).toBeVisible();
    expect(asked).toContain('/api/settings/suggest/repos');
    expect(sent).toEqual([]);
  });

  it('fills the main line from GitLab’s default branches, and saves nothing until asked', async () => {
    const user = userEvent.setup();
    const { sent } = start(
      page(help(), {
        '/api/settings/suggest/main-line': {
          repos: [{ repo: 'insurer/claims-service', branch: 'develop' }],
          branches: ['develop'],
        },
      }),
    );
    const section = await sectionOf('Main line branches');
    await user.click(within(section).getByRole('button', { name: 'Suggest from GitLab' }));
    await waitFor(() =>
      expect(within(section).getByRole('textbox', { name: /Main line branches/ })).toHaveValue('develop'),
    );
    expect(sent).toEqual([]);
  });

  it('a source control that cannot suggest shows the button off, with the reason, and asks nothing', async () => {
    const user = userEvent.setup();
    const { asked } = start(page(help({ label: null, repos: false, mainLine: false })));
    const section = await sectionOf('Main line branches');
    const button = within(section).getByRole('button', { name: /Suggest from/ });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription('Not available for this source control.');
    expect(within(section).getByText('Not available for this source control.')).toBeVisible();
    await user.click(button);
    expect(asked.filter((url) => url.includes('/suggest/'))).toEqual([]);
    expect(within(section).queryByRole('alert')).toBeNull();
    const repos = await sectionOf('GitLab projects');
    expect(within(repos).getByRole('button', { name: /Suggest from/ })).toBeDisabled();
  });

  it('shows group owners and maintainers by username and name, and says an email is not there', async () => {
    const user = userEvent.setup();
    start(
      page(help(), {
        '/api/settings/suggest/admins': {
          emails: [],
          hidden: [],
          owners: [
            {
              org: 'insurer',
              logins: ['boss', 'maint'],
              people: [
                { login: 'boss', name: 'Bo Boss', role: 'owner' },
                { login: 'maint', name: 'Mo Maintainer', role: 'maintainer' },
              ],
              what: 'owners and maintainers',
            },
          ],
          sourceLabel: 'GitLab',
          notes: ['GitLab shows usernames and names here, not email addresses.'],
        },
      }),
    );
    await screen.findByRole('heading', { name: 'Who could be an admin' });
    await user.click(screen.getByRole('button', { name: 'Look up who runs Jira and GitLab' }));
    expect(
      await screen.findByText(/GitLab owners and maintainers of insurer: boss \(Bo Boss, owner\), maint/),
    ).toBeVisible();
    expect(screen.getByText(/not email addresses/)).toBeVisible();
  });

  it('names GitLab in the drift check, and shows what the server found', async () => {
    const user = userEvent.setup();
    start(
      page(help(), {
        '/api/settings/drift': {
          compared: ['GitLab projects against what the token can see'],
          items: [{ area: 'sourceControl.repos', message: '"insurer/old" is archived: it can be read.' }],
          notes: [],
        },
      }),
    );
    await screen.findByRole('heading', { name: 'Check against Jira and GitLab' });
    await user.click(screen.getByRole('button', { name: 'Check now' }));
    expect(await screen.findByText(/"insurer\/old" is archived/)).toBeVisible();
  });
});

describe('the settings page on Bitbucket', () => {
  const help = {
    label: 'Bitbucket',
    repos: true,
    mainLine: true,
    admins: true,
    drift: true,
  };
  const repositories = setting({
    key: 'sourceControl.repos',
    label: 'Bitbucket repositories',
    description: 'The repositories.',
    hint: { kind: 'repo-list', maxItems: 500, maxLength: 200 },
    value: ['insurer/claims-service'],
    fileValue: ['insurer/claims-service'],
  });
  const page = (extra: Record<string, unknown> = {}) => {
    const base = settings();
    return adminReads({
      '/api/settings': { ...base, sourceControl: help, settings: [...base.settings, repositories] },
      ...extra,
    });
  };

  it('labels the button "Suggest from Bitbucket", says the repository shape, and adds repositories without removing any', async () => {
    const user = userEvent.setup();
    const { sent, asked } = start(
      page({
        '/api/settings/suggest/repos': {
          repos: ['insurer/claims-service', 'insurer/ios-app'],
          cut: false,
        },
      }),
    );
    const section = await sectionOf('Bitbucket repositories');
    expect(within(section).getByText(/workspace\/repository/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Suggest from GitHub' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Suggest from GitLab' })).toBeNull();
    await user.click(within(section).getByRole('button', { name: 'Suggest from Bitbucket' }));
    await waitFor(() =>
      expect(within(section).getByRole('textbox', { name: /Bitbucket repositories/ })).toHaveValue(
        'insurer/claims-service\ninsurer/ios-app',
      ),
    );
    expect(await within(section).findByText(/from what the Bitbucket credential can see/)).toBeVisible();
    expect(asked).toContain('/api/settings/suggest/repos');
    expect(sent).toEqual([]);
  });

  it('shows workspace administrators by nickname and name, and says an email is not there', async () => {
    const user = userEvent.setup();
    start(
      page({
        '/api/settings/suggest/admins': {
          emails: [],
          hidden: [],
          owners: [
            {
              org: 'insurer',
              logins: ['boss'],
              people: [{ login: 'boss', name: 'Bo Boss', role: 'administrator' }],
              what: 'workspace administrators',
            },
          ],
          sourceLabel: 'Bitbucket',
          notes: ['Bitbucket shows nicknames and names here, not email addresses.'],
        },
      }),
    );
    await screen.findByRole('heading', { name: 'Who could be an admin' });
    expect(screen.getByText(/Bitbucket's workspace administrators/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Look up who runs Jira and Bitbucket' }));
    expect(
      await screen.findByText(
        /Bitbucket workspace administrators of insurer: boss \(Bo Boss, administrator\)/,
      ),
    ).toBeVisible();
    expect(screen.getByText(/not email addresses/)).toBeVisible();
  });

  it('names Bitbucket in the drift check, and shows what the server found', async () => {
    const user = userEvent.setup();
    start(
      page({
        '/api/settings/drift': {
          compared: ['Bitbucket repositories against what the credential can see'],
          items: [{ area: 'sourceControl.repos', message: '"insurer/old" was not found.' }],
          notes: [],
        },
      }),
    );
    await screen.findByRole('heading', { name: 'Check against Jira and Bitbucket' });
    expect(screen.getByText(/Bitbucket repositories and/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Check now' }));
    expect(await screen.findByText(/"insurer\/old" was not found/)).toBeVisible();
  });
});

describe('the settings page on Azure Repos', () => {
  const help = {
    label: 'Azure Repos',
    repos: true,
    mainLine: true,
    admins: false,
    drift: true,
  };
  const repositories = setting({
    key: 'sourceControl.repos',
    label: 'Azure Repos repositories',
    description: 'The repositories.',
    hint: { kind: 'repo-list', maxItems: 500, maxLength: 200 },
    value: ['insurer/claims-service'],
    fileValue: ['insurer/claims-service'],
  });
  const page = (extra: Record<string, unknown> = {}) => {
    const base = settings();
    return adminReads({
      '/api/settings': { ...base, sourceControl: help, settings: [...base.settings, repositories] },
      ...extra,
    });
  };

  it('labels the button "Suggest from Azure Repos", says the repository shape, and adds repositories without removing any', async () => {
    const user = userEvent.setup();
    const { sent, asked } = start(
      page({
        '/api/settings/suggest/repos': {
          repos: ['insurer/claims-service', 'insurer/ios-app'],
          cut: false,
        },
      }),
    );
    const section = await sectionOf('Azure Repos repositories');
    expect(within(section).getByText(/project\/repository/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Suggest from GitHub' })).toBeNull();
    await user.click(within(section).getByRole('button', { name: 'Suggest from Azure Repos' }));
    await waitFor(() =>
      expect(within(section).getByRole('textbox', { name: /Azure Repos repositories/ })).toHaveValue(
        'insurer/claims-service\ninsurer/ios-app',
      ),
    );
    expect(await within(section).findByText(/from what the Azure Repos credential can see/)).toBeVisible();
    expect(asked).toContain('/api/settings/suggest/repos');
    expect(sent).toEqual([]);
  });

  it('names Azure Repos in the drift check, and shows what the server found', async () => {
    const user = userEvent.setup();
    start(
      page({
        '/api/settings/drift': {
          compared: ['Azure Repos repositories against what the credential can see'],
          items: [{ area: 'sourceControl.repos', message: '"insurer/old" was not found.' }],
          notes: [],
        },
      }),
    );
    await screen.findByRole('heading', { name: 'Check against Jira and Azure Repos' });
    expect(screen.getByText(/Azure Repos repositories and/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Check now' }));
    expect(await screen.findByText(/"insurer\/old" was not found/)).toBeVisible();
  });
});
