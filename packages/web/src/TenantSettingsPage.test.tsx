import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { SettingsPage } from './SettingsPage';
import { TenantSettingsPage } from './TenantSettingsPage';
import { TenantSettingsContext } from './tenant-settings-context';
import { jsonResponse, mockFetch } from './test/fixtures';

const SECRET_VALUE = 'MARKER-s3cret-7f3a9c';

const SECRET_NAME = (label: string, path: string) => ({
  path,
  label,
  type: 'secretName',
  required: true,
  help: 'A name, not the value itself. Set its value under Secrets first.',
});
const planned = (id: string, name: string) => ({ id, name, status: 'planned', fields: [] });
const none = { id: 'none', name: 'Nothing yet', status: 'available', sample: true, fields: [] };
/** What the server says can be chosen: a copy of the parts of backends.ts these tests draw. */
const BACKENDS = {
  tracker: {
    id: 'tracker',
    section: 'tracker',
    name: 'Where your work is',
    absentWhenNone: false,
    kinds: [
      none,
      { id: 'memory', name: 'Sample data', status: 'available', sample: true, fields: [] },
      {
        id: 'jira',
        name: 'Jira Cloud',
        status: 'available',
        fields: [
          {
            path: 'baseUrl',
            label: 'Jira address',
            type: 'address',
            required: true,
            help: "The site's address and nothing more.",
          },
          { path: 'projectKey', label: 'Project key', type: 'text', required: true, help: 'Such as CLAIM.' },
          SECRET_NAME('Name of the secret that holds the Jira email', 'auth.emailEnv'),
          SECRET_NAME('Name of the secret that holds the Jira token', 'auth.tokenEnv'),
        ],
      },
      {
        id: 'azure-boards',
        name: 'Azure Boards',
        status: 'available',
        fields: [
          {
            path: 'baseUrl',
            label: 'Azure DevOps organisation address',
            type: 'address',
            required: true,
            help: 'The organisation and nothing more.',
          },
          { path: 'project', label: 'Project', type: 'text', required: true, help: 'The project.' },
          SECRET_NAME('Name of the secret that holds the Azure DevOps token', 'tokenEnv'),
        ],
      },
      {
        id: 'jira-server',
        name: 'Jira Server or Data Center',
        status: 'available',
        fields: [
          {
            path: 'baseUrl',
            label: 'Jira address',
            type: 'address',
            required: true,
            help: 'The site and its context path.',
          },
          { path: 'projectKey', label: 'Project key', type: 'text', required: true, help: 'Such as CLAIM.' },
          SECRET_NAME('Name of the secret that holds the personal access token', 'tokenEnv'),
        ],
      },
    ],
  },
  sourceControl: {
    id: 'sourceControl',
    section: 'sourceControl',
    name: 'Where your code is',
    absentWhenNone: false,
    kinds: [
      none,
      { id: 'memory', name: 'Sample data', status: 'available', sample: true, fields: [] },
      {
        id: 'github',
        name: 'GitHub',
        status: 'available',
        fields: [
          { path: 'apiUrl', label: 'GitHub API address', type: 'address', required: true, help: 'The API.' },
          { ...SECRET_NAME('Name of the secret that holds the GitHub token', 'tokenEnv'), required: false },
          {
            path: 'repos',
            label: 'Repositories, one on each line',
            type: 'lines',
            required: true,
            help: 'As owner/name.',
          },
        ],
      },
      {
        id: 'gitlab',
        name: 'GitLab',
        status: 'available',
        fields: [
          {
            path: 'baseUrl',
            label: 'GitLab API address',
            type: 'address',
            required: true,
            help: 'https://gitlab.com/api/v4 for gitlab.com.',
          },
          SECRET_NAME('Name of the secret that holds the GitLab token', 'tokenEnv'),
          {
            path: 'repos',
            label: 'Projects, one on each line',
            type: 'lines',
            required: true,
            help: 'As group/project or group/subgroup/project.',
          },
        ],
      },
      {
        id: 'bitbucket',
        name: 'Bitbucket Cloud',
        status: 'available',
        fields: [
          {
            path: 'baseUrl',
            label: 'Bitbucket API address',
            type: 'address',
            required: true,
            help: 'https://api.bitbucket.org/2.0 for Bitbucket Cloud.',
          },
          SECRET_NAME('Name of the secret that holds the Bitbucket token or app password', 'tokenEnv'),
          {
            ...SECRET_NAME('Name of the secret that holds the Bitbucket username', 'usernameEnv'),
            required: false,
          },
          {
            path: 'repos',
            label: 'Repositories, one on each line',
            type: 'lines',
            required: true,
            help: 'As workspace/repository.',
          },
        ],
      },
      {
        id: 'azure-repos',
        name: 'Azure Repos',
        status: 'available',
        fields: [
          {
            path: 'baseUrl',
            label: 'Azure DevOps organisation address',
            type: 'address',
            required: true,
            help: 'The organisation and nothing more.',
          },
          SECRET_NAME('Name of the secret that holds the personal access token', 'tokenEnv'),
          {
            path: 'repos',
            label: 'Repositories, one on each line',
            type: 'lines',
            required: true,
            help: 'As project/repository.',
          },
        ],
      },
    ],
  },
  documents: {
    id: 'documents',
    section: 'documents',
    name: 'Where pages are read from',
    absentWhenNone: true,
    kinds: [
      none,
      {
        id: 'confluence',
        name: 'Confluence Cloud',
        status: 'available',
        fields: [
          {
            path: 'baseUrl',
            label: 'Confluence address',
            type: 'address',
            required: true,
            help: 'Site only.',
          },
          SECRET_NAME('Name of the secret that holds the account email', 'emailEnv'),
          SECRET_NAME('Name of the secret that holds the token', 'tokenEnv'),
          {
            path: 'allowedSpaces',
            label: 'Spaces pages may be read from, one on each line',
            type: 'lines',
            required: true,
            help: 'Space keys.',
          },
        ],
      },
    ],
  },
  agent: {
    id: 'agent',
    section: 'agent',
    name: 'The model that answers the checks',
    absentWhenNone: true,
    kinds: [
      none,
      {
        id: 'api',
        name: 'A model, asked over its API',
        status: 'available',
        fields: [
          SECRET_NAME("Name of the secret that holds the model's key", 'apiKeyEnv'),
          { path: 'model', label: "The model's id", type: 'text', required: true, help: 'The id.' },
        ],
      },
    ],
  },
  flagService: {
    id: 'flagService',
    section: 'flagService',
    name: 'Where flags are switched',
    absentWhenNone: true,
    kinds: [
      none,
      {
        id: 'launchdarkly',
        name: 'LaunchDarkly',
        status: 'available',
        fields: [
          SECRET_NAME('Name of the secret that holds the access token', 'tokenEnv'),
          { path: 'projectKey', label: 'Project key', type: 'text', required: true, help: 'The project.' },
          {
            path: 'environment',
            label: 'Environment key',
            type: 'text',
            required: false,
            help: 'Production, if left out.',
          },
        ],
      },
    ],
  },
  deployments: {
    id: 'deployments',
    section: 'deployments',
    name: 'Where deployments are read from',
    absentWhenNone: true,
    kinds: [
      none,
      {
        id: 'github',
        name: 'GitHub deployments',
        status: 'available',
        fields: [
          {
            path: 'apiUrl',
            label: 'GitHub API address',
            type: 'address',
            required: true,
            help: 'The API address.',
          },
          SECRET_NAME('Name of the secret that holds the GitHub token', 'tokenEnv'),
          {
            path: 'repos',
            label: 'Repositories, one on each line',
            type: 'lines',
            required: true,
            help: 'As owner/name.',
          },
          {
            path: 'productionEnvironments',
            label: 'Environments that are production, one on each line',
            type: 'lines',
            required: false,
            help: 'By the name the service gives them.',
          },
        ],
      },
    ],
  },
  observability: {
    id: 'observability',
    section: 'observability',
    name: 'Where alerts and measures are read',
    absentWhenNone: true,
    kinds: [
      none,
      {
        id: 'prometheus',
        name: 'Prometheus',
        status: 'available',
        fields: [
          {
            path: 'baseUrl',
            label: 'Prometheus address',
            type: 'address',
            required: true,
            help: 'The server and its path.',
          },
          { ...SECRET_NAME('Name of the secret that holds a bearer token', 'tokenEnv'), required: false },
        ],
      },
    ],
  },
  notifier: {
    id: 'notifier',
    section: 'notifier',
    name: 'Where posts go',
    absentWhenNone: false,
    kinds: [
      none,
      {
        id: 'webhook',
        name: 'Webhook (Slack, Teams or plain JSON)',
        status: 'available',
        fields: [
          SECRET_NAME('Name of the secret that holds the webhook address', 'urlEnv'),
          {
            path: 'format',
            label: 'Format of the post',
            type: 'choice',
            required: false,
            help: 'What the receiving end expects.',
            choices: ['slack', 'teams', 'plain-json'],
          },
        ],
      },
      {
        id: 'teams',
        name: 'Microsoft Teams',
        status: 'available',
        fields: [SECRET_NAME('Name of the secret that holds the webhook address', 'urlEnv')],
      },
    ],
  },
};

const view = (over: Record<string, unknown> = {}) => ({
  backends: BACKENDS,
  version: 1,
  hosts: ['acme.rf.example'],
  history: [],
  passable: { names: [], prefixes: [] },
  secrets: [],
  statusStages: ['backlog', 'ready', 'in-build', 'in-testing', 'released'],
  vault: true,
  sections: {
    modules: { plan: true, review: false, boardSummary: false },
    tracker: { kind: 'none' },
    sourceControl: { kind: 'none' },
    notifier: { kind: 'none' },
    admins: ['boss@acme.example'],
    identity: {
      kind: 'trusted-proxy',
      header: 'x-proxy-assertion',
      jwksUrl: 'https://proxy.example/keys',
      issuer: 'https://proxy.example',
      audience: 'rangefinder',
    },
  },
  ...over,
});
const check = (over: Record<string, unknown> = {}) => ({
  ok: true,
  problems: [],
  warnings: [],
  changed: ['tracker'],
  secrets: [],
  signIn: 'unchanged',
  ...over,
});

interface Sent {
  method: string;
  url: string;
  body: unknown;
  contentType: string | null;
}

function start(
  reads: Record<string, unknown>,
  write: (sent: Sent) => Response = () => jsonResponse(200, view()),
) {
  const sent: Sent[] = [];
  const fetchMock = mockFetch();
  fetchMock.mockImplementation(async (input, init) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (method === 'GET') {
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
    <MemoryRouter initialEntries={['/settings/connections']}>
      <TenantSettingsPage />
    </MemoryRouter>,
  );
  return sent;
}
const reads = (over: Record<string, unknown> = {}) => ({
  '/api/tenant-settings': view(),
  '/api/secrets': {
    secrets: [
      {
        name: 'MODEL_KEY',
        purpose: 'model-key',
        by: { name: 'Ada', email: 'ada@acme.example' },
        at: '2026-12-01T00:00:00Z',
      },
      {
        name: 'CLONE_TOKEN',
        purpose: 'git-token',
        by: { name: 'Ada', email: 'ada@acme.example' },
        at: '2026-12-01T00:00:00Z',
      },
      {
        name: 'AZ_TOKEN',
        purpose: 'other',
        by: { name: 'Ada', email: 'ada@acme.example' },
        at: '2026-12-01T00:00:00Z',
      },
      {
        name: 'BB_TOKEN',
        purpose: 'other',
        by: { name: 'Ada', email: 'ada@acme.example' },
        at: '2026-12-01T00:00:00Z',
      },
      {
        name: 'CLIENT_SECRET',
        purpose: 'other',
        by: { name: 'Ada', email: 'ada@acme.example' },
        at: '2026-12-01T00:00:00Z',
      },
      {
        name: 'DEP_TOKEN',
        purpose: 'other',
        by: { name: 'Ada', email: 'ada@acme.example' },
        at: '2026-12-01T00:00:00Z',
      },
      {
        name: 'GL_TOKEN',
        purpose: 'other',
        by: { name: 'Ada', email: 'ada@acme.example' },
        at: '2026-12-01T00:00:00Z',
      },
      {
        name: 'JIRA_EMAIL',
        purpose: 'other',
        by: { name: 'Ada', email: 'ada@acme.example' },
        at: '2026-12-01T00:00:00Z',
      },
      {
        name: 'JIRA_TOKEN',
        purpose: 'other',
        by: { name: 'Ada', email: 'ada@acme.example' },
        at: '2026-12-01T00:00:00Z',
      },
      {
        name: 'LD_TOKEN',
        purpose: 'other',
        by: { name: 'Ada', email: 'ada@acme.example' },
        at: '2026-12-01T00:00:00Z',
      },
      {
        name: 'PROM_TOKEN',
        purpose: 'other',
        by: { name: 'Ada', email: 'ada@acme.example' },
        at: '2026-12-01T00:00:00Z',
      },
      {
        name: 'SESSION_SECRET',
        purpose: 'other',
        by: { name: 'Ada', email: 'ada@acme.example' },
        at: '2026-12-01T00:00:00Z',
      },
    ],
  },
  ...over,
});
const panel = (name: string) => screen.findByRole('region', { name });

describe('Settings, Connections', () => {
  it('shows a panel for each part of what the config file holds, and the secrets they name', async () => {
    start(
      reads({
        '/api/tenant-settings': view({
          secrets: [
            { name: 'JIRA_TOKEN', path: 'tracker.auth.tokenEnv', source: 'secret' },
            { name: 'SHARED_X', path: 'sourceControl.tokenEnv', source: 'platform' },
            { name: 'LATER', path: 'documents.tokenEnv', source: 'missing' },
          ],
        }),
      }),
    );
    for (const name of [
      'Tracker',
      'Source control',
      'Documents',
      'Flag service',
      'Agent',
      'Deployments',
      'Chat posts',
      'Alerts and measures',
      'Admins',
      'Sign-in',
      'Parts that are on',
      'Secrets these settings use',
      'Secrets',
      'Earlier settings',
    ]) {
      expect(await panel(name)).toBeInTheDocument();
    }
    const names = await panel('Secrets these settings use');
    expect(within(names).getByText('Set under Secrets')).toBeInTheDocument();
    expect(within(names).getByText('Passed by the platform')).toBeInTheDocument();
    expect(within(names).getByText('Not set yet')).toBeInTheDocument();
    expect(screen.getByLabelText('Admin email addresses, one on each line')).toHaveValue('boss@acme.example');
  });

  it('names the chosen tracker, not Jira, in its introduction and in "is now in use"', async () => {
    const user = userEvent.setup();
    start(reads(), (one) =>
      one.url.endsWith('/check') ? jsonResponse(200, check()) : jsonResponse(200, view({ version: 2 })),
    );
    const work = await panel('Tracker');
    await user.selectOptions(within(work).getByLabelText('Backend'), 'azure-boards');
    // The introduction names the kind that is chosen, and does not talk of Jira statuses.
    expect(
      within(work).getByText(/Rangefinder reads Azure Boards and never keeps the work/),
    ).toBeInTheDocument();
    expect(within(work).queryByText(/Each Jira status/)).not.toBeInTheDocument();
    await user.type(
      within(work).getByLabelText('Azure DevOps organisation address'),
      'https://dev.azure.com/acme',
    );
    await user.type(within(work).getByLabelText('Project'), 'Claims');
    await user.selectOptions(
      within(work).getByLabelText('Name of the secret that holds the Azure DevOps token'),
      'AZ_TOKEN',
    );
    await user.click(within(work).getByRole('button', { name: 'Check these settings' }));
    expect(await within(work).findByText('Checked. You can save.')).toBeInTheDocument();
    await user.click(within(work).getByRole('button', { name: 'Save' }));
    expect(await within(work).findByText('Saved. Azure Boards is now in use.')).toBeInTheDocument();
    expect(within(work).queryByText(/Jira is now in use/)).not.toBeInTheDocument();
  });

  it('checks Jira first, then saves it with the version it was read at, sending only that part, as JSON', async () => {
    const user = userEvent.setup();
    const sent = start(reads(), (one) =>
      one.url.endsWith('/check') ? jsonResponse(200, check()) : jsonResponse(200, view({ version: 2 })),
    );
    const jira = await panel('Tracker');
    await user.selectOptions(within(jira).getByLabelText('Backend'), 'jira');
    await user.type(within(jira).getByLabelText('Jira address'), 'https://acme.atlassian.example');
    await user.type(within(jira).getByLabelText('Project key'), 'ABC');
    await user.selectOptions(
      within(jira).getByLabelText('Name of the secret that holds the Jira email'),
      'JIRA_EMAIL',
    );
    await user.selectOptions(
      within(jira).getByLabelText('Name of the secret that holds the Jira token'),
      'JIRA_TOKEN',
    );
    await user.click(within(jira).getByRole('button', { name: 'Check these settings' }));
    expect(await within(jira).findByText('Checked. You can save.')).toBeInTheDocument();
    await user.click(within(jira).getByRole('button', { name: 'Save' }));
    expect(await within(jira).findByText('Saved. Jira is now in use.')).toBeInTheDocument();
    expect(sent.map((one) => `${one.method} ${one.url}`)).toEqual([
      'POST /api/tenant-settings/check',
      'PUT /api/tenant-settings',
    ]);
    expect(sent[0]?.contentType).toBe('application/json');
    expect(sent[1]?.body).toEqual({
      version: 1,
      sections: {
        tracker: {
          kind: 'jira',
          statusMap: {},
          baseUrl: 'https://acme.atlassian.example',
          projectKey: 'ABC',
          auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
        },
      },
    });
  });

  it('puts what is wrong next to the box it is about, in words, and says which secret is not set yet', async () => {
    const user = userEvent.setup();
    start(reads(), () =>
      jsonResponse(
        200,
        check({
          ok: false,
          problems: [
            { path: 'tracker.projectKey', message: 'must be a Jira project key such as CLAIM' },
            {
              path: 'tracker.auth.tokenEnv',
              message:
                'tracker.auth.tokenEnv names JIRA_TOKEN, which is not set. Add it under Secrets first.',
            },
          ],
          warnings: ['Keep another browser signed in.'],
        }),
      ),
    );
    const jira = await panel('Tracker');
    await user.selectOptions(within(jira).getByLabelText('Backend'), 'jira');
    await user.click(within(jira).getByRole('button', { name: 'Check these settings' }));
    const project = await within(jira).findByLabelText('Project key');
    await waitFor(() => expect(project).toHaveAttribute('aria-invalid', 'true'));
    expect(within(jira).getByText('must be a Jira project key such as CLAIM')).toBeInTheDocument();
    expect(
      within(jira).getByLabelText('Name of the secret that holds the Jira token'),
    ).toHaveAccessibleDescription(/Add it under Secrets first/);
    expect(within(jira).getByRole('alert')).toHaveTextContent('cannot be saved yet');
    expect(within(jira).getByText('Keep another browser signed in.')).toBeInTheDocument();
  });

  it('says what is wrong with the status map beside the map, in words, so "what to fix is shown below" is true', async () => {
    const user = userEvent.setup();
    start(reads(), () =>
      jsonResponse(
        200,
        check({
          ok: false,
          problems: [
            {
              path: 'tracker.statusMap',
              message: 'Choose a stage for at least one Jira status. Use "Read statuses from Jira".',
            },
          ],
        }),
      ),
    );
    const jira = await panel('Tracker');
    await user.selectOptions(within(jira).getByLabelText('Backend'), 'jira');
    await user.click(within(jira).getByRole('button', { name: 'Check these settings' }));
    const map = within(jira).getByRole('group', { name: 'Jira statuses and their stages' });
    expect(await within(map).findByText(/Choose a stage for at least one Jira status/)).toBeInTheDocument();
    expect(map).toHaveAccessibleDescription(/Choose a stage for at least one Jira status/);
  });

  it('reads the statuses from Jira with what is typed, puts a stage on each, and saves the map with the rest', async () => {
    const user = userEvent.setup();
    const sent = start(reads(), (one) => {
      if (one.url.endsWith('/jira-statuses')) {
        return jsonResponse(200, {
          statuses: [
            { status: 'To Do', stage: 'ready' },
            { status: 'In Progress', stage: 'in-build' },
            { status: 'Parked', stage: null },
          ],
          map: { 'To Do': 'ready', 'In Progress': 'in-build' },
          unplaced: ['Parked'],
        });
      }
      return one.url.endsWith('/check')
        ? jsonResponse(200, check())
        : jsonResponse(200, view({ version: 2 }));
    });
    const jira = await panel('Tracker');
    await user.selectOptions(within(jira).getByLabelText('Backend'), 'jira');
    await user.type(within(jira).getByLabelText('Jira address'), 'https://acme.atlassian.example');
    await user.type(within(jira).getByLabelText('Project key'), 'ABC');
    await user.selectOptions(
      within(jira).getByLabelText('Name of the secret that holds the Jira email'),
      'JIRA_EMAIL',
    );
    await user.selectOptions(
      within(jira).getByLabelText('Name of the secret that holds the Jira token'),
      'JIRA_TOKEN',
    );
    await user.click(within(jira).getByRole('button', { name: 'Read statuses from Jira' }));
    expect(await within(jira).findByText(/These have no stage yet.*Parked/)).toBeInTheDocument();
    // What was typed was sent to be read, and nothing was saved by reading.
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      method: 'POST',
      url: '/api/tenant-settings/jira-statuses',
      body: {
        baseUrl: 'https://acme.atlassian.example',
        projectKey: 'ABC',
        auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
      },
    });
    expect(within(jira).getByLabelText('Jira status, row 1')).toHaveValue('To Do');
    expect(within(jira).getByLabelText('Stage for To Do')).toHaveValue('ready');
    expect(within(jira).getByLabelText('Stage for Parked')).toHaveValue('');
    // The person chooses a stage for the one that had none, and takes out one they do not want.
    await user.selectOptions(within(jira).getByLabelText('Stage for Parked'), 'backlog');
    await user.click(within(jira).getByRole('button', { name: 'Remove To Do' }));
    await user.click(within(jira).getByRole('button', { name: 'Check these settings' }));
    expect(await within(jira).findByText('Checked. You can save.')).toBeInTheDocument();
    await user.click(within(jira).getByRole('button', { name: 'Save' }));
    expect(await within(jira).findByText('Saved. Jira is now in use.')).toBeInTheDocument();
    expect(sent[2]?.body).toMatchObject({
      sections: { tracker: { statusMap: { 'In Progress': 'in-build', Parked: 'backlog' } } },
    });
  });

  it('chooses the project and the owning team field from lists read with the saved secrets, and reads the team ids', async () => {
    const user = userEvent.setup();
    const sent = start(reads(), (one) => {
      const body = one.body as { what?: string } | undefined;
      if (one.url.endsWith('/jira-list')) {
        if (body?.what === 'projects') {
          return jsonResponse(200, { what: 'projects', projects: [{ key: 'RAN', name: 'Rangefinder' }] });
        }
        if (body?.what === 'fields') {
          return jsonResponse(200, {
            what: 'fields',
            fields: [{ id: 'customfield_10001', name: 'Team', kind: 'team' }],
          });
        }
        return jsonResponse(200, { what: 'teams', teams: [{ name: 'Alpha', id: 'uuid-1' }] });
      }
      return jsonResponse(200, check());
    });
    const jira = await panel('Tracker');
    await user.selectOptions(within(jira).getByLabelText('Backend'), 'jira');
    // Nothing is read until the secrets are chosen, and the box says so.
    await user.type(within(jira).getByLabelText('Jira address'), 'https://acme.atlassian.example');
    await user.click(within(jira).getByRole('button', { name: 'Choose the project from Jira' }));
    expect(
      await within(jira).findByText(/Choose the secrets that hold the Jira email and token/),
    ).toBeInTheDocument();
    expect(sent).toHaveLength(0);
    await user.selectOptions(
      within(jira).getByLabelText('Name of the secret that holds the Jira email'),
      'JIRA_EMAIL',
    );
    await user.selectOptions(
      within(jira).getByLabelText('Name of the secret that holds the Jira token'),
      'JIRA_TOKEN',
    );
    await user.click(within(jira).getByRole('button', { name: 'Choose the project from Jira' }));
    await user.selectOptions(await within(jira).findByLabelText('Project'), 'RAN');
    expect(within(jira).getByLabelText('Project key')).toHaveValue('RAN');
    await user.click(within(jira).getByRole('button', { name: 'Choose the owning team field from Jira' }));
    await user.selectOptions(await within(jira).findByLabelText('Owning team field'), 'customfield_10001');
    await user.click(within(jira).getByRole('button', { name: 'Read the teams and their ids' }));
    expect(await within(jira).findByText(/Read 1 team, 1 with an id/)).toBeInTheDocument();
    expect(sent.at(-1)).toMatchObject({
      url: '/api/tenant-settings/jira-list',
      body: { what: 'teams', projectKey: 'RAN', owningTeamField: 'customfield_10001' },
    });
  });

  it('keeps a status added by hand when the statuses are read again, and a stage the person chose', async () => {
    const user = userEvent.setup();
    start(reads(), () =>
      jsonResponse(200, {
        statuses: [{ status: 'To Do', stage: 'ready' }],
        map: { 'To Do': 'ready' },
        unplaced: [],
      }),
    );
    const jira = await panel('Tracker');
    await user.selectOptions(within(jira).getByLabelText('Backend'), 'jira');
    await user.click(within(jira).getByRole('button', { name: 'Add a status' }));
    await user.type(within(jira).getByLabelText('Jira status, row 1'), 'Review');
    await user.selectOptions(within(jira).getByLabelText('Stage for Review'), 'in-testing');
    await user.click(within(jira).getByRole('button', { name: 'Add a status' }));
    await user.type(within(jira).getByLabelText('Jira status, row 2'), 'to do');
    await user.selectOptions(within(jira).getByLabelText('Stage for to do'), 'in-build');
    await user.click(within(jira).getByRole('button', { name: 'Read statuses from Jira' }));
    expect(await within(jira).findByText(/Filled in from Jira/)).toBeInTheDocument();
    // "To Do" came from Jira with the stage the person gave it (names ignore letter case); "Review" stays.
    expect(within(jira).getByLabelText('Jira status, row 1')).toHaveValue('To Do');
    expect(within(jira).getByLabelText('Stage for To Do')).toHaveValue('in-build');
    expect(within(jira).getByLabelText('Jira status, row 2')).toHaveValue('Review');
    expect(within(jira).getByLabelText('Stage for Review')).toHaveValue('in-testing');
  });

  it('says why the statuses could not be read, and leaves the list as it was', async () => {
    const user = userEvent.setup();
    start(reads(), () =>
      jsonResponse(503, {
        error: 'jira_unreachable',
        issues: [{ path: 'tracker', message: 'Jira did not accept the account. Check the email and token.' }],
      }),
    );
    const jira = await panel('Tracker');
    await user.selectOptions(within(jira).getByLabelText('Backend'), 'jira');
    await user.click(within(jira).getByRole('button', { name: 'Read statuses from Jira' }));
    const alert = await within(jira).findByText(/could not be read/);
    expect(alert).toHaveTextContent('Jira did not accept the account');
    expect(within(jira).queryByLabelText('Jira status, row 1')).not.toBeInTheDocument();
  });

  it('shows the statuses a connected tenant already maps, and keeps them when other things are changed', async () => {
    const user = userEvent.setup();
    const sent = start(
      reads({
        '/api/tenant-settings': view({
          sections: {
            ...view().sections,
            tracker: {
              kind: 'jira',
              baseUrl: 'https://acme.atlassian.example',
              projectKey: 'ABC',
              auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
              statusMap: { Done: 'released' },
              owningTeamField: 'customfield_10001',
            },
          },
        }),
      }),
      () => jsonResponse(200, check()),
    );
    const jira = await panel('Tracker');
    expect(within(jira).getByLabelText('Jira status, row 1')).toHaveValue('Done');
    expect(within(jira).getByLabelText('Stage for Done')).toHaveValue('released');
    await user.clear(within(jira).getByLabelText('Project key'));
    await user.type(within(jira).getByLabelText('Project key'), 'XYZ');
    await user.click(within(jira).getByRole('button', { name: 'Check these settings' }));
    await within(jira).findByText('Checked. You can save.');
    expect(sent[0]?.body).toMatchObject({
      sections: {
        tracker: { projectKey: 'XYZ', statusMap: { Done: 'released' }, owningTeamField: 'customfield_10001' },
      },
    });
  });

  it('GitHub and Confluence have a box for everything they need: what is missing is said beside that box', async () => {
    const user = userEvent.setup();
    start(reads(), (one) =>
      jsonResponse(
        200,
        check(
          one.body !== undefined && JSON.stringify(one.body).includes('github')
            ? {
                ok: false,
                problems: [
                  { path: 'sourceControl.repos', message: 'must list at least one repository' },
                  { path: 'sourceControl.tokenEnv', message: 'must be the name of an environment variable' },
                ],
              }
            : {
                ok: false,
                problems: [
                  {
                    path: 'documents.allowedSpaces',
                    message: 'needs at least one space: with none, no page could be read',
                  },
                  { path: 'documents.emailEnv', message: 'must be the name of an environment variable' },
                ],
              },
        ),
      ),
    );
    const github = await panel('Source control');
    await user.selectOptions(within(github).getByLabelText('Backend'), 'github');
    await user.click(within(github).getByRole('button', { name: 'Check these settings' }));
    const repos = await within(github).findByLabelText('Repositories, one on each line');
    await waitFor(() => expect(repos).toHaveAttribute('aria-invalid', 'true'));
    expect(repos).toHaveAccessibleDescription(/must list at least one repository/);
    expect(within(github).getByLabelText('Name of the secret that holds the GitHub token')).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    const confluence = await panel('Documents');
    await user.selectOptions(within(confluence).getByLabelText('Backend'), 'confluence');
    await user.click(within(confluence).getByRole('button', { name: 'Check these settings' }));
    const spaces = await within(confluence).findByLabelText(
      'Spaces pages may be read from, one on each line',
    );
    await waitFor(() => expect(spaces).toHaveAttribute('aria-invalid', 'true'));
    expect(spaces).toHaveAccessibleDescription(/needs at least one space/);
    expect(
      within(confluence).getByLabelText('Name of the secret that holds the account email'),
    ).toHaveAttribute('aria-invalid', 'true');
    // Nothing is left unsaid beneath the boxes.
    expect(within(github).queryByRole('list')).not.toBeInTheDocument();
  });

  it('the flag service is a panel of its own: LaunchDarkly is chosen, its secret is named and never held, and a project is needed', async () => {
    const user = userEvent.setup();
    const sent = start(reads(), (one) =>
      one.url.endsWith('/check')
        ? jsonResponse(200, check({ changed: ['flagService'] }))
        : jsonResponse(200, view({ version: 2 })),
    );
    const flags = await panel('Flag service');
    expect(within(flags).getByText(/never switches a flag/)).toBeInTheDocument();
    await user.selectOptions(within(flags).getByLabelText('Backend'), 'launchdarkly');
    await user.selectOptions(
      within(flags).getByLabelText('Name of the secret that holds the access token'),
      'LD_TOKEN',
    );
    await user.type(within(flags).getByLabelText('Project key'), 'claims');
    await user.click(within(flags).getByRole('button', { name: 'Check these settings' }));
    await within(flags).findByText('Checked. You can save.');
    expect(sent[0]?.body).toMatchObject({
      sections: { flagService: { kind: 'launchdarkly', tokenEnv: 'LD_TOKEN', projectKey: 'claims' } },
    });
    expect(JSON.stringify(sent[0]?.body)).not.toContain('"value"');
  });

  it('the agent is a panel of its own: only a secret kept as a model key is offered, and the key is never held', async () => {
    const user = userEvent.setup();
    const sent = start(reads(), (one) =>
      one.url.endsWith('/check')
        ? jsonResponse(200, check({ changed: ['agent'] }))
        : jsonResponse(200, view({ version: 2 })),
    );
    const agent = await panel('Agent');
    await user.selectOptions(within(agent).getByLabelText('Backend'), 'api');
    const key = within(agent).getByLabelText("Name of the secret that holds the model's key");
    const offered = within(key)
      .getAllByRole('option')
      .map((one) => one.textContent);
    expect(offered).toContain('MODEL_KEY');
    expect(offered).not.toContain('JIRA_TOKEN');
    await user.selectOptions(key, 'MODEL_KEY');
    await user.type(within(agent).getByLabelText("The model's id"), 'a-model-id');
    await user.click(within(agent).getByRole('button', { name: 'Check these settings' }));
    await within(agent).findByText('Checked. You can save.');
    expect(sent[0]?.body).toMatchObject({
      sections: { agent: { kind: 'api', apiKeyEnv: 'MODEL_KEY', model: 'a-model-id' } },
    });
    expect(JSON.stringify(sent[0]?.body)).not.toContain('"value"');
  });

  it('will not save a change to sign-in until it has been checked, and again if it is changed after', async () => {
    const user = userEvent.setup();
    const sent = start(reads(), (one) =>
      one.url.endsWith('/check')
        ? jsonResponse(200, check({ changed: ['identity'], signIn: 'checked' }))
        : jsonResponse(200, view({ version: 2 })),
    );
    const sign = await panel('Sign-in');
    await user.type(within(sign).getByLabelText('Provider address (issuer)'), 'https://idp.example');
    await user.type(within(sign).getByLabelText('Client id'), 'client-1');
    await user.selectOptions(
      within(sign).getByLabelText('Name of the secret that holds the client secret'),
      'CLIENT_SECRET',
    );
    await user.selectOptions(
      within(sign).getByLabelText('Name of the secret that signs sessions'),
      'SESSION_SECRET',
    );
    await user.click(within(sign).getByRole('button', { name: 'Save' }));
    expect(await within(sign).findByRole('alert')).toHaveTextContent('Check these settings first');
    expect(sent).toHaveLength(0);
    await user.click(within(sign).getByRole('button', { name: 'Check these settings' }));
    expect(
      await within(sign).findByText('Checked. The sign-in provider answered. You can save.'),
    ).toBeInTheDocument();
    await user.type(within(sign).getByLabelText('Client id'), '2');
    await user.click(within(sign).getByRole('button', { name: 'Save' }));
    expect(await within(sign).findByRole('alert')).toHaveTextContent('Check these settings first');
    expect(sent.map((one) => one.method)).toEqual(['POST']);
    await user.click(within(sign).getByRole('button', { name: 'Check these settings' }));
    await within(sign).findByText('Checked. The sign-in provider answered. You can save.');
    await user.click(within(sign).getByRole('button', { name: 'Save' }));
    await within(sign).findByText('Saved. Sign-in is now in use.');
    const saved = sent.at(-1)?.body as { sections: { identity: Record<string, unknown> } };
    expect(saved.sections.identity).toMatchObject({
      kind: 'oidc',
      issuer: 'https://idp.example',
      clientId: 'client-12',
    });
    // Never a value of a secret: only the names.
    expect(JSON.stringify(sent)).not.toContain(SECRET_VALUE);
  });

  it('saves the admins as a list, and tells the person when someone else changed things first', async () => {
    const user = userEvent.setup();
    start(reads(), () => jsonResponse(409, { error: 'stale' }));
    const admins = await panel('Admins');
    const box = within(admins).getByLabelText('Admin email addresses, one on each line');
    await user.clear(box);
    await user.type(box, 'a@acme.example{enter}b@acme.example');
    await user.click(within(admins).getByRole('button', { name: 'Save' }));
    expect(await within(admins).findByRole('alert')).toHaveTextContent('Someone else changed these settings');
  });

  it('says in plain words when another organisation already signs in with the same provider and client id', async () => {
    const user = userEvent.setup();
    start(reads(), () => jsonResponse(409, { error: 'identity_clash' }));
    const admins = await panel('Admins');
    const box = within(admins).getByLabelText('Admin email addresses, one on each line');
    await user.clear(box);
    await user.type(box, 'a@acme.example');
    await user.click(within(admins).getByRole('button', { name: 'Save' }));
    expect(await within(admins).findByRole('alert')).toHaveTextContent(
      'Another organisation on this server already signs in with this provider and client id',
    );
  });

  it('turns parts on and off', async () => {
    const user = userEvent.setup();
    const sent = start(reads(), () => jsonResponse(200, view({ version: 2 })));
    const modules = await panel('Parts that are on');
    await user.click(within(modules).getByRole('checkbox', { name: 'Review' }));
    await user.click(within(modules).getByRole('checkbox', { name: 'Plan' }));
    await user.click(within(modules).getByRole('button', { name: 'Save' }));
    await within(modules).findByText('Saved. Parts that are on is now in use.');
    expect(sent[0]?.body).toMatchObject({
      sections: { modules: { plan: false, review: true, boardSummary: false } },
    });
  });

  it('selects and clears every part at once', async () => {
    const user = userEvent.setup();
    start(reads());
    const modules = await panel('Parts that are on');
    await user.click(within(modules).getByRole('button', { name: 'Select all' }));
    for (const box of within(modules).getAllByRole('checkbox')) expect(box).toBeChecked();
    await user.click(within(modules).getByRole('button', { name: 'Clear all' }));
    for (const box of within(modules).getAllByRole('checkbox')) expect(box).not.toBeChecked();
  });

  it('marks a section that is set up with a tick, and folds it away', async () => {
    const user = userEvent.setup();
    start(
      reads({
        '/api/tenant-settings': view({
          sections: { ...view().sections, sourceControl: { kind: 'github', tokenEnv: 'GH_TOKEN' } },
        }),
      }),
    );
    const code = await panel('Source control');
    expect(within(code).getByRole('img', { name: 'Set up' })).toBeInTheDocument();
    const change = within(code).getByRole('button', { name: 'Change' });
    expect(change).toHaveAttribute('aria-expanded', 'false');
    await user.click(change);
    expect(within(code).getByRole('button', { name: 'Fold away' })).toHaveAttribute('aria-expanded', 'true');
    // A section that is not set up has no tick and nothing to fold.
    expect(within(await panel('Tracker')).queryByRole('img', { name: 'Set up' })).toBeNull();
  });

  it('chooses a secret from the ones that are set, and says where to get one in a pop-up', async () => {
    const user = userEvent.setup();
    start(reads());
    const jira = await panel('Tracker');
    await user.selectOptions(within(jira).getByLabelText('Backend'), 'jira');
    const token = within(jira).getByLabelText('Name of the secret that holds the Jira token');
    expect(token.tagName).toBe('SELECT');
    const options = within(token)
      .getAllByRole('option')
      .map((one) => one.textContent);
    expect(options).toContain('JIRA_TOKEN');
    // A token kept for cloning repos is a connection's token too, so it is offered; a model's key is not.
    expect(options).toContain('CLONE_TOKEN');
    expect(options).not.toContain('MODEL_KEY');
    expect(options[0]).toBe('Choose a secret');
    await user.click(within(jira).getAllByRole('button', { name: 'How do I get this?' })[1] as HTMLElement);
    const help = await screen.findByRole('dialog', { name: 'A Jira API token' });
    expect(within(help).getByText(/id\.atlassian\.com/)).toBeInTheDocument();
    await user.click(within(help).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('lists the repositories the GitHub token can see, to tick from, and saves the ticked ones', async () => {
    const user = userEvent.setup();
    const sent = start(reads(), (one) =>
      one.url.endsWith('/github-repos')
        ? jsonResponse(200, { repos: ['acme/api', 'acme/web', 'other/tool'], cut: false })
        : one.url.endsWith('/check')
          ? jsonResponse(200, check())
          : jsonResponse(200, view({ version: 2 })),
    );
    const code = await panel('Source control');
    await user.selectOptions(within(code).getByLabelText('Backend'), 'github');
    // Asked for before a token is chosen, it says what is missing and asks GitHub nothing.
    await user.click(within(code).getByRole('button', { name: 'Load repositories from GitHub' }));
    expect(await within(code).findByRole('alert')).toHaveTextContent(
      'Choose the secret that holds the GitHub token',
    );
    expect(sent).toEqual([]);
    await user.selectOptions(
      within(code).getByLabelText('Name of the secret that holds the GitHub token'),
      'DEP_TOKEN',
    );
    await user.click(within(code).getByRole('button', { name: 'Load repositories from GitHub' }));
    const list = await within(code).findByRole('group', {
      name: 'Choose the repositories Rangefinder may look at',
    });
    expect(sent[0]?.body).toEqual({ apiUrl: 'https://api.github.com', tokenEnv: 'DEP_TOKEN' });
    await user.click(within(list).getByRole('checkbox', { name: 'acme/api' }));
    await user.click(within(list).getByRole('checkbox', { name: 'other/tool' }));
    expect(within(code).getByLabelText('Repositories, one on each line')).toHaveValue('acme/api\nother/tool');
    // Filtered to one owner, "choose all shown" takes only those.
    await user.type(within(list).getByLabelText('Filter the list'), 'acme/');
    await user.click(within(list).getByRole('button', { name: 'Choose all shown' }));
    expect(within(code).getByLabelText('Repositories, one on each line')).toHaveValue(
      'acme/api\nother/tool\nacme/web',
    );
    await user.click(within(list).getByRole('button', { name: 'Clear all shown' }));
    expect(within(code).getByLabelText('Repositories, one on each line')).toHaveValue('other/tool');
    // A chosen repository the token cannot list stays shown, so it can be unticked.
    await user.clear(within(code).getByLabelText('Repositories, one on each line'));
    await user.type(within(code).getByLabelText('Repositories, one on each line'), 'hidden/repo');
    const extra = await within(code).findByRole('checkbox', { name: 'hidden/repo' });
    await user.click(extra);
    expect(within(code).getByLabelText('Repositories, one on each line')).toHaveValue('');
  });

  it('says why the repositories could not be read, and changes nothing', async () => {
    const user = userEvent.setup();
    start(reads(), (one) =>
      one.url.endsWith('/github-repos')
        ? jsonResponse(503, {
            error: 'github_unreachable',
            issues: [
              {
                path: 'sourceControl',
                message:
                  'GitHub did not accept the token. Check that it is current and can read repositories.',
              },
            ],
          })
        : jsonResponse(200, view()),
    );
    const code = await panel('Source control');
    await user.selectOptions(within(code).getByLabelText('Backend'), 'github');
    await user.selectOptions(
      within(code).getByLabelText('Name of the secret that holds the GitHub token'),
      'DEP_TOKEN',
    );
    await user.click(within(code).getByRole('button', { name: 'Load repositories from GitHub' }));
    expect(await within(code).findByRole('alert')).toHaveTextContent(/GitHub did not accept the token/);
    expect(within(code).queryByRole('group', { name: /Choose the repositories/ })).toBeNull();
  });

  it('does not ask GitHub, and says which secret is missing, when the named token is not saved', async () => {
    const user = userEvent.setup();
    const sent = start(
      reads({
        '/api/tenant-settings': view({
          sections: { ...view().sections, sourceControl: { kind: 'github', tokenEnv: 'GONE_TOKEN' } },
        }),
      }),
    );
    const code = await panel('Source control');
    await user.click(within(code).getByRole('button', { name: 'Load repositories from GitHub' }));
    expect(await within(code).findByRole('alert')).toHaveTextContent(
      'The secret GONE_TOKEN is not saved yet. Add it under Secrets first.',
    );
    expect(sent.filter((one) => one.url.endsWith('/github-repos'))).toHaveLength(0);
  });

  it('gives no tick, and says which secret is missing, while the saved connections are not in use', async () => {
    start(
      reads({
        '/api/tenant-settings': view({
          notRunning:
            'A saved setting names a secret that is not set (GH_TOKEN, named by sourceControl.tokenEnv).',
          sections: { ...view().sections, sourceControl: { kind: 'github', tokenEnv: 'GH_TOKEN' } },
        }),
      }),
    );
    const code = await panel('Source control');
    expect(within(code).queryByRole('img', { name: 'Set up' })).toBeNull();
    expect(await screen.findByText(/GH_TOKEN, named by sourceControl\.tokenEnv/)).toBeInTheDocument();
    expect(screen.getByText(/showing sample data/)).toBeInTheDocument();
  });

  it('goes back one change, and lists the earlier versions without any value', async () => {
    const user = userEvent.setup();
    const history = [
      {
        seq: 2,
        at: '2026-12-01T10:30:00.000Z',
        by: { name: 'Bo Boss', email: 'boss@acme.example' },
        sections: ['tracker', 'admins'],
      },
      {
        seq: 1,
        at: '2026-11-30T09:00:00.000Z',
        by: { name: 'Cy', email: 'cy@acme.example' },
        sections: ['identity'],
      },
    ];
    const sent = start(reads({ '/api/tenant-settings': view({ version: 3, history }) }), () =>
      jsonResponse(200, view({ version: 4, history })),
    );
    const earlier = await panel('Earlier settings');
    expect(within(earlier).getByText('Jira, Admins')).toBeInTheDocument();
    expect(within(earlier).getByText('Sign-in')).toBeInTheDocument();
    await user.click(within(earlier).getByRole('button', { name: 'Go back one change' }));
    await within(earlier).findByText('Put back. The settings from before that change are in use again.');
    expect(sent[0]).toMatchObject({
      method: 'POST',
      url: '/api/tenant-settings/revert',
      body: { version: 3 },
    });
    await user.click(
      within(earlier).getByRole('button', {
        name: 'Put these back: the settings from before the change at 2026-11-30 09:00 UTC',
      }),
    );
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.body).toEqual({ seq: 1, version: 4 });
  });

  it('keeps the platform sign-in selectable, shows Members for it, and saves the members lists', async () => {
    const user = userEvent.setup();
    const platformView = view({
      sections: { ...view().sections, identity: { kind: 'platform', sessionHours: 8 } },
    });
    const sent = start(reads({ '/api/tenant-settings': platformView }), () =>
      jsonResponse(200, platformView),
    );
    const sign = await panel('Sign-in');
    expect(within(sign).getByLabelText('How people sign in')).toHaveValue('platform');
    expect(within(sign).queryByLabelText('Provider address (issuer)')).not.toBeInTheDocument();
    const members = await panel('Members');
    await user.type(
      within(members).getByLabelText('Everyone at these email domains, one on each line'),
      'globex.example',
    );
    await user.click(within(members).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(sent.length).toBeGreaterThan(0));
    const body = sent.at(-1)?.body as { sections: { members: unknown } };
    expect(body.sections.members).toEqual({ emails: [], domains: ['globex.example'] });
    await user.selectOptions(within(sign).getByLabelText('How people sign in'), 'oidc');
    expect(within(sign).getByLabelText('Provider address (issuer)')).toBeInTheDocument();
  });

  it('says plainly where the settings are kept in a file, and where only admins may', async () => {
    mockFetch(jsonResponse(404, { error: 'not_available' }));
    render(
      <MemoryRouter>
        <TenantSettingsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/not changed from the app on this server/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('says only an admin can change these, to anyone else', async () => {
    mockFetch(jsonResponse(403, { error: 'not_admin' }));
    render(
      <MemoryRouter>
        <TenantSettingsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Only an admin can change these settings.')).toBeInTheDocument();
  });
});

describe('the Settings page, on a shared server', () => {
  const settingsReads = {
    '/api/settings': {
      admin: true,
      demo: false,
      store: { configured: true, problem: null },
      problems: [],
      settings: [],
      serverDraft: null,
    },
    '/api/secrets': { secrets: [] },
    '/api/audit': { entries: [] },
  };
  const open = async (on: boolean) => {
    const fetchMock = mockFetch();
    fetchMock.mockImplementation(async (input) => {
      const body = (settingsReads as Record<string, unknown>)[String(input)];
      return body === undefined ? jsonResponse(404, { error: 'not_found' }) : jsonResponse(200, body);
    });
    render(
      <MemoryRouter>
        <TenantSettingsContext.Provider value={on}>
          <SettingsPage />
        </TenantSettingsContext.Provider>
      </MemoryRouter>,
    );
  };

  it('points to Connections, and no longer says everything else is only in the file', async () => {
    await open(true);
    expect(await screen.findByRole('link', { name: 'Connections' })).toHaveAttribute(
      'href',
      '/settings/connections',
    );
    expect(screen.queryByText(/Everything else, such as/)).not.toBeInTheDocument();
  });

  it('with one config file, is as it was', async () => {
    await open(false);
    expect(await screen.findByText(/Everything else, such as/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Connections' })).not.toBeInTheDocument();
  });
});

describe('Settings, Connections: choosing a backend', () => {
  it('lists every backend that exists as a choice, with none marked "Not available yet"', async () => {
    start(reads());
    const code = await panel('Source control');
    expect(within(code).queryByRole('option', { name: /Not available yet/ })).not.toBeInTheDocument();
    expect(within(code).getByRole('option', { name: 'GitHub' })).toBeEnabled();
    expect(within(code).getByRole('option', { name: 'Azure Repos' })).toBeEnabled();
    expect(within(code).getByRole('option', { name: 'GitLab' })).toBeEnabled();
    expect(within(code).getByRole('option', { name: 'Bitbucket Cloud' })).toBeEnabled();
    // The sample data is not offered where it is not in use.
    expect(within(code).queryByRole('option', { name: 'Sample data' })).not.toBeInTheDocument();
    const work = await panel('Tracker');
    expect(within(work).queryByRole('option', { name: /Not available yet/ })).not.toBeInTheDocument();
    expect(within(work).getByRole('option', { name: 'Azure Boards' })).toBeEnabled();
    expect(within(work).getByRole('option', { name: 'Jira Server or Data Center' })).toBeEnabled();
  });

  it('still lists a planned backend disabled, marked "Not available yet", and cannot choose it', async () => {
    const user = userEvent.setup();
    // A kind of a made-up name stands in: the registry holds none that is planned.
    const withPlanned = {
      ...BACKENDS,
      tracker: {
        ...BACKENDS.tracker,
        kinds: [...BACKENDS.tracker.kinds, planned('future-tracker', 'Future Tracker')],
      },
    };
    start(reads({ '/api/tenant-settings': view({ backends: withPlanned }) }));
    const work = await panel('Tracker');
    const choice = within(work).getByLabelText('Backend') as HTMLSelectElement;
    const was = choice.value;
    await user.selectOptions(choice, 'future-tracker');
    expect(choice).toHaveValue(was);
    expect(within(work).getByRole('option', { name: 'Future Tracker (Not available yet)' })).toBeDisabled();
    expect(within(work).getByRole('option', { name: 'Azure Boards' })).toBeEnabled();
  });

  it('names the panel by the part, and the earlier-settings label by the backend saved for it', async () => {
    const history = [
      {
        seq: 1,
        at: '2026-12-01T10:30:00.000Z',
        by: { name: 'Bo Boss', email: 'boss@acme.example' },
        sections: ['tracker', 'admins'],
      },
    ];
    const base = view();
    start(
      reads({
        '/api/tenant-settings': view({
          history,
          sections: {
            ...base.sections,
            tracker: {
              kind: 'jira-server',
              baseUrl: 'https://jira.example.com',
              projectKey: 'CLAIM',
              tokenEnv: 'JS_TOKEN',
            },
          },
        }),
      }),
    );
    // The heading is the part, not the product; the backend is chosen inside it.
    expect(await panel('Tracker')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Jira Server or Data Center' })).not.toBeInTheDocument();
    const earlier = await panel('Earlier settings');
    expect(within(earlier).getByText('Jira Server or Data Center, Admins')).toBeInTheDocument();
  });

  it('shows the settings of the chosen kind only, from the description the server gave', async () => {
    const user = userEvent.setup();
    start(reads());
    const chat = await panel('Chat posts');
    expect(within(chat).queryByLabelText(/Name of the secret that holds the webhook address/)).toBeNull();
    await user.selectOptions(within(chat).getByLabelText('Backend'), 'webhook');
    expect(
      within(chat).getByLabelText('Name of the secret that holds the webhook address'),
    ).toBeInTheDocument();
    expect(within(chat).getByLabelText('Format of the post (optional)')).toBeInTheDocument();
    await user.selectOptions(within(chat).getByLabelText('Backend'), 'teams');
    expect(within(chat).queryByLabelText(/Format of the post/)).toBeNull();
    expect(
      within(chat).getByLabelText('Name of the secret that holds the webhook address'),
    ).toBeInTheDocument();
  });

  it('alerts and measures can be left out, or Prometheus chosen with only its address and the name of a secret', async () => {
    const user = userEvent.setup();
    const sent = start(reads(), () => jsonResponse(200, view({ version: 2 })));
    const panelOf = await panel('Alerts and measures');
    expect(within(panelOf).getByLabelText('Backend')).toHaveValue('none');
    await user.selectOptions(within(panelOf).getByLabelText('Backend'), 'prometheus');
    await user.type(within(panelOf).getByLabelText('Prometheus address'), 'https://metrics.acme.example');
    await user.selectOptions(
      within(panelOf).getByLabelText('Name of the secret that holds a bearer token (optional)'),
      'PROM_TOKEN',
    );
    await user.click(within(panelOf).getByRole('button', { name: 'Save' }));
    expect(await within(panelOf).findByText('Saved. Alerts and measures is now in use.')).toBeInTheDocument();
    expect(sent.at(-1)?.body).toEqual({
      version: 1,
      sections: {
        observability: {
          kind: 'prometheus',
          baseUrl: 'https://metrics.acme.example',
          tokenEnv: 'PROM_TOKEN',
        },
      },
    });
  });

  it('sends only the chosen kind when the kind is switched, so nothing of the old one goes with it', async () => {
    const user = userEvent.setup();
    const sent = start(
      reads({
        '/api/tenant-settings': view({
          sections: {
            ...view().sections,
            notifier: { kind: 'webhook', urlEnv: 'HOOK_URL', format: 'teams' },
          },
        }),
      }),
      (one) =>
        one.url.endsWith('/check')
          ? jsonResponse(
              200,
              check({
                changed: ['notifier'],
                warnings: [
                  'Changing where posts go from Webhook to Microsoft Teams drops what was set for Webhook: Format of the post.',
                ],
              }),
            )
          : jsonResponse(200, view({ version: 2 })),
    );
    const chat = await panel('Chat posts');
    expect(within(chat).getByLabelText('Name of the secret that holds the webhook address')).toHaveValue(
      'HOOK_URL',
    );
    await user.selectOptions(within(chat).getByLabelText('Backend'), 'teams');
    await user.click(within(chat).getByRole('button', { name: 'Check these settings' }));
    expect(await within(chat).findByText(/drops what was set for Webhook/)).toBeInTheDocument();
    await user.click(within(chat).getByRole('button', { name: 'Save' }));
    expect(await within(chat).findByText('Saved. Chat posts is now in use.')).toBeInTheDocument();
    expect(sent[1]?.body).toEqual({
      version: 1,
      sections: { notifier: { kind: 'teams', urlEnv: '' } },
    });
  });

  it('Deployments can be left out, or read from GitHub: its own settings appear, the environments are optional, and turning it off sends null', async () => {
    const user = userEvent.setup();
    const sent = start(reads(), (one) =>
      one.url.endsWith('/check')
        ? jsonResponse(200, check({ changed: ['deployments'] }))
        : jsonResponse(200, view({ version: 2 })),
    );
    const box = await panel('Deployments');
    expect(within(box).queryByLabelText(/GitHub API address/)).toBeNull();
    await user.selectOptions(within(box).getByLabelText('Backend'), 'github');
    await user.type(within(box).getByLabelText('GitHub API address'), 'https://api.github.com');
    await user.selectOptions(
      within(box).getByLabelText('Name of the secret that holds the GitHub token'),
      'DEP_TOKEN',
    );
    await user.type(within(box).getByLabelText('Repositories, one on each line'), 'acme/service');
    expect(
      within(box).getByLabelText('Environments that are production, one on each line (optional)'),
    ).toBeInTheDocument();
    await user.click(within(box).getByRole('button', { name: 'Check these settings' }));
    await user.click(within(box).getByRole('button', { name: 'Save' }));
    expect(await within(box).findByText('Saved. Deployments is now in use.')).toBeInTheDocument();
    expect(sent[1]?.body).toEqual({
      version: 1,
      sections: {
        deployments: {
          kind: 'github',
          apiUrl: 'https://api.github.com',
          tokenEnv: 'DEP_TOKEN',
          repos: ['acme/service'],
        },
      },
    });
  });

  it('GitLab can be chosen for the code: its own settings appear, and a switch from GitHub starts empty and sends nothing of GitHub', async () => {
    const user = userEvent.setup();
    const sent = start(
      reads({
        '/api/tenant-settings': view({
          sections: {
            ...view().sections,
            sourceControl: {
              kind: 'github',
              apiUrl: 'https://api.github.com',
              tokenEnv: 'GH_TOKEN',
              repos: ['acme/service'],
            },
          },
        }),
      }),
      (one) =>
        one.url.endsWith('/check')
          ? jsonResponse(
              200,
              check({
                changed: ['sourceControl'],
                warnings: [
                  'Changing where your code is from GitHub to GitLab drops what was set for GitHub: GitHub API address; Name of the secret that holds the GitHub token; Repositories, one on each line. Secrets that were named stay under Secrets until you delete them, and nothing uses them any more.',
                ],
              }),
            )
          : jsonResponse(200, view({ version: 2 })),
    );
    const code = await panel('Source control');
    expect(within(code).getByLabelText('Repositories, one on each line')).toHaveValue('acme/service');
    await user.selectOptions(within(code).getByLabelText('Backend'), 'gitlab');
    // GitHub's own settings are gone from the page, and GitLab's start empty.
    expect(within(code).queryByLabelText('Repositories, one on each line')).toBeNull();
    expect(within(code).queryByLabelText('GitHub API address')).toBeNull();
    expect(within(code).getByLabelText('GitLab API address')).toHaveValue('');
    expect(within(code).getByLabelText('Name of the secret that holds the GitLab token')).toHaveValue('');
    await user.type(within(code).getByLabelText('GitLab API address'), 'https://gitlab.example/api/v4');
    await user.selectOptions(
      within(code).getByLabelText('Name of the secret that holds the GitLab token'),
      'GL_TOKEN',
    );
    await user.type(within(code).getByLabelText('Projects, one on each line'), 'acme/platform/service');
    await user.click(within(code).getByRole('button', { name: 'Check these settings' }));
    expect(await within(code).findByText(/drops what was set for GitHub/)).toBeInTheDocument();
    await user.click(within(code).getByRole('button', { name: 'Save' }));
    expect(await within(code).findByText('Saved. Source control is now in use.')).toBeInTheDocument();
    expect(sent[1]?.body).toEqual({
      version: 1,
      sections: {
        sourceControl: {
          kind: 'gitlab',
          baseUrl: 'https://gitlab.example/api/v4',
          tokenEnv: 'GL_TOKEN',
          repos: ['acme/platform/service'],
        },
      },
    });
  });

  it('Bitbucket can be chosen for the code: the username is optional and left out when empty, and the repositories are sent as lines', async () => {
    const user = userEvent.setup();
    const sent = start(reads(), (one) =>
      one.url.endsWith('/check') ? jsonResponse(200, check()) : jsonResponse(200, view({ version: 2 })),
    );
    const code = await panel('Source control');
    await user.selectOptions(within(code).getByLabelText('Backend'), 'bitbucket');
    await user.type(within(code).getByLabelText('Bitbucket API address'), 'https://api.bitbucket.org/2.0');
    await user.selectOptions(
      within(code).getByLabelText('Name of the secret that holds the Bitbucket token or app password'),
      'BB_TOKEN',
    );
    expect(
      within(code).getByLabelText('Name of the secret that holds the Bitbucket username (optional)'),
    ).toHaveValue('');
    await user.type(
      within(code).getByLabelText('Repositories, one on each line'),
      'acme/service{enter}acme/web',
    );
    await user.click(within(code).getByRole('button', { name: 'Save' }));
    expect(await within(code).findByText('Saved. Source control is now in use.')).toBeInTheDocument();
    expect(sent[sent.length - 1]?.body).toEqual({
      version: 1,
      sections: {
        sourceControl: {
          kind: 'bitbucket',
          baseUrl: 'https://api.bitbucket.org/2.0',
          tokenEnv: 'BB_TOKEN',
          repos: ['acme/service', 'acme/web'],
        },
      },
    });
  });

  it('Azure Repos can be chosen for the code: there is no user name to give, and the repositories are sent as lines', async () => {
    const user = userEvent.setup();
    const sent = start(reads(), (one) =>
      one.url.endsWith('/check') ? jsonResponse(200, check()) : jsonResponse(200, view({ version: 2 })),
    );
    const code = await panel('Source control');
    await user.selectOptions(within(code).getByLabelText('Backend'), 'azure-repos');
    await user.type(
      within(code).getByLabelText('Azure DevOps organisation address'),
      'https://dev.azure.com/example-organisation',
    );
    await user.selectOptions(
      within(code).getByLabelText('Name of the secret that holds the personal access token'),
      'AZ_TOKEN',
    );
    expect(within(code).queryByLabelText(/user ?name/i)).toBeNull();
    await user.type(
      within(code).getByLabelText('Repositories, one on each line'),
      'acme/service{enter}acme/web',
    );
    await user.click(within(code).getByRole('button', { name: 'Save' }));
    expect(await within(code).findByText('Saved. Source control is now in use.')).toBeInTheDocument();
    expect(sent[sent.length - 1]?.body).toEqual({
      version: 1,
      sections: {
        sourceControl: {
          kind: 'azure-repos',
          baseUrl: 'https://dev.azure.com/example-organisation',
          tokenEnv: 'AZ_TOKEN',
          repos: ['acme/service', 'acme/web'],
        },
      },
    });
  });

  it('says in words, next to the choice, what the server refused when a kind is refused', async () => {
    const user = userEvent.setup();
    start(reads(), () =>
      jsonResponse(
        200,
        check({
          ok: false,
          problems: [
            {
              path: 'sourceControl.kind',
              message: 'Bitbucket is not available yet, so it cannot be chosen or saved.',
            },
          ],
        }),
      ),
    );
    const code = await panel('Source control');
    await user.click(within(code).getByRole('button', { name: 'Check these settings' }));
    expect(within(code).getByLabelText('Backend')).toHaveAccessibleDescription(
      /Bitbucket is not available yet/,
    );
  });
});
