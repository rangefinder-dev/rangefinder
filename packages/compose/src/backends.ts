import { ApiAgentConfigSchema } from '@rangefinder-dev/adapter-agent-api';
import { AzureBoardsConfigSchema } from '@rangefinder-dev/adapter-azure-boards';
import { AzureReposConfigSchema } from '@rangefinder-dev/adapter-azure-repos';
import { BitbucketConfigSchema } from '@rangefinder-dev/adapter-bitbucket';
import { ConfluenceConfigSchema } from '@rangefinder-dev/adapter-confluence';
import {
  GitHubDeploymentsConfigSchema,
  GitLabDeploymentsConfigSchema,
} from '@rangefinder-dev/adapter-deployments';
import { LaunchDarklyConfigSchema } from '@rangefinder-dev/adapter-flags-launchdarkly';
import { GitHubConfigSchema } from '@rangefinder-dev/adapter-github';
import { GitLabConfigSchema } from '@rangefinder-dev/adapter-gitlab';
import { JiraTrackerConfigSchema } from '@rangefinder-dev/adapter-jira';
import { JiraServerConfigSchema } from '@rangefinder-dev/adapter-jira-server';
import { TeamsNotifierConfigSchema } from '@rangefinder-dev/adapter-notifier-teams';
import { WebhookNotifierConfigSchema } from '@rangefinder-dev/adapter-notifier-webhook';
import { GrafanaConfigSchema, PrometheusConfigSchema } from '@rangefinder-dev/adapter-observability';
import { TrackerAuthoringConfigSchema, TrackerMovesConfigSchema } from '@rangefinder-dev/ports';
import { z } from 'zod';

/**
 * The backends a tenant can choose from, one list for the whole server: for each category (where
 * the work is, where the code is, where pages are read from, where posts go) the kinds that exist,
 * whether each can be chosen today, and the settings each needs, in plain words.
 *
 * This is the one place a new backend is announced. The config schema (config.ts) reads the same
 * schemas, the settings page draws its form from the descriptions here, and the server refuses any
 * kind that is not "available", whatever a request says. Adding a backend is the steps in
 * docs/architecture.md, "Adding a backend"; backends.test.ts fails if any step is missed.
 *
 * Nothing here is a tenant's own: no value, no secret, no name of one. A description says what a
 * setting is, never what it holds.
 */

export type BackendCategory =
  | 'tracker'
  | 'sourceControl'
  | 'documents'
  | 'deployments'
  | 'notifier'
  | 'observability'
  | 'flagService'
  | 'agent';
export const BACKEND_CATEGORIES: readonly BackendCategory[] = [
  'tracker',
  'sourceControl',
  'documents',
  'deployments',
  'notifier',
  'observability',
  'flagService',
  'agent',
];

/**
 * How one setting is entered.
 * - "secretName": the NAME of a secret, whose value is kept in the tenant's vault. Never the value.
 * - "address": a web address. It goes through the platform's deny list before it is saved.
 * - "text", "lines" (one on each line), "choice" (one of `choices`): plain values.
 * - "statusMap": a list of Jira statuses and the stage each one is.
 */
export type BackendFieldType = 'secretName' | 'address' | 'text' | 'lines' | 'choice' | 'statusMap';

export interface BackendField {
  /** Where it is in the section, such as "baseUrl" or "auth.emailEnv". */
  path: string;
  label: string;
  type: BackendFieldType;
  required: boolean;
  /** One plain sentence of help. */
  help: string;
  /** For a "choice": the values it may take. */
  choices?: string[];
}

export type BackendStatus = 'available' | 'planned';

export interface BackendKind {
  /** The value of `kind` in the config. */
  id: string;
  /** What the person sees. */
  name: string;
  /**
   * "available": there is an adapter and it is wired in. "planned": there is not. A planned kind
   * can never be chosen, saved or sent.
   */
  status: BackendStatus;
  /** Sample data or "nothing": offered only where it is already in use, or as the way to switch off. */
  sample?: boolean;
  fields: BackendField[];
}

export interface BackendCategoryInfo {
  id: BackendCategory;
  /** The setting's name in a config. */
  section: BackendCategory;
  name: string;
  /** For "documents", where there is no "none" kind: nothing chosen means the section is left out. */
  absentWhenNone: boolean;
  kinds: BackendKind[];
}

/** What the server tells the settings page: no schema, no example, nothing of a tenant's. */
export type BackendCatalog = Record<BackendCategory, BackendCategoryInfo>;

/** A kind as the registry keeps it: the public description and what only the server needs. */
interface Registered extends BackendKind {
  /** The schema of this kind's settings. Required where "available". */
  schema?: z.ZodType;
  /**
   * A complete, made-up set of settings of this kind (the secrets named, never held), which
   * backends.test.ts makes into an adapter to prove the kind is wired in.
   */
  example?: Record<string, unknown>;
}

// ---- the schemas that are not an adapter's own -------------------------------------------------

const NoneSchema = z.strictObject({ kind: z.literal('none') });

/** The sample data, for a demo. It may be moved and authored, by the one local person, and only there. */
export const MemoryTrackerConfigSchema = z.strictObject({
  kind: z.literal('memory'),
  moves: TrackerMovesConfigSchema.optional(),
  /** The sample data may be authored too, by the one local person: for a demo. */
  authoring: TrackerAuthoringConfigSchema.optional(),
  /**
   * Adds to the sample data one slice shown from several stories, one per platform, as
   * `tracker.platformStories` shows them with a real tracker: for a demo of moving such a slice.
   */
  groupedSlice: z.boolean().optional(),
  /**
   * With `groupedSlice`: adds notes to that slice as they stand after its stories have
   * changed (a story that left scope whose notes are still read, and two plans on two of
   * its stories, and a plan one story holds from when it had another title), for a demo of
   * what its page then says and offers. `retitled`: the notes as they stand after the title
   * was edited across its stories, for a demo of taking them up.
   */
  groupedNotes: z.union([z.boolean(), z.literal('retitled')]).optional(),
});
export const MemorySourceControlConfigSchema = z.strictObject({ kind: z.literal('memory') });

export { NoneSchema as NoBackendConfigSchema };

// ---- the settings, described ---------------------------------------------------------------------

const SECRET_HELP = 'A name, not the value itself. Set its value under Secrets first.';

const NONE: Registered = {
  id: 'none',
  name: 'Nothing yet',
  status: 'available',
  sample: true,
  fields: [],
  schema: NoneSchema,
};

const JIRA: Registered = {
  id: 'jira',
  name: 'Jira Cloud',
  status: 'available',
  schema: JiraTrackerConfigSchema,
  fields: [
    {
      path: 'baseUrl',
      label: 'Jira address',
      type: 'address',
      required: true,
      help: "The site's address and nothing more, such as https://your-site.atlassian.net.",
    },
    {
      path: 'projectKey',
      label: 'Project key',
      type: 'text',
      required: true,
      help: 'The short capital letters in front of a ticket number, such as CLAIM.',
    },
    {
      path: 'auth.emailEnv',
      label: 'Name of the secret that holds the Jira email',
      type: 'secretName',
      required: true,
      help: SECRET_HELP,
    },
    {
      path: 'auth.tokenEnv',
      label: 'Name of the secret that holds the Jira token',
      type: 'secretName',
      required: true,
      help: SECRET_HELP,
    },
    {
      path: 'statusMap',
      label: 'Jira statuses and their stages',
      type: 'statusMap',
      required: true,
      help: 'Each Jira status is matched to a stage. A status that is not listed is reported, never guessed.',
    },
    {
      path: 'mapping',
      label: 'How features, slices and tasks lie on issue types',
      type: 'choice',
      required: false,
      help: 'feature-epic: an epic is a feature, a story a slice, a sub-task a task. slice-epic (the book): an epic is a slice, a task a task. feature-link: an epic is a feature, a story a slice, a task a task tied to its slice by an issue link. Left as the default, feature-epic.',
      choices: ['feature-epic', 'slice-epic', 'feature-link'],
    },
    {
      path: 'taskLink',
      label: 'Link type that ties a task to its slice',
      type: 'text',
      required: false,
      help: 'Only for feature-link. The name of an issue link type your site has. Left out, "Relates".',
    },
    {
      path: 'issueTypes.feature',
      label: 'Issue type that is a feature',
      type: 'text',
      required: false,
      help: 'The name as your project spells it. Left out, it follows the choice above.',
    },
    {
      path: 'issueTypes.slice',
      label: 'Issue type that is a slice',
      type: 'text',
      required: false,
      help: 'The name as your project spells it. Left out, it follows the choice above.',
    },
    {
      path: 'issueTypes.task',
      label: 'Issue type that is a task',
      type: 'text',
      required: false,
      help: 'The name as your project spells it: a project may spell it "Subtask" where Rangefinder expects "Sub-task". Left out, it follows the choice above.',
    },
  ],
  example: {
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'ABC',
    auth: { emailEnv: 'EXAMPLE_JIRA_EMAIL', tokenEnv: 'EXAMPLE_JIRA_TOKEN' },
    statusMap: { Done: 'released' },
  },
};

const AZURE_BOARDS: Registered = {
  id: 'azure-boards',
  name: 'Azure Boards',
  status: 'available',
  schema: AzureBoardsConfigSchema,
  fields: [
    {
      path: 'baseUrl',
      label: 'Azure DevOps organisation address',
      type: 'address',
      required: true,
      help: 'The organisation and nothing more, such as https://dev.azure.com/your-organisation. For Azure DevOps Server, its collection.',
    },
    {
      path: 'project',
      label: 'Project',
      type: 'text',
      required: true,
      help: 'The project whose work is read, as it is named in its address.',
    },
    {
      path: 'tokenEnv',
      label: 'Name of the secret that holds the personal access token',
      type: 'secretName',
      required: true,
      help: `${SECRET_HELP} A personal access token with the "Work Items (Read)" scope. Leave the user name out: Azure DevOps wants none.`,
    },
    {
      path: 'keyPrefix',
      label: 'Letters in front of a work item number',
      type: 'text',
      required: false,
      help: 'How a work item is named here: AB-123 for number 123. Left out, AB.',
    },
  ],
  example: {
    kind: 'azure-boards',
    baseUrl: 'https://dev.azure.com/example-organisation',
    project: 'Example',
    tokenEnv: 'EXAMPLE_AZURE_DEVOPS_TOKEN',
  },
};

const JIRA_SERVER: Registered = {
  id: 'jira-server',
  name: 'Jira Server or Data Center',
  status: 'available',
  schema: JiraServerConfigSchema,
  fields: [
    {
      path: 'baseUrl',
      label: 'Jira address',
      type: 'address',
      required: true,
      help: 'The site and its context path if it has one, such as https://jira.your-company.example or https://your-company.example/jira.',
    },
    {
      path: 'projectKey',
      label: 'Project key',
      type: 'text',
      required: true,
      help: 'The capital letters in front of the numbers of its issues, such as CLAIM.',
    },
    {
      path: 'tokenEnv',
      label: 'Name of the secret that holds the personal access token',
      type: 'secretName',
      required: true,
      help: `${SECRET_HELP} A personal access token (Jira 8.14 and later) of an account that can browse the project.`,
    },
  ],
  example: {
    kind: 'jira-server',
    baseUrl: 'https://jira.example.com',
    projectKey: 'EXAMPLE',
    tokenEnv: 'EXAMPLE_JIRA_SERVER_TOKEN',
  },
};

const GITHUB: Registered = {
  id: 'github',
  name: 'GitHub',
  status: 'available',
  schema: GitHubConfigSchema,
  fields: [
    {
      path: 'apiUrl',
      label: 'GitHub API address',
      type: 'address',
      required: true,
      help: 'https://api.github.com for github.com. For GitHub Enterprise, its API address.',
    },
    {
      path: 'tokenEnv',
      label: 'Name of the secret that holds the GitHub token',
      type: 'secretName',
      required: false,
      help: `${SECRET_HELP} Not used where this organisation signs in as a GitHub App.`,
    },
    {
      path: 'repos',
      label: 'Repositories, one on each line',
      type: 'lines',
      required: true,
      help: 'As owner/name, such as acme/claims-service. Any other repository is treated as not there.',
    },
  ],
  example: { kind: 'github', tokenEnv: 'EXAMPLE_GITHUB_TOKEN', repos: ['example/service'] },
};

const GITLAB: Registered = {
  id: 'gitlab',
  name: 'GitLab',
  status: 'available',
  schema: GitLabConfigSchema,
  fields: [
    {
      path: 'baseUrl',
      label: 'GitLab API address',
      type: 'address',
      required: true,
      help: 'https://gitlab.com/api/v4 for gitlab.com. For a self-managed GitLab, its own address ending in /api/v4.',
    },
    {
      path: 'tokenEnv',
      label: 'Name of the secret that holds the GitLab token',
      type: 'secretName',
      required: true,
      help: `${SECRET_HELP} A personal, project or group access token with the read_api scope.`,
    },
    {
      path: 'repos',
      label: 'Projects, one on each line',
      type: 'lines',
      required: true,
      help: 'As group/project or group/subgroup/project, such as acme/platform/claims-service. Any other project is treated as not there.',
    },
  ],
  example: { kind: 'gitlab', tokenEnv: 'EXAMPLE_GITLAB_TOKEN', repos: ['example/group/service'] },
};

const BITBUCKET: Registered = {
  id: 'bitbucket',
  name: 'Bitbucket Cloud',
  status: 'available',
  schema: BitbucketConfigSchema,
  fields: [
    {
      path: 'baseUrl',
      label: 'Bitbucket API address',
      type: 'address',
      required: true,
      help: 'https://api.bitbucket.org/2.0 for Bitbucket Cloud.',
    },
    {
      path: 'tokenEnv',
      label: 'Name of the secret that holds the Bitbucket token or app password',
      type: 'secretName',
      required: true,
      help: `${SECRET_HELP} A repository, project or workspace access token with read access to repositories and pull requests (and write access to pull requests where Rangefinder is to comment), or an app password.`,
    },
    {
      path: 'usernameEnv',
      label: 'Name of the secret that holds the Bitbucket username',
      type: 'secretName',
      required: false,
      help: `${SECRET_HELP} Needed only where the secret above is an app password, which goes with the username of the account that made it. Leave it empty for an access token.`,
    },
    {
      path: 'repos',
      label: 'Repositories, one on each line',
      type: 'lines',
      required: true,
      help: 'As workspace/repository, such as acme/claims-service (the two parts of the repository address). Any other repository is treated as not there.',
    },
  ],
  example: { kind: 'bitbucket', tokenEnv: 'EXAMPLE_BITBUCKET_TOKEN', repos: ['example/service'] },
};

const AZURE_REPOS: Registered = {
  id: 'azure-repos',
  name: 'Azure Repos',
  status: 'available',
  schema: AzureReposConfigSchema,
  fields: [
    {
      path: 'baseUrl',
      label: 'Azure DevOps organisation address',
      type: 'address',
      required: true,
      help: 'The organisation and nothing more, such as https://dev.azure.com/your-organisation. For Azure DevOps Server, its collection, such as https://your-server/tfs/YourCollection.',
    },
    {
      path: 'tokenEnv',
      label: 'Name of the secret that holds the personal access token',
      type: 'secretName',
      required: true,
      help: `${SECRET_HELP} A personal access token with the "Code (Read)" scope, and "Code (Read & write)" where Rangefinder is to comment. Leave the user name out: Azure DevOps wants none.`,
    },
    {
      path: 'repos',
      label: 'Repositories, one on each line',
      type: 'lines',
      required: true,
      help: 'As project/repository, such as claims/claims-service. A project whose name has a space in it cannot be listed. Any other repository is treated as not there.',
    },
  ],
  example: {
    kind: 'azure-repos',
    baseUrl: 'https://dev.azure.com/example-organisation',
    tokenEnv: 'EXAMPLE_AZURE_DEVOPS_TOKEN',
    repos: ['example/service'],
  },
};

const CONFLUENCE: Registered = {
  id: 'confluence',
  name: 'Confluence Cloud',
  status: 'available',
  schema: ConfluenceConfigSchema,
  fields: [
    {
      path: 'baseUrl',
      label: 'Confluence address',
      type: 'address',
      required: true,
      help: "The site's address and nothing more, such as https://your-site.atlassian.net.",
    },
    {
      path: 'emailEnv',
      label: 'Name of the secret that holds the account email',
      type: 'secretName',
      required: true,
      help: SECRET_HELP,
    },
    {
      path: 'tokenEnv',
      label: 'Name of the secret that holds the token',
      type: 'secretName',
      required: true,
      help: SECRET_HELP,
    },
    {
      path: 'allowedSpaces',
      label: 'Spaces pages may be read from, one on each line',
      type: 'lines',
      required: true,
      help: 'The space keys as they stand in a page address, such as CLAIMS. The account reads for everyone, so list only spaces everyone here may read.',
    },
  ],
  example: {
    kind: 'confluence',
    baseUrl: 'https://example.atlassian.net',
    emailEnv: 'EXAMPLE_CONFLUENCE_EMAIL',
    tokenEnv: 'EXAMPLE_CONFLUENCE_TOKEN',
    allowedSpaces: ['DOCS'],
  },
};

const LAUNCHDARKLY: Registered = {
  id: 'launchdarkly',
  name: 'LaunchDarkly',
  status: 'available',
  schema: LaunchDarklyConfigSchema,
  fields: [
    {
      path: 'tokenEnv',
      label: 'Name of the secret that holds the access token',
      type: 'secretName',
      required: true,
      help: `${SECRET_HELP} An API access token with a reader role: Rangefinder only reads flags and their change history, and never switches one.`,
    },
    {
      path: 'projectKey',
      label: 'Project key',
      type: 'text',
      required: true,
      help: 'The key of the LaunchDarkly project that holds the flags of your slices, as it stands in the project settings.',
    },
    {
      path: 'environment',
      label: 'Environment key',
      type: 'text',
      required: false,
      help: 'The environment customers use: the flag ladder is held against it. Production, if left out.',
    },
    {
      path: 'baseUrl',
      label: 'LaunchDarkly address',
      type: 'address',
      required: false,
      help: 'Only for a region or an instance other than https://app.launchdarkly.com, such as https://app.eu.launchdarkly.com.',
    },
  ],
  example: {
    kind: 'launchdarkly',
    tokenEnv: 'EXAMPLE_LAUNCHDARKLY_TOKEN',
    projectKey: 'example-project',
  },
};

/** A model asked over its API: the only agent a tenant may set (a command agent runs a program on the server). */
const API_AGENT: Registered = {
  id: 'api',
  name: 'A model, asked over its API',
  status: 'available',
  schema: ApiAgentConfigSchema,
  fields: [
    {
      path: 'provider',
      label: 'Kind of API',
      type: 'choice',
      required: true,
      help: 'anthropic: the Anthropic API. openai-compatible: OpenAI, a company gateway, LiteLLM, vLLM and similar.',
      choices: ['anthropic', 'openai-compatible'],
    },
    {
      path: 'model',
      label: "The model's id",
      type: 'text',
      required: true,
      help: 'The id as the API names it. No default is guessed, so a model that is retired is never used by accident.',
    },
    {
      path: 'apiKeyEnv',
      label: "Name of the secret that holds the model's key",
      type: 'secretName',
      required: true,
      help: `${SECRET_HELP} Save it under Secrets first, with "A model's key" for what it is for.`,
    },
    {
      path: 'baseUrl',
      label: 'Address of the API',
      type: 'address',
      required: false,
      help: 'Left out for anthropic. Required for openai-compatible, with its path, such as https://gateway.example/v1.',
    },
  ],
  example: {
    kind: 'api',
    provider: 'anthropic',
    model: 'example-model-id',
    apiKeyEnv: 'EXAMPLE_MODEL_KEY',
  },
};

const PRODUCTION_ENVIRONMENTS_FIELD: BackendField = {
  path: 'productionEnvironments',
  label: 'Environments that are production, one on each line',
  type: 'lines',
  required: false,
  help: 'By the name the service gives them, such as production. Only these count in the DORA measures and in what changed. Left empty, production.',
};

const GITHUB_DEPLOYMENTS: Registered = {
  id: 'github',
  name: 'GitHub deployments',
  status: 'available',
  schema: GitHubDeploymentsConfigSchema,
  fields: [
    {
      path: 'apiUrl',
      label: 'GitHub API address',
      type: 'address',
      required: true,
      help: 'https://api.github.com for github.com. For GitHub Enterprise, its API address.',
    },
    {
      path: 'tokenEnv',
      label: 'Name of the secret that holds the GitHub token',
      type: 'secretName',
      required: true,
      help: `${SECRET_HELP} A token that can read deployments: for a fine-grained token, "Deployments: read" and "Metadata: read" on these repositories; for a classic one, repo (or public_repo).`,
    },
    {
      path: 'repos',
      label: 'Repositories, one on each line',
      type: 'lines',
      required: true,
      help: 'As owner/name, such as acme/claims-service. Any other repository is never asked about.',
    },
    PRODUCTION_ENVIRONMENTS_FIELD,
  ],
  example: { kind: 'github', tokenEnv: 'EXAMPLE_GITHUB_DEPLOYMENTS_TOKEN', repos: ['example/service'] },
};

const GITLAB_DEPLOYMENTS: Registered = {
  id: 'gitlab',
  name: 'GitLab deployments',
  status: 'available',
  schema: GitLabDeploymentsConfigSchema,
  fields: [
    {
      path: 'baseUrl',
      label: 'GitLab API address',
      type: 'address',
      required: true,
      help: 'https://gitlab.com/api/v4 for gitlab.com. For a self-managed GitLab, its own address ending in /api/v4.',
    },
    {
      path: 'tokenEnv',
      label: 'Name of the secret that holds the GitLab token',
      type: 'secretName',
      required: true,
      help: `${SECRET_HELP} A personal, project or group access token with the read_api scope, of an account that can read these projects' environments (Reporter or above).`,
    },
    {
      path: 'repos',
      label: 'Projects, one on each line',
      type: 'lines',
      required: true,
      help: 'As group/project or group/subgroup/project. Any other project is never asked about.',
    },
    PRODUCTION_ENVIRONMENTS_FIELD,
  ],
  example: { kind: 'gitlab', tokenEnv: 'EXAMPLE_GITLAB_DEPLOYMENTS_TOKEN', repos: ['example/group/service'] },
};

const URL_ENV_FIELD: BackendField = {
  path: 'urlEnv',
  label: 'Name of the secret that holds the webhook address',
  type: 'secretName',
  required: true,
  help: 'A name, not the address itself: the address is the secret. Set its value under Secrets first.',
};

const WEBHOOK: Registered = {
  id: 'webhook',
  name: 'Webhook (Slack, Teams or plain JSON)',
  status: 'available',
  schema: WebhookNotifierConfigSchema,
  fields: [
    URL_ENV_FIELD,
    {
      path: 'format',
      label: 'Format of the post',
      type: 'choice',
      required: false,
      help: 'What the receiving end expects. Slack is the default.',
      choices: ['slack', 'teams', 'plain-json'],
    },
  ],
  example: { kind: 'webhook', urlEnv: 'EXAMPLE_WEBHOOK_URL' },
};

const TEAMS: Registered = {
  id: 'teams',
  name: 'Microsoft Teams',
  status: 'available',
  schema: TeamsNotifierConfigSchema,
  fields: [URL_ENV_FIELD],
  example: { kind: 'teams', urlEnv: 'EXAMPLE_TEAMS_URL' },
};

const PROMETHEUS: Registered = {
  id: 'prometheus',
  name: 'Prometheus',
  status: 'available',
  schema: PrometheusConfigSchema,
  fields: [
    {
      path: 'baseUrl',
      label: 'Prometheus address',
      type: 'address',
      required: true,
      help: 'The server and its path if it has one, such as https://metrics.your-company.example. Only its read-only HTTP API is used.',
    },
    {
      path: 'tokenEnv',
      label: 'Name of the secret that holds a bearer token',
      type: 'secretName',
      required: false,
      help: `${SECRET_HELP} Leave it empty where the server asks for none. The measures to read (their names and queries) are on the Settings page.`,
    },
  ],
  example: {
    kind: 'prometheus',
    baseUrl: 'https://metrics.example.com',
    tokenEnv: 'EXAMPLE_PROMETHEUS_TOKEN',
  },
};

const GRAFANA: Registered = {
  id: 'grafana',
  name: 'Grafana',
  status: 'available',
  schema: GrafanaConfigSchema,
  fields: [
    {
      path: 'baseUrl',
      label: 'Grafana address',
      type: 'address',
      required: true,
      help: 'The site and its path if it has one, such as https://grafana.your-company.example.',
    },
    {
      path: 'tokenEnv',
      label: 'Name of the secret that holds the service account token',
      type: 'secretName',
      required: true,
      help: `${SECRET_HELP} A service account token with the Viewer role.`,
    },
    {
      path: 'dashboardTag',
      label: 'Tag of the dashboards to link',
      type: 'text',
      required: false,
      help: 'Only dashboards with this tag are linked from a first diagnosis. Left empty, any.',
    },
  ],
  example: { kind: 'grafana', baseUrl: 'https://grafana.example.com', tokenEnv: 'EXAMPLE_GRAFANA_TOKEN' },
};

/** A kind that is on the list so that it can be seen, and has no adapter yet. */
const planned = (id: string, name: string): Registered => ({ id, name, status: 'planned', fields: [] });

const REGISTRY: Record<BackendCategory, { name: string; absentWhenNone: boolean; kinds: Registered[] }> = {
  tracker: {
    name: 'Where your work is',
    absentWhenNone: false,
    kinds: [
      NONE,
      {
        id: 'memory',
        name: 'Sample data',
        status: 'available',
        sample: true,
        fields: [],
        schema: MemoryTrackerConfigSchema,
        example: { kind: 'memory' },
      },
      JIRA,
      AZURE_BOARDS,
      JIRA_SERVER,
    ],
  },
  sourceControl: {
    name: 'Where your code is',
    absentWhenNone: false,
    kinds: [
      NONE,
      {
        id: 'memory',
        name: 'Sample data',
        status: 'available',
        sample: true,
        fields: [],
        schema: MemorySourceControlConfigSchema,
        example: { kind: 'memory' },
      },
      GITHUB,
      GITLAB,
      BITBUCKET,
      AZURE_REPOS,
    ],
  },
  documents: {
    name: 'Where pages are read from',
    absentWhenNone: true,
    // "None" here is not a config kind: it means the section is left out, so it has no schema.
    kinds: [{ id: 'none', name: 'Nothing yet', status: 'available', sample: true, fields: [] }, CONFLUENCE],
  },
  deployments: {
    name: 'Where deployments are read from',
    absentWhenNone: true,
    // "None" here is not a config kind: it means the section is left out, so it has no schema.
    kinds: [
      { id: 'none', name: 'Nothing yet', status: 'available', sample: true, fields: [] },
      GITHUB_DEPLOYMENTS,
      GITLAB_DEPLOYMENTS,
    ],
  },
  notifier: {
    name: 'Where posts go',
    absentWhenNone: false,
    kinds: [NONE, WEBHOOK, TEAMS],
  },
  observability: {
    name: 'Where alerts and measures are read',
    absentWhenNone: true,
    // As for documents, "none" is not a config kind: it means the section is left out.
    kinds: [
      { id: 'none', name: 'Nothing yet', status: 'available', sample: true, fields: [] },
      PROMETHEUS,
      GRAFANA,
    ],
  },
  flagService: {
    name: 'Where flags are switched',
    absentWhenNone: true,
    // "None" here is not a config kind: it means the section is left out, so it has no schema.
    kinds: [{ id: 'none', name: 'Nothing yet', status: 'available', sample: true, fields: [] }, LAUNCHDARKLY],
  },
  agent: {
    name: 'The model that answers the checks',
    absentWhenNone: true,
    // "None" here is not a config kind: it means the section is left out, and the checks run their rules only.
    kinds: [
      { id: 'none', name: 'No model: rules only', status: 'available', sample: true, fields: [] },
      API_AGENT,
    ],
  },
};

// ---- reading the registry ------------------------------------------------------------------------

/** One kind, or undefined if the registry has no such kind in this category. */
export function backendKind(category: BackendCategory, id: string): BackendKind | undefined {
  return REGISTRY[category].kinds.find((one) => one.id === id);
}

/** What the settings page is told: every category with its kinds, planned ones included. */
export function backendCatalog(): BackendCatalog {
  const out = {} as BackendCatalog;
  for (const category of BACKEND_CATEGORIES) {
    const one = REGISTRY[category];
    out[category] = {
      id: category,
      section: category,
      name: one.name,
      absentWhenNone: one.absentWhenNone,
      kinds: one.kinds.map(({ id, name, status, sample, fields }) => ({
        id,
        name,
        status,
        ...(sample ? { sample } : {}),
        fields: fields.map((field) => ({
          ...field,
          ...(field.choices ? { choices: [...field.choices] } : {}),
        })),
      })),
    };
  }
  return out;
}

/** For tests: the server-side side of the registry (schemas and made-up examples). */
export function registeredBackends(): Record<BackendCategory, readonly Registered[]> {
  return {
    tracker: REGISTRY.tracker.kinds,
    sourceControl: REGISTRY.sourceControl.kinds,
    documents: REGISTRY.documents.kinds,
    deployments: REGISTRY.deployments.kinds,
    notifier: REGISTRY.notifier.kinds,
    observability: REGISTRY.observability.kinds,
    flagService: REGISTRY.flagService.kinds,
    agent: REGISTRY.agent.kinds,
  };
}

/** For tests: a copy of the registry with one more kind that is only planned, to hand to `checkBackendChange`. */
export function registryWithPlannedKind(
  category: BackendCategory,
  id: string,
  name: string,
): typeof REGISTRY {
  const copy = { ...REGISTRY, [category]: { ...REGISTRY[category] } };
  copy[category].kinds = [...REGISTRY[category].kinds, planned(id, name)];
  return copy;
}

/** The `kind` values a schema (an object, or a union of objects) accepts. */
export function kindsOfSchema(schema: unknown): string[] {
  const found: string[] = [];
  const visit = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return;
    const one = node as {
      shape?: { kind?: { value?: unknown } };
      options?: unknown[];
      def?: { innerType?: unknown; options?: unknown[] };
    };
    if (one.shape?.kind && typeof one.shape.kind.value === 'string') {
      found.push(one.shape.kind.value);
      return;
    }
    for (const next of one.options ?? one.def?.options ?? []) visit(next);
    if (one.def?.innerType) visit(one.def.innerType);
  };
  visit(schema);
  return found;
}

/** The top-level setting names a kind has, from its schema. Null where it has no schema. */
function keysOf(kind: Registered): Set<string> | null {
  const shape = (kind.schema as { shape?: Record<string, unknown> } | undefined)?.shape;
  return shape ? new Set(Object.keys(shape)) : null;
}

export interface BackendChange {
  /** What was sent, with what belongs to an old kind taken out of a section whose kind changed. */
  sent: Record<string, unknown>;
  problems: Array<{ path: string; message: string }>;
  warnings: string[];
}

const isPlain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Looks at the backend each sent section names, before the config schema reads it.
 *
 * A kind that the registry does not know, or that is only planned, is refused in plain words, even
 * where a request names it directly. Where the kind is a different one from the one saved, the
 * settings of the old kind are not carried over: any a request still sent are taken out, and the
 * settings the old kind had are named in a warning, so that no secret is named by a setting that
 * is no longer used. The registry is a parameter only so that a test can name a kind that is
 * still planned (none may be, once every backend has an adapter).
 */
export function checkBackendChange(
  sent: Record<string, unknown>,
  saved: Record<string, unknown>,
  registry: typeof REGISTRY = REGISTRY,
): BackendChange {
  const out: BackendChange = { sent: { ...sent }, problems: [], warnings: [] };
  for (const category of BACKEND_CATEGORIES) {
    const section = sent[category];
    const info = registry[category];
    if (section === null && info.absentWhenNone) {
      const was = saved[category];
      const old = isPlain(was) ? info.kinds.find((one) => one.id === was.kind) : undefined;
      if (old && isPlain(was) && Object.keys(was).length > 1) {
        out.warnings.push(
          `Turning off ${info.name.toLowerCase()} drops what was set for ${old.name}. Secrets that were named stay under Secrets until you delete them, and nothing uses them any more.`,
        );
      }
      continue;
    }
    if (!isPlain(section) || typeof section.kind !== 'string') continue;
    const chosen = info.kinds.find((one) => one.id === section.kind);
    if (!chosen) {
      out.problems.push({
        path: `${category}.kind`,
        message: `That is not a kind of backend this server knows for "${info.name.toLowerCase()}". Choose one from the list.`,
      });
      continue;
    }
    if (chosen.status !== 'available') {
      out.problems.push({
        path: `${category}.kind`,
        message: `${chosen.name} is not available yet, so it cannot be chosen or saved. Nothing has been built for it.`,
      });
      continue;
    }
    const was = saved[category];
    const wasKind = isPlain(was) && typeof was.kind === 'string' ? was.kind : 'none';
    if (wasKind === section.kind) continue;
    const old = info.kinds.find((one) => one.id === wasKind);
    const keep = keysOf(chosen);
    if (keep) {
      const stale = Object.keys(section).filter((key) => !keep.has(key));
      if (stale.length > 0) {
        out.sent[category] = Object.fromEntries(Object.entries(section).filter(([key]) => keep.has(key)));
      }
    }
    const dropped = isPlain(was) ? Object.keys(was).filter((key) => key !== 'kind') : [];
    if (dropped.length > 0) {
      const words = dropped.map(
        (key) => old?.fields.find((field) => field.path.split('.')[0] === key)?.label ?? key,
      );
      out.warnings.push(
        `Changing ${info.name.toLowerCase()} from ${old?.name ?? wasKind} to ${chosen.name} drops what was set for ${old?.name ?? wasKind}: ${words.join('; ')}. Secrets that were named stay under Secrets until you delete them, and nothing uses them any more.`,
      );
    }
  }
  return out;
}
