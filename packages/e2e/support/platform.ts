import dnsPromises from 'node:dns/promises';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request, Server } from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import type { PlatformLimitsConfig } from '@rangefinder-dev/compose';
import {
  PlatformLimits,
  TelemetryHub,
  TenantExporterPolicy,
  telemetryRecorder,
} from '@rangefinder-dev/compose';
import { type RunningServer, startServer } from '@rangefinder-dev/server';
import { newKey } from '@rangefinder-dev/store';
import {
  TOKEN as AZURE_BOARDS_TOKEN,
  azureBoardsSeed,
  type FakeAzureBoards,
  fakeAzureBoards,
} from '../../adapter-azure-boards/src/test-support/fake-azure-boards.ts';
import {
  TOKEN as AZURE_REPOS_TOKEN,
  azureSeed,
  type FakeAzureRepos,
  type FakeAzureReposOptions,
  fakeAzureRepos,
} from '../../adapter-azure-repos/src/test-support/fake-azure-repos.ts';
import {
  TOKEN as BITBUCKET_TOKEN,
  type FakeBitbucket,
  type FakeBitbucketOptions,
  fakeBitbucket,
} from '../../adapter-bitbucket/src/test-support/fake-bitbucket.ts';
import {
  GITHUB_BASE as DEPLOYMENTS_BASE,
  TOKEN as DEPLOYMENTS_TOKEN,
  type FakeDeployments,
  fakeGitHubDeployments,
  sampleDeployments,
} from '../../adapter-deployments/src/test-support/fake-deployments.ts';
// The same stand-ins the unit tests use; see stack.ts.
import { fakeGitHub, TOKEN as GITHUB_TOKEN } from '../../adapter-github/src/test-support/fake-github.ts';
import {
  type FakeGitLab,
  type FakeGitLabOptions,
  fakeGitLab,
  TOKEN as GITLAB_TOKEN,
} from '../../adapter-gitlab/src/test-support/fake-gitlab.ts';
import { fakeProxy } from '../../adapter-identity-proxy/src/test-support/fake-proxy.ts';
import { fakeJira, STAGE_TO_STATUS, TEAM_FIELD } from '../../adapter-jira/src/test-support/fake-jira.ts';
import {
  type FakeJiraServer,
  fakeJiraServer,
  TOKEN as JIRA_SERVER_TOKEN,
  jiraServerSeed,
} from '../../adapter-jira-server/src/test-support/fake-jira-server.ts';
import { openPlatform, platformDeployment } from '../../cli/src/tenants-command.ts';
import { answerOutside } from './outside.ts';
import { freePort, WEB_DIST } from './stack.ts';

/**
 * A multi-tenant deployment for the browser: the platform file with a platform store in a temporary
 * directory, a server started the way "rangefinder serve --platform" starts one, and a fake sign-in
 * provider on localhost that the platform admin, the sign-up page and every tenant use.
 *
 * Every name is `<name>.localhost` with the server's port: Chromium resolves `*.localhost` to the
 * loopback, so no hosts file and no wildcard DNS are needed. The server makes a few addresses
 * without a port (the link to a new tenant, the sign-up page's hand-back to a tenant, as a
 * deployment behind a proxy on port 80 or 443 would); `prepare` sends those on to the server's port.
 */

/**
 * The browser's own rule for names: every `*.localhost` address, on the usual port, is the
 * server's port on this machine. The server then sees the same Host and Origin a deployment
 * behind a proxy on port 80 does, and the addresses it makes without a port work as they are.
 */
export const browserArgs = (port: number): string[] => [
  `--host-resolver-rules=MAP *.localhost 127.0.0.1:${port}`,
];

/**
 * A browser keeps connections open between requests, and a server that is closing waits for them
 * (the server package's own close does not end them). A test is over when it closes the server, so
 * the connections are ended with it.
 */
const closeWithConnections = Server.prototype.close;
Server.prototype.close = function (this: Server, callback?: (error?: Error) => void) {
  const result = closeWithConnections.call(this, callback);
  this.closeAllConnections();
  return result;
};

export const PLATFORM_ADMIN = 'pat@platform.example';
export const SIGNUP_SECRET = 'signup-secret-for-e2e-tests-0123456789abcdef';
/** A provider that tenants may be pointed at from the Settings page: a public-looking name that only this file answers for. */
/** Organisations made by sign-up are at <address>.app.localhost: a base domain needs two labels. */
export const SIGNUP_DOMAIN = 'app.localhost';
export const SSO_ISSUER = 'https://sso.fake-idp.example';

export interface PlatformStackOptions {
  /** Turn on self-service sign-up in this mode. Left out: only platform admins make tenants. */
  signup?: {
    mode: 'open' | 'approval' | 'invite';
    maxTenantsPerPerson?: number;
    maxTenants?: number;
    inviteCodes?: string[];
    inviteSingleUse?: boolean;
  };
  /** One tenant listed in the platform file (id "listed"), changed in the file and not on the page. */
  listedTenant?: boolean;
  /** Limits (requests, outbound), as the platform file's limits section makes them. Left out: none. */
  limits?: PlatformLimitsConfig;
  /** Who the platform admins are. Default: PLATFORM_ADMIN. */
  platformAdmins?: string[];
  /**
   * Let tenants send their own telemetry (platform.telemetry.tenantExportersAllowed), to a collector at
   * https://collector.e2e.example that this stack answers and records. Left out: the platform file has no telemetry.
   */
  telemetry?: { allowedHosts?: string[] };
}

export interface TenantInput {
  id: string;
  name?: string;
  /** Who its first admins are, by address. */
  admins: string[];
  /** Other settings, merged over what the stack gives (no tracker, every module off). */
  config?: Record<string, unknown>;
  /** Connect its Jira and GitHub to a fake of its own, with its own slices. */
  connected?: boolean;
  /** Secrets written into the tenant's own vault as it is made, by name. */
  secrets?: Record<string, string>;
}

export interface Answer {
  status: number;
  text: string;
  json: Record<string, unknown> & { error?: string };
}

/** The platform API, as the platform admin: a request with the provider's signed assertion, as the proxy in front would add. */
class ApiClient {
  constructor(
    private readonly port: number,
    private readonly host: string,
    private readonly assertion: () => Promise<string>,
  ) {}

  async call(method: string, path: string, body?: unknown): Promise<Answer> {
    const token = await this.assertion();
    return new Promise((resolve, reject) => {
      const headers: Record<string, string> = { host: this.host, 'x-proxy-assertion': token };
      const payload = body === undefined ? undefined : JSON.stringify(body);
      if (payload !== undefined) headers['content-type'] = 'application/json';
      const req = request({ host: '127.0.0.1', port: this.port, path, method, headers }, (res) => {
        let text = '';
        res.on('data', (chunk) => {
          text += chunk;
        });
        res.on('end', () => {
          let json: Answer['json'] = {};
          try {
            json = JSON.parse(text);
          } catch {
            // Not JSON: the text is still there to look at.
          }
          resolve({ status: res.statusCode ?? 0, text, json });
        });
      });
      req.on('error', reject);
      req.end(payload);
    });
  }
}

export interface PlatformStack {
  port: number;
  /** Who each host's sign-in would say a person is: the fake identity-aware proxy of each tenant and of the platform. */
  proxy: ReturnType<typeof fakeProxy>;
  /** The platform admin page's host, the sign-up page's host, and a tenant's. */
  hosts: { platform: string; join: string };
  tenantHost(id: string): string;
  /** The address a browser uses for a host: http://<host>:<port>. */
  origin(host: string): string;
  /** The platform API, as the platform admin: for making the state a test starts from. */
  api: ApiClient;
  /** Makes a tenant through the platform API, and gives it the fakes it asks for. */
  makeTenant(input: TenantInput): Promise<void>;
  /** Gives a tenant's Jira address (https://<id>.atlassian.net) a fake Jira, for a tenant whose admin connects it from Settings. */
  fakeJiraFor(id: string): ReturnType<typeof fakeJira>;
  /**
   * A request as the server sees one from no browser: at `host`, signed in as `email` by the
   * sign-in of `provider` (a tenant's own, or "platform"), or by nobody, and with these cookies.
   */
  rawCall(
    host: string,
    method: string,
    path: string,
    options?: {
      as?: { provider: string; email: string };
      cookie?: string;
      body?: unknown;
      headers?: Record<string, string>;
    },
  ): Promise<Answer>;
  /** Signs a person up for an organisation the way the page's own form does (read the token, then send the form). */
  signUp(email: string, name: string, slug: string, inviteCode?: string): Promise<Answer>;
  /** The fakes behind a tenant's connections (null where it was not made connected). */
  jiraOf(id: string): ReturnType<typeof fakeJira> | null;
  githubOf(id: string): ReturnType<typeof fakeGitHub> | null;
  /**
   * A fake GitLab for a tenant (https://gitlab.example), with the sample projects and merge requests, and its token.
   * `more` adds projects (copies of the first sample one) by path, and `fake` is the fake's own options
   * (archived, renamed or redirected projects, group members).
   */
  fakeGitLabFor(
    id: string,
    options?: { more?: string[]; fake?: FakeGitLabOptions },
  ): {
    gitlab: FakeGitLab;
    token: string;
  };
  gitlabOf(id: string): FakeGitLab | null;
  /**
   * A fake Bitbucket Cloud for a tenant (https://bitbucket.example/2.0), with the sample repositories and pull
   * requests, and its token. `more` adds repositories (copies of the first sample one) by workspace/name, and
   * `fake` is the fake's own options (renamed or redirected repositories, workspace members).
   */
  fakeBitbucketFor(
    id: string,
    options?: { more?: string[]; fake?: FakeBitbucketOptions },
  ): {
    bitbucket: FakeBitbucket;
    token: string;
  };
  bitbucketOf(id: string): FakeBitbucket | null;
  /**
   * A fake Azure Boards for a tenant (https://devops.example/example-org, project "Claims Project"), with two
   * slices ready to pick up, and its token (a personal access token, sent as a Basic credential).
   */
  fakeAzureBoardsFor(id: string): { azureBoards: FakeAzureBoards; token: string };
  azureBoardsOf(id: string): FakeAzureBoards | null;
  /**
   * A fake Azure DevOps for a tenant (https://devops.example/example-org), with the sample repositories and pull
   * requests, and its token (a personal access token, sent as a Basic credential). `more` adds repositories
   * (copies of the first sample one) by project/repository; `fake` is the fake's own options.
   */
  fakeAzureReposFor(
    id: string,
    options?: { more?: string[]; fake?: FakeAzureReposOptions },
  ): {
    azure: FakeAzureRepos;
    token: string;
  };
  azureReposOf(id: string): FakeAzureRepos | null;
  /**
   * A fake GitHub deployments API for a tenant (https://api.github.example), with the sample
   * repositories example/service and example/worker, and its token (a bearer token). Reads only.
   */
  fakeDeploymentsFor(id: string): { deployments: FakeDeployments; token: string };
  deploymentsOf(id: string): FakeDeployments | null;
  /**
   * A fake Jira Server for a tenant (https://jira.example/jira, project CLAIM), with two slices ready to pick up,
   * and its token (a personal access token, sent as a bearer token).
   */
  fakeJiraServerFor(id: string): { jiraServer: FakeJiraServer; token: string };
  jiraServerOf(id: string): FakeJiraServer | null;
  /** Sends the addresses the server makes without a port on to the server, for a browser context. */
  prepare(context: BrowserContext): Promise<void>;
  /** A new person's browser: its own cookies, as another computer; signed in as `email` where given. */
  newPerson(browser: Browser, email?: string): Promise<{ context: BrowserContext; page: Page }>;
  /**
   * Who a browser context is signed in as, at every host it reaches: its requests carry that
   * person's signed assertion, as a proxy in front of the server would add it. null: nobody.
   */
  signInAs(context: BrowserContext, email: string | null): Promise<void>;
  /** What the stand-in collector (https://collector.e2e.example) was sent, and a way to send what is held now. Null: telemetry is not on. */
  telemetry: { requests: { url: string; text: string }[]; flush(): Promise<void> } | null;
  /** The platform's own environment and files, for a test that needs to see them. */
  env: Record<string, string>;
  dir: string;
  lines: string[];
  close(): Promise<void>;
}

const slugEnv = (id: string): string => id.toUpperCase().replace(/-/g, '_');

/** What a connected tenant's Jira holds: slices whose titles say whose they are. */
function jiraOf(id: string): ReturnType<typeof fakeJira> {
  const slice = (key: string) => ({
    key,
    title: `Slice of ${id}: ${key}`,
    stage: 'ready' as const,
    featureKey: null,
    owningTeam: 'claims',
    intent: '',
    examples: [],
    blockers: [],
    updatedAt: '2026-11-20T10:00:00.000Z',
    rank: null,
  });
  return fakeJira(
    { features: [], slices: [slice('CLAIM-1'), slice(`CLAIM-${id.length + 10}`)], tasks: [] } as never,
    { pageSize: 100, now: () => Date.parse('2026-11-23T00:00:00.000Z') },
  );
}

/** The names a fake sign-in provider answers to, for the sign-in check on the Settings page. */
function fakeResolver(names: string[]): () => void {
  const real = dnsPromises.lookup;
  (dnsPromises as { lookup: unknown }).lookup = (async (name: string, options?: unknown) => {
    if (names.includes(name)) {
      return (options as { all?: boolean } | undefined)?.all
        ? [{ address: '93.184.216.34', family: 4 }]
        : { address: '93.184.216.34', family: 4 };
    }
    return (real as (n: string, o?: unknown) => unknown)(name, options);
  }) as unknown;
  syncBuiltinESMExports();
  return () => {
    (dnsPromises as { lookup: unknown }).lookup = real;
    syncBuiltinESMExports();
  };
}

export async function startPlatformStack(
  options: PlatformStackOptions = {},
  givenPort?: number,
): Promise<PlatformStack> {
  const port = givenPort ?? (await freePort());
  const dir = mkdtempSync(join(tmpdir(), 'rangefinder-e2e-platform-'));
  mkdirSync(join(dir, 'tenants'));
  const hosts = { platform: 'platform.localhost', join: 'join.localhost' };
  // The browser is started so that every `*.localhost` name on the usual port is this server (see
  // `browserArgs`): an address is `http://<name>.localhost`, as it would be behind a proxy.
  const origin = (host: string) => `http://${host}`;
  const lines: string[] = [];
  const releases: Array<() => void> = [];
  const proxy = fakeProxy();

  const env: Record<string, string> = {
    E2E_PLATFORM_KEY: newKey(),
    [SIGNUP_SECRET_ENV]: SIGNUP_SECRET,
    E2E_INVITES: (options.signup?.inviteCodes ?? []).join(','),
  };

  // A fake Jira and GitHub for each connected tenant, found by who is asking: its own account.
  const jiras = new Map<string, ReturnType<typeof fakeJira>>();
  const githubs = new Map<string, ReturnType<typeof fakeGitHub>>();
  const gitlabs = new Map<string, FakeGitLab>();
  const bitbuckets = new Map<string, FakeBitbucket>();
  const azureBoardsFakes = new Map<string, FakeAzureBoards>();
  const azures = new Map<string, FakeAzureRepos>();
  const deploymentFakes = new Map<string, FakeDeployments>();
  const jiraServers = new Map<string, FakeJiraServer>();
  releases.push(
    answerOutside((target, init) => {
      const match = /^([a-z][a-z0-9-]*)\.atlassian\.net$/.exec(target.host);
      const jira = match?.[1] ? jiras.get(match[1]) : undefined;
      return jira
        ? jira.fetch(`https://example.atlassian.net${target.pathname}${target.search}`, init)
        : null;
    }),
    answerOutside((target, init) => {
      if (target.origin !== 'https://api.github.com') return null;
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      for (const [, github] of githubs)
        return auth === `Bearer ${GITHUB_TOKEN}` ? github.fetch(target.href, init) : null;
      return null;
    }),
    // A tenant's GitLab, at its own made-up address, with the token the fake expects in PRIVATE-TOKEN.
    answerOutside((target, init) => {
      if (target.origin !== 'https://gitlab.example') return null;
      const token = new Headers(init?.headers).get('private-token') ?? '';
      for (const [, gitlab] of gitlabs)
        return token === GITLAB_TOKEN ? gitlab.fetch(target.href, init) : null;
      return null;
    }),
    // A tenant's Bitbucket Cloud, at its own made-up address, with the token the fake expects as a bearer token.
    answerOutside((target, init) => {
      if (target.origin !== 'https://bitbucket.example') return null;
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      for (const [, bitbucket] of bitbuckets)
        return auth === `Bearer ${BITBUCKET_TOKEN}` ? bitbucket.fetch(target.href, init) : null;
      return null;
    }),
    // A tenant's Azure Boards, at its own made-up address, with the token the fake expects as Basic ":token".
    answerOutside((target, init) => {
      if (target.origin !== 'https://devops.example') return null;
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      const expected = `Basic ${Buffer.from(`:${AZURE_BOARDS_TOKEN}`).toString('base64')}`;
      for (const [, fake] of azureBoardsFakes)
        return auth === expected ? fake.fetch(target.href, init) : null;
      return null;
    }),
    // A tenant's Azure DevOps, at its own made-up address, with the token the fake expects as Basic ":token".
    answerOutside((target, init) => {
      if (target.origin !== 'https://devops.example') return null;
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      for (const [, azure] of azures)
        return auth === `Basic ${Buffer.from(`:${AZURE_REPOS_TOKEN}`).toString('base64')}`
          ? azure.fetch(target.href, init)
          : null;
      return null;
    }),
    // A tenant's GitHub deployments, at its own made-up API address, with the token the fake expects as a bearer token.
    answerOutside((target, init) => {
      if (target.origin !== DEPLOYMENTS_BASE) return null;
      for (const [, fake] of deploymentFakes) return fake.fetch(target.href, init);
      return null;
    }),
    // A tenant's Jira Server, at its own made-up address and context path, with the token the fake expects.
    answerOutside((target, init) => {
      if (target.origin !== 'https://jira.example') return null;
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      for (const [, fake] of jiraServers)
        return auth === `Bearer ${JIRA_SERVER_TOKEN}` ? fake.fetch(target.href, init) : null;
      return null;
    }),
    // The provider a tenant admin may point sign-in at from the Settings page.
    answerOutside((target) =>
      target.origin === SSO_ISSUER && target.pathname === '/.well-known/openid-configuration'
        ? Response.json({
            issuer: SSO_ISSUER,
            authorization_endpoint: `${SSO_ISSUER}/authorize`,
            token_endpoint: `${SSO_ISSUER}/token`,
            jwks_uri: `${SSO_ISSUER}/keys`,
            id_token_signing_alg_values_supported: ['ES256'],
          })
        : null,
    ),
    fakeResolver(['sso.fake-idp.example']),
  );

  releases.push(answerOutside((target) => proxy.respond(target.href.split('?')[0] ?? '')));
  // The stand-in collector for tenants' own telemetry: it records what it is sent and takes it.
  const collected: { url: string; text: string }[] = [];
  if (options.telemetry) {
    releases.push(
      answerOutside(async (target, init) => {
        if (target.hostname !== 'collector.e2e.example') return null;
        collected.push({ url: target.href, text: String(init?.body ?? '') });
        return Response.json({});
      }),
    );
  }
  const proxied = (name: string) => ({ kind: 'trusted-proxy', header: HEADER, ...proxy.settings(name) });

  const file: Record<string, unknown> = {
    server: { host: '127.0.0.1', port },
    store: { path: join(dir, 'platform.db'), keyEnv: 'E2E_PLATFORM_KEY' },
    platform: {
      adminHost: hosts.platform,
      admins: options.platformAdmins ?? [PLATFORM_ADMIN],
      identity: proxied('platform'),
      passableEnv: ['TENANT_'],
    },
    tenants: [] as unknown[],
    ...(options.telemetry
      ? {
          telemetry: {
            enabled: false,
            endpoint: 'https://platform-collector.e2e.example:4318',
            tenantExportersAllowed: true,
            ...(options.telemetry.allowedHosts ? { tenantAllowedHosts: options.telemetry.allowedHosts } : {}),
          },
        }
      : {}),
  };
  if (options.signup) {
    file.signup = {
      enabled: true,
      mode: options.signup.mode,
      baseDomain: SIGNUP_DOMAIN,
      host: hosts.join,
      secretEnv: SIGNUP_SECRET_ENV,
      scheme: 'http',
      maxTenantsPerPerson: options.signup.maxTenantsPerPerson ?? 1,
      ...(options.signup.maxTenants ? { maxTenants: options.signup.maxTenants } : {}),
      ...(options.signup.mode === 'invite'
        ? { inviteCodesEnv: 'E2E_INVITES', inviteSingleUse: options.signup.inviteSingleUse ?? false }
        : {}),
    };
  }
  if (options.listedTenant) {
    writeFileSync(
      join(dir, 'tenants', 'listed.json'),
      JSON.stringify({
        modules: { plan: false, review: false, boardSummary: false },
        tracker: { kind: 'none' },
        sourceControl: { kind: 'none' },
        identity: proxied('listed'),
        admins: ['lee@listed.example'],
      }),
    );
    (file.tenants as unknown[]).push({
      id: 'listed',
      name: 'Listed Org',
      hosts: ['listed.localhost'],
      config: 'tenants/listed.json',
      passEnv: [],
    });
  }
  const filePath = join(dir, 'platform.json');
  writeFileSync(filePath, JSON.stringify(file));

  const opened = openPlatform(filePath, env, 'needed');
  const limits = options.limits ? PlatformLimits.withDefaults(options.limits) : undefined;
  // Tenants' own exporters: the hub sends through the global fetch, which this stack answers (the guarded fetch is tried in the unit tests).
  const recorder = telemetryRecorder(opened.store);
  const hub = options.telemetry
    ? new TelemetryHub({
        version: 'e2e',
        tenantFetch: () => (input, init) => fetch(input, init),
        onStats: (id, kind, stats) => recorder.onStats(id, kind, stats),
      })
    : undefined;
  const telemetryFile = opened.platform.file.telemetry;
  const exporters =
    hub && telemetryFile
      ? new TenantExporterPolicy({ file: telemetryFile, hub, store: opened.store })
      : undefined;
  const parts = platformDeployment(
    opened,
    env,
    WEB_DIST,
    'e2e',
    (line) => lines.push(line),
    limits,
    hub ? { hub, ...(exporters ? { exporters } : {}) } : undefined,
  );
  let server: RunningServer;
  try {
    server = await startServer(
      {
        registry: opened.registry,
        server: { host: '127.0.0.1', port },
        maxHeld: 20,
        ...(limits ? { limits } : {}),
        ...(parts.platform ? { platform: parts.platform } : {}),
        ...(parts.signup ? { signup: parts.signup } : {}),
        onClose: opened.close,
      },
      {
        env,
        staticDir: WEB_DIST,
        version: 'e2e',
        log: (line) => lines.push(line),
        ...(hub ? { telemetryHub: hub, telemetryPropagateTo: [] } : {}),
        ...(exporters ? { tenantExporters: exporters } : {}),
      },
    );
  } catch (error) {
    opened.close();
    for (const release of releases) release();
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }

  const api = new ApiClient(port, hosts.platform, () => proxy.assert('platform', PLATFORM_ADMIN));
  const signedInAs = new WeakMap<BrowserContext, string | null>();
  const contexts = new Set<BrowserContext>();

  // A tenant made on the platform page has a sign-in of its own, named by its id. One made by
  // sign-up, and the platform's own two hosts, are signed in by the platform's: the same assertion
  // on every hop of the hand-back between them, as a browser keeps a header across a redirect.
  const providerOf = (host: string): string => {
    if (host.endsWith(`.${SIGNUP_DOMAIN}`)) return 'platform';
    const name = host.replace(/\.localhost$/, '');
    return name === 'platform' || name === 'join' ? 'platform' : name;
  };
  const tokens = new Map<string, string>();
  const tokenFor = async (provider: string, email: string): Promise<string> => {
    const key = `${provider}/${email}`;
    let token = tokens.get(key);
    if (!token) {
      token = await proxy.assert(provider, email);
      tokens.set(key, token);
    }
    return token;
  };

  const prepare = async (context: BrowserContext): Promise<void> => {
    // Every request to a host of this deployment carries who the person is, as a proxy would add it.
    await context.route(/^http:\/\/[^/:]+\.localhost\//, async (route) => {
      const email = signedInAs.get(context) ?? null;
      const headers = { ...route.request().headers() };
      delete headers[HEADER];
      if (email) {
        headers[HEADER] = await tokenFor(providerOf(new URL(route.request().url()).hostname), email);
      }
      await route.continue({ headers });
    });
  };

  const signInAs = async (context: BrowserContext, email: string | null): Promise<void> => {
    signedInAs.set(context, email);
    // Also for the hops no route sees (an address the server redirected to, with no port): those
    // can only be the sign-up host, which knows people by the platform's sign-in.
    await context.setExtraHTTPHeaders(email ? { [HEADER]: await tokenFor('platform', email) } : {});
  };

  const stack: PlatformStack = {
    port,
    proxy,
    hosts,
    tenantHost: (id) => `${id}.localhost`,
    origin,
    api,
    env,
    dir,
    lines,
    async makeTenant(input) {
      const prefix = `TENANT_${slugEnv(input.id)}`;
      let config = input.config ?? {};
      if (input.connected) {
        jiras.set(input.id, jiraOf(input.id));
        githubs.set(input.id, fakeGitHub(sampleSourceControl()));
        env[`${prefix}_JIRA_EMAIL`] = `bot@${input.id}.example`;
        env[`${prefix}_JIRA_TOKEN`] = `jira-token-of-${input.id}`;
        env[`${prefix}_GITHUB_TOKEN`] = GITHUB_TOKEN;
        config = {
          modules: { plan: false, review: false, boardSummary: false },
          tracker: {
            kind: 'jira',
            baseUrl: `https://${input.id}.atlassian.net`,
            projectKey: 'CLAIM',
            auth: { emailEnv: `${prefix}_JIRA_EMAIL`, tokenEnv: `${prefix}_JIRA_TOKEN` },
            statusMap: Object.fromEntries(
              Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
            ),
            owningTeamField: TEAM_FIELD,
          },
          sourceControl: {
            kind: 'github',
            tokenEnv: `${prefix}_GITHUB_TOKEN`,
            repos: [`${input.id}-org/${input.id}-repo`],
          },
          ...config,
        };
      }
      const made = await api.call('POST', '/platform-api/tenants', {
        id: input.id,
        name: input.name ?? input.id,
        hosts: [`${input.id}.localhost`],
        admins: input.admins,
        identity: proxied(input.id),
        config,
        ...(input.secrets ? { secrets: input.secrets } : {}),
      });
      if (made.status >= 300) throw new Error(`could not make tenant ${input.id}: ${made.text}`);
    },
    fakeJiraFor(id) {
      const made = jiraOf(id);
      jiras.set(id, made);
      return made;
    },
    async rawCall(host, method, path, options = {}) {
      const headers: Record<string, string> = { host, ...options.headers };
      if (options.as) headers[HEADER] = await tokenFor(options.as.provider, options.as.email);
      if (options.cookie) headers.cookie = options.cookie;
      const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
      if (payload !== undefined) headers['content-type'] = 'application/json';
      return new Promise((resolve, reject) => {
        const req = request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
          let text = '';
          res.on('data', (chunk) => {
            text += chunk;
          });
          res.on('end', () => {
            let json: Answer['json'] = {};
            try {
              json = JSON.parse(text);
            } catch {
              // Not JSON: the text is there to look at.
            }
            resolve({ status: res.statusCode ?? 0, text, json });
          });
        });
        req.on('error', reject);
        req.end(payload);
      });
    },
    async signUp(email, name, slug, inviteCode) {
      const as = { provider: 'platform', email };
      const me = await stack.rawCall(hosts.join, 'GET', '/signup-api/me', { as });
      return stack.rawCall(hosts.join, 'POST', '/signup-api/signup', {
        as,
        body: { name, slug, ...(inviteCode ? { inviteCode } : {}) },
        headers: { 'x-csrf-token': String(me.json.csrf) },
      });
    },
    fakeGitLabFor(id, options = {}) {
      const seed = sampleSourceControl();
      const first = seed.repos[0];
      if (first) for (const repo of options.more ?? []) seed.repos.push({ ...structuredClone(first), repo });
      const gitlab = fakeGitLab(seed, options.fake);
      gitlabs.set(id, gitlab);
      return { gitlab, token: GITLAB_TOKEN };
    },
    gitlabOf: (id) => gitlabs.get(id) ?? null,
    fakeBitbucketFor(id, options = {}) {
      const seed = sampleSourceControl();
      const first = seed.repos[0];
      if (first) for (const repo of options.more ?? []) seed.repos.push({ ...structuredClone(first), repo });
      const bitbucket = fakeBitbucket(seed, options.fake);
      bitbuckets.set(id, bitbucket);
      return { bitbucket, token: BITBUCKET_TOKEN };
    },
    bitbucketOf: (id) => bitbuckets.get(id) ?? null,
    fakeAzureBoardsFor(id) {
      const slice = (key: string) => ({
        key,
        title: `Slice of ${id}: ${key}`,
        stage: 'ready' as const,
        featureKey: null,
        owningTeam: 'claims',
        intent: '',
        examples: [],
        blockers: [],
        updatedAt: '2026-11-20T10:00:00.000Z',
        rank: null,
      });
      const azureBoards = fakeAzureBoards(
        azureBoardsSeed({ features: [], slices: [slice('X-1'), slice('X-2')], tasks: [] } as never),
        { pageSize: 100, now: () => Date.parse('2026-11-23T00:00:00.000Z') },
      );
      azureBoardsFakes.set(id, azureBoards);
      return { azureBoards, token: AZURE_BOARDS_TOKEN };
    },
    azureBoardsOf: (id) => azureBoardsFakes.get(id) ?? null,
    fakeAzureReposFor(id, options = {}) {
      const seed = azureSeed();
      const first = seed.repos[0];
      if (first) for (const repo of options.more ?? []) seed.repos.push({ ...structuredClone(first), repo });
      const azure = fakeAzureRepos(seed, options.fake);
      azures.set(id, azure);
      return { azure, token: AZURE_REPOS_TOKEN };
    },
    azureReposOf: (id) => azures.get(id) ?? null,
    fakeDeploymentsFor(id) {
      const deployments = fakeGitHubDeployments(sampleDeployments(new Date()));
      deploymentFakes.set(id, deployments);
      return { deployments, token: DEPLOYMENTS_TOKEN };
    },
    deploymentsOf: (id) => deploymentFakes.get(id) ?? null,
    fakeJiraServerFor(id) {
      const slice = (key: string) => ({
        key,
        title: `Slice of ${id}: ${key}`,
        stage: 'ready' as const,
        featureKey: null,
        owningTeam: 'claims',
        intent: '',
        examples: [],
        blockers: [],
        updatedAt: '2026-11-20T10:00:00.000Z',
        rank: null,
      });
      const jiraServer = fakeJiraServer(
        jiraServerSeed({ features: [], slices: [slice('X-1'), slice('X-2')], tasks: [] } as never),
        { pageSize: 100, now: () => Date.parse('2026-11-23T00:00:00.000Z') },
      );
      jiraServers.set(id, jiraServer);
      return { jiraServer, token: JIRA_SERVER_TOKEN };
    },
    jiraServerOf: (id) => jiraServers.get(id) ?? null,
    jiraOf: (id) => jiras.get(id) ?? null,
    githubOf: (id) => githubs.get(id) ?? null,
    telemetry: hub ? { requests: collected, flush: () => hub.flush() } : null,
    prepare,
    signInAs,
    async newPerson(browser, email) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 1600 } });
      contexts.add(context);
      await prepare(context);
      if (email) await signInAs(context, email);
      return { context, page: await context.newPage() };
    },
    async close() {
      for (const context of contexts) await context.close().catch(() => undefined);
      await server.close();
      for (const release of releases) release();
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return stack;
}

const SIGNUP_SECRET_ENV = 'E2E_SIGNUP_SECRET';
const HEADER = 'x-proxy-assertion';
