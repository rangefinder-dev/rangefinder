/**
 * What to tell a person who has to find a secret for a connection: where to get it and what to do with it.
 * Written from each service's own account pages as they were known in December 2026; a page may be renamed,
 * so every line says what is wanted and not only which button to press. Nothing here is a value.
 */
export interface SecretHelp {
  title: string;
  /** What this secret is, in a sentence. */
  what: string;
  /** Where to get it, one step to a line. */
  steps: readonly string[];
}

const SAVE =
  'Come back to Secrets at the top of this page, choose "Add or replace a secret", give it a name in capital letters (such as JIRA_TOKEN), choose "A connection" for what it is for, paste the value and save it.';
const THEN = 'Then choose its name here.';

const JIRA_EMAIL: SecretHelp = {
  title: 'The Jira account email',
  what: 'The email address of the Atlassian account Rangefinder reads Jira as.',
  steps: [
    'Use an account that can see the project, ideally one made for Rangefinder rather than a person.',
    'Copy its email address.',
    SAVE,
    THEN,
  ],
};

const JIRA_TOKEN: SecretHelp = {
  title: 'A Jira API token',
  what: 'A token that lets Rangefinder read Jira as that account. It can be withdrawn at any time.',
  steps: [
    'Sign in to Atlassian as the account whose email you chose, and open id.atlassian.com, Security, API tokens.',
    'Choose "Create API token", label it Rangefinder, and copy the value when it is shown. It cannot be shown again.',
    SAVE,
    THEN,
  ],
};

const JIRA_SERVER_PAT: SecretHelp = {
  title: 'A Jira personal access token',
  what: 'A token that lets Rangefinder read Jira Server or Data Center as an account. It can be withdrawn at any time.',
  steps: [
    'Sign in to Jira as the account to read as, and open your profile, Personal Access Tokens.',
    'Choose "Create token", name it Rangefinder, and copy the value when it is shown. It cannot be shown again.',
    SAVE,
    THEN,
  ],
};

const GITHUB_TOKEN: SecretHelp = {
  title: 'A GitHub token',
  what: 'A token that lets Rangefinder read repositories and pull requests. It only ever reads.',
  steps: [
    'In GitHub, open Settings, Developer settings, Personal access tokens, and choose a fine-grained token.',
    'Choose the organisation that owns the repositories, and "Only select repositories" or all of them.',
    'Give read-only access to Contents, Pull requests, Metadata, and Checks (and Deployments if you use them). Give nothing with write.',
    'Generate the token and copy it when it is shown. It cannot be shown again.',
    SAVE,
    THEN,
  ],
};

const GITLAB_TOKEN: SecretHelp = {
  title: 'A GitLab token',
  what: 'A token that lets Rangefinder read projects and merge requests. It only ever reads.',
  steps: [
    'In GitLab, open your profile, Access tokens (or the project or group, Settings, Access tokens).',
    'Give it a name such as Rangefinder and the read_api scope only.',
    'Create it and copy the value when it is shown. It cannot be shown again.',
    SAVE,
    THEN,
  ],
};

const BITBUCKET_TOKEN: SecretHelp = {
  title: 'A Bitbucket token or app password',
  what: 'A credential that lets Rangefinder read repositories and pull requests. It only ever reads.',
  steps: [
    'In Bitbucket, open Personal settings, then App passwords (or Access tokens for a repository).',
    'Create one with read access to Repositories and Pull requests only, and copy it when it is shown.',
    SAVE,
    'Save the username it belongs to as a secret as well.',
    THEN,
  ],
};

const AZURE_PAT: SecretHelp = {
  title: 'An Azure DevOps personal access token',
  what: 'A token that lets Rangefinder read work items or repositories. It only ever reads.',
  steps: [
    'In Azure DevOps, open User settings, Personal access tokens, and choose New token.',
    'Choose your organisation, and read-only scopes: Work Items (Read) for boards, Code (Read) for repositories.',
    'Create it and copy the value when it is shown. It cannot be shown again.',
    SAVE,
    THEN,
  ],
};

const CONFLUENCE_EMAIL: SecretHelp = {
  title: 'The Confluence account email',
  what: 'The email address of the Atlassian account Rangefinder reads Confluence as.',
  steps: ['Copy the email address of an account that can read the spaces you list.', SAVE, THEN],
};

const CONFLUENCE_TOKEN: SecretHelp = {
  title: 'A Confluence API token',
  what: 'An Atlassian API token for that account. The same kind of token Jira uses.',
  steps: [
    'Sign in to Atlassian as that account and open id.atlassian.com, Security, API tokens.',
    'Choose "Create API token", label it Rangefinder, and copy the value when it is shown.',
    SAVE,
    THEN,
  ],
};

const LAUNCHDARKLY_TOKEN: SecretHelp = {
  title: 'A LaunchDarkly access token',
  what: 'A token that lets Rangefinder read flags. It only ever reads.',
  steps: [
    'In LaunchDarkly, open Organization settings, Authorization, Access tokens, and choose "Create token".',
    'Give it the Reader role, and copy the value when it is shown. It cannot be shown again.',
    SAVE,
    THEN,
  ],
};

const SLACK_WEBHOOK: SecretHelp = {
  title: 'A Slack incoming webhook address',
  what: 'An address that Rangefinder posts to. Anyone who has it can post to that channel, so it is kept as a secret.',
  steps: [
    'In Slack, open api.slack.com/apps and create an app (or open one you have) for your workspace.',
    'Turn on "Incoming Webhooks", choose "Add New Webhook to Workspace", and pick the channel.',
    'Copy the webhook address, which begins with https://hooks.slack.com/.',
    SAVE,
    THEN,
  ],
};

const TEAMS_WEBHOOK: SecretHelp = {
  title: 'A Microsoft Teams webhook address',
  what: 'An address that Rangefinder posts to. Anyone who has it can post to that channel, so it is kept as a secret.',
  steps: [
    'In Teams, open the channel, its menu, Workflows (or Connectors), and choose the "Post to a channel when a webhook request is received" workflow (or Incoming Webhook).',
    'Name it Rangefinder, choose the channel, and copy the address it gives you.',
    SAVE,
    THEN,
  ],
};

const WEBHOOK: SecretHelp = {
  title: 'A webhook address',
  what: 'An address that Rangefinder posts to. Anyone who has it can post there, so it is kept as a secret.',
  steps: ['Create an incoming webhook in the chat tool you use, and copy its address.', SAVE, THEN],
};

const PROMETHEUS_TOKEN: SecretHelp = {
  title: 'A bearer token for Prometheus',
  what: 'A token that lets Rangefinder read alerts. Leave it unset if your Prometheus needs none.',
  steps: ['Ask whoever runs Prometheus for a read-only bearer token.', SAVE, THEN],
};

const GRAFANA_TOKEN: SecretHelp = {
  title: 'A Grafana service account token',
  what: 'A token that lets Rangefinder read alerts and find dashboards. It only ever reads.',
  steps: [
    'In Grafana, open Administration, Users and access, Service accounts, and add one with the Viewer role.',
    'Add a token to it, and copy the value when it is shown. It cannot be shown again.',
    SAVE,
    THEN,
  ],
};

const OIDC_CLIENT_SECRET: SecretHelp = {
  title: 'The client secret of your sign-in provider',
  what: 'The secret your identity provider (Google, Microsoft Entra, Okta and others) gave when you registered Rangefinder as an application.',
  steps: [
    'In your provider, register a web application for Rangefinder, with the callback address shown on this panel.',
    'Copy the client secret it shows. Some providers show it only once.',
    SAVE,
    THEN,
  ],
};

const SESSION_SECRET: SecretHelp = {
  title: 'A secret that signs sessions',
  what: 'A long random text that Rangefinder signs sign-in sessions with. It is not from any service: you make it.',
  steps: [
    'Make 32 or more random characters with a password manager, or run: openssl rand -base64 48',
    SAVE,
    THEN,
    'Changing it later signs everybody out.',
  ],
};

/** The help for one secret field, by where it is (its section, its kind and the end of its path), or null where none is written. */
const SAVE_MODEL =
  'Come back to Secrets at the top of this page, choose "Add or replace a secret", give it a name in capital letters (such as MODEL_KEY), choose "A model\'s key" for what it is for, paste the value and save it.';

const MODEL_KEY: SecretHelp = {
  title: "A model's API key",
  what: 'A key that lets Rangefinder ask a model to answer the checks. It is only ever used for that model, and only by the agent.',
  steps: [
    'Anthropic: in the Anthropic Console, open API keys and create one for Rangefinder. Another service: make a key there.',
    'Copy the key when it is shown. It cannot be shown again.',
    SAVE_MODEL,
    THEN,
  ],
};

export function secretHelp(category: string, kind: string, leaf: string): SecretHelp | null {
  if (category === 'tracker') {
    if (kind === 'jira') return leaf === 'emailEnv' ? JIRA_EMAIL : JIRA_TOKEN;
    if (kind === 'azure-boards') return AZURE_PAT;
    if (kind === 'jira-server') return JIRA_SERVER_PAT;
  }
  if (category === 'sourceControl' || category === 'deployments') {
    if (kind === 'github') return GITHUB_TOKEN;
    if (kind === 'gitlab') return GITLAB_TOKEN;
    if (kind === 'bitbucket') return BITBUCKET_TOKEN;
    if (kind === 'azure-repos') return AZURE_PAT;
  }
  if (category === 'documents' && kind === 'confluence') {
    return leaf === 'emailEnv' ? CONFLUENCE_EMAIL : CONFLUENCE_TOKEN;
  }
  if (category === 'flagService' && kind === 'launchdarkly') return LAUNCHDARKLY_TOKEN;
  if (category === 'notifier') {
    if (kind === 'teams') return TEAMS_WEBHOOK;
    if (kind === 'webhook') return SLACK_WEBHOOK;
    return WEBHOOK;
  }
  if (category === 'agent') return MODEL_KEY;
  if (category === 'identity') return leaf === 'sessionSecretEnv' ? SESSION_SECRET : OIDC_CLIENT_SECRET;
  if (category === 'observability') {
    if (kind === 'grafana') return GRAFANA_TOKEN;
    if (kind === 'prometheus') return PROMETHEUS_TOKEN;
  }
  return null;
}
