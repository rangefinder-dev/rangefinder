import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sampleData, sampleSourceControl } from '@rangefinder-dev/adapter-memory';
import { RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { type RunningServer, startServer } from '@rangefinder-dev/server';
import { newKey } from '@rangefinder-dev/store';
// The stand-ins for Jira, GitHub and the identity provider are the adapters' own test support,
// which no package exports: the same fakes the unit tests use, so a change to the requests the
// adapters make has to be made there on purpose.
import { fakeGitHub, TOKEN as GITHUB_TOKEN } from '../../adapter-github/src/test-support/fake-github.ts';
import {
  fakeJira,
  STAGE_TO_STATUS,
  singleProjectSeed,
  TEAM_FIELD,
} from '../../adapter-jira/src/test-support/fake-jira.ts';
import { CLIENT_ID, type FakeIdp, fakeIdp, ISSUER } from './idp.ts';
import { answerOutside } from './outside.ts';

const here = dirname(fileURLToPath(import.meta.url));
export const WEB_DIST = join(here, '../../web/dist');

export interface StackOptions {
  /** "memory": the sample data held in memory. "jira": the same data behind a fake Jira (and a fake GitHub). Default memory. */
  tracker?: 'memory' | 'jira' | 'none';
  /** "local": one person, always signed in. "oidc": sign in at the fake provider. Default local. */
  identity?: 'local' | 'oidc';
  /** Local identity: whether the one person is an admin. Default true. */
  admin?: boolean;
  /** OpenID Connect: who is an admin (by address). Default admin@example.test. */
  admins?: string[];
  /** Let people move cards (sample data with local identity only). Default true there. */
  moves?: boolean;
  /** Keep a store (settings, audit of changes). Default true. */
  store?: boolean;
  /** Modules to switch on or off, over the e2e defaults. */
  modules?: Record<string, boolean>;
  /** Anything else for the config file, merged over what the stack builds (top level keys). */
  config?: Record<string, unknown>;
}

export interface Stack {
  /** http://localhost:<port>: the address a browser uses (the sign-in's redirect is to it too). */
  url: string;
  idp: FakeIdp | null;
  jira: ReturnType<typeof fakeJira> | null;
  github: ReturnType<typeof fakeGitHub> | null;
  close(): Promise<void>;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

/** The time the sample is written as of: fixed, so what is stale and what is fresh never changes. */
const TODAY = new Date('2026-11-23T00:00:00.000Z');

export async function startStack(options: StackOptions = {}): Promise<Stack> {
  const tracker = options.tracker ?? 'memory';
  const identity = options.identity ?? 'local';
  const port = await freePort();
  const url = `http://localhost:${port}`;
  const dir = mkdtempSync(join(tmpdir(), 'rangefinder-e2e-'));
  const releases: Array<() => void> = [];
  const env: Record<string, string> = {
    E2E_STORE_KEY: newKey(),
    E2E_JIRA_EMAIL: 'bot@example.test',
    E2E_JIRA_TOKEN: 'jira-token-e2e',
    E2E_GITHUB_TOKEN: GITHUB_TOKEN,
    E2E_OIDC_SECRET: 'oidc-client-secret-e2e',
    E2E_SESSION_SECRET: 'session-secret-for-e2e-tests-0123456789abcdef',
  };

  let jira: Stack['jira'] = null;
  let github: Stack['github'] = null;
  let trackerPart: Record<string, unknown>;
  let sourceControlPart: Record<string, unknown>;
  if (tracker === 'jira') {
    jira = fakeJira(singleProjectSeed(sampleData(TODAY)), { pageSize: 100, now: () => TODAY.getTime() });
    github = fakeGitHub(sampleSourceControl());
    const fakeJiraRef = jira;
    const fakeGithubRef = github;
    releases.push(
      answerOutside((target, init) =>
        target.host === 'example.atlassian.net' ? fakeJiraRef.fetch(target.href, init) : null,
      ),
      answerOutside((target, init) =>
        target.origin === 'https://api.github.com' ? fakeGithubRef.fetch(target.href, init) : null,
      ),
    );
    trackerPart = {
      kind: 'jira',
      baseUrl: 'https://example.atlassian.net',
      projectKey: 'CLAIM',
      auth: { emailEnv: 'E2E_JIRA_EMAIL', tokenEnv: 'E2E_JIRA_TOKEN' },
      statusMap: Object.fromEntries(
        Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage]),
      ),
      owningTeamField: TEAM_FIELD,
    };
    sourceControlPart = {
      kind: 'github',
      tokenEnv: 'E2E_GITHUB_TOKEN',
      repos: ['insurer/claims-service', 'insurer/ios-app', 'insurer/android-app'],
    };
  } else if (tracker === 'none') {
    trackerPart = { kind: 'none' };
    sourceControlPart = { kind: 'none' };
  } else {
    trackerPart = {
      kind: 'memory',
      ...(options.moves === false || identity !== 'local'
        ? {}
        : { moves: { enabled: true, useConfiguredAccount: true } }),
    };
    sourceControlPart = { kind: 'memory' };
  }

  let idp: FakeIdp | null = null;
  let identityPart: Record<string, unknown>;
  if (identity === 'oidc') {
    idp = await fakeIdp();
    const provider = idp;
    releases.push(answerOutside((target, init) => provider.respond(target, init)));
    identityPart = {
      kind: 'oidc',
      issuer: ISSUER,
      clientId: CLIENT_ID,
      clientSecretEnv: 'E2E_OIDC_SECRET',
      sessionSecretEnv: 'E2E_SESSION_SECRET',
      redirectUri: `${url}/auth/callback`,
    };
  } else {
    identityPart = {
      kind: 'local',
      user: { id: 'ada', name: 'Ada Admin', email: 'admin@example.test' },
    };
  }

  const admins =
    identity === 'oidc'
      ? (options.admins ?? ['admin@example.test'])
      : options.admin === false
        ? ['someone-else@example.test']
        : ['admin@example.test'];
  const config = RangefinderConfigSchema.parse({
    server: { host: '127.0.0.1', port },
    modules: { plan: false, review: true, boardSummary: true, operate: true, ...options.modules },
    tracker: trackerPart,
    sourceControl: sourceControlPart,
    identity: identityPart,
    admins,
    defaultTeam: null,
    ...(options.store === false ? {} : { store: { path: join(dir, 'store.db'), keyEnv: 'E2E_STORE_KEY' } }),
    ...options.config,
  });

  let server: RunningServer;
  try {
    server = await startServer(config, { env, staticDir: WEB_DIST, version: 'e2e', log: () => undefined });
  } catch (error) {
    for (const release of releases) release();
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  return {
    url,
    idp,
    jira,
    github,
    async close() {
      await server.close();
      for (const release of releases) release();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Jira's search and changelog reads are POSTs: they read. Everything else that is not a GET writes. */
const READING_POSTS = ['/rest/api/3/search/jql', '/rest/api/3/changelog/bulkfetch'];

/** The requests a fake Jira has had that would have written something. */
export function jiraWrites(jira: NonNullable<Stack['jira']>): Array<{ method: string; path: string }> {
  return jira.calls
    .filter((call) => call.method !== 'GET' && !READING_POSTS.some((path) => call.path.startsWith(path)))
    .map(({ method, path }) => ({ method, path }));
}
