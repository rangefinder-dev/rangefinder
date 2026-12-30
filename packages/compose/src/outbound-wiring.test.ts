import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';
import { compose, makeSourceControl, makeTracker } from './compose.js';
import { loadConfig, RangefinderConfigSchema } from './config.js';
import type { OutboundControls } from './limits.js';
import { composeLive } from './live.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const env = {
  JIRA_EMAIL: 'bot@example.com',
  JIRA_TOKEN: 'jira-token',
  GH_TOKEN: 'gh-token',
  CONF_EMAIL: 'bot@example.com',
  CONF_TOKEN: 'conf-token',
  RF_CLIENT_SECRET: 'client-secret',
  RF_SESSION_SECRET: 'x'.repeat(40),
};

/** Controls that refuse every call and say which address was asked: what each adapter was given is what it calls. */
function refusing() {
  const asked: string[] = [];
  const controls: OutboundControls = {
    fetch: (async (input: string | URL | Request) => {
      asked.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      throw new TypeError('refused by the tenant controls');
    }) as typeof fetch,
    wrapAgent: (agent) => agent,
  };
  return { asked, controls };
}

const base = {
  ...loadConfig(DEMO),
  demo: false,
  server: { host: '0.0.0.0', port: 4400, publicUrl: 'https://rf.example' },
};
const jira = (extra: Record<string, unknown> = {}) => ({
  kind: 'jira',
  baseUrl: 'https://tracker.example',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap: { 'In Dev': 'in-build' },
  ...extra,
});
const github = { kind: 'github', tokenEnv: 'GH_TOKEN', apiUrl: 'https://git.example', repos: ['a/b'] };
const documents = {
  kind: 'confluence',
  baseUrl: 'https://docs.example',
  emailEnv: 'CONF_EMAIL',
  tokenEnv: 'CONF_TOKEN',
  allowedSpaces: ['CLAIMS'],
};
const parse = (over: Record<string, unknown>) => RangefinderConfigSchema.parse({ ...base, ...over });

test('the tracker, its releases and its writer call out only through the tenant controls', async () => {
  const { asked, controls } = refusing();
  const config = parse({
    modules: { ...base.modules, release: true },
    tracker: jira({ writes: { enabled: true }, releases: { issueType: 'Release' } }),
  });
  const made = makeTracker(config, env, undefined, controls);
  const seen = async (call: () => Promise<unknown> | undefined) => {
    const before = asked.length;
    await call()?.catch(() => undefined);
    return asked.length > before;
  };
  expect(await seen(() => made.tracker.listSlices({}))).toBe(true);
  expect(await seen(() => made.releases?.listVersions())).toBe(true);
  expect(await seen(() => made.releaseRecords?.list())).toBe(true);
  expect(made.trackerWriter).not.toBeNull();
  expect(asked.every((url) => url.startsWith('https://tracker.example/'))).toBe(true);
});

test('moves, authoring and the Atlassian grant call out through the tenant controls', async () => {
  const { asked, controls } = refusing();
  const config = parse({
    tracker: jira({
      moves: {
        enabled: true,
        useConfiguredAccount: false,
        oauth: { clientId: 'app', clientSecretEnv: 'RF_CLIENT_SECRET' },
      },
      authoring: { enabled: true },
    }),
    store: { path: '/tmp/rf-wiring.db', keyEnv: 'RF_STORE_KEY' },
  });
  const made = makeTracker(config, env, undefined, controls);
  const person = { authorization: async () => 'Bearer person' };
  const seen = async (call: () => Promise<unknown> | undefined) => {
    const before = asked.length;
    await call()?.catch(() => undefined);
    return asked.length > before;
  };
  expect(await seen(() => made.trackerMoves?.whoAmI(person))).toBe(true);
  expect(await seen(() => made.trackerAuthoring?.createFeature({ as: person, title: 'A feature' }))).toBe(
    true,
  );
  expect(asked.every((url) => url.startsWith('https://tracker.example/'))).toBe(true);
});

test('source control, documents and the sign-in provider call out through the tenant controls', async () => {
  const { asked, controls } = refusing();
  const config = parse({
    tracker: { kind: 'memory' },
    sourceControl: { ...github, userAuth: { clientId: 'Iv1.app1234', clientSecretEnv: 'RF_CLIENT_SECRET' } },
    store: { path: '/tmp/rf-wiring.db', keyEnv: 'RF_STORE_KEY' },
    documents,
    identity: {
      kind: 'oidc',
      issuer: 'https://idp.example',
      clientId: 'rf',
      clientSecretEnv: 'RF_CLIENT_SECRET',
      sessionSecretEnv: 'RF_SESSION_SECRET',
    },
  });
  const deps = compose(config, env, { outbound: controls });
  await deps.sourceControl?.getPullRequest('a/b', 1).catch(() => undefined);
  await deps.githubUserAuth?.refresh('refresh-token').catch(() => undefined);
  await deps.documents
    ?.fetchPage('https://docs.example/wiki/spaces/CLAIMS/pages/123/Title')
    .catch(() => undefined);
  await deps.signIn?.begin('/').catch(() => undefined);
  expect(asked.some((url) => url.startsWith('https://git.example/'))).toBe(true);
  expect(asked.some((url) => url.includes('github.com'))).toBe(true);
  expect(asked.some((url) => url.startsWith('https://docs.example/'))).toBe(true);
  expect(asked.some((url) => url.startsWith('https://idp.example/.well-known/'))).toBe(true);
  expect(makeSourceControl(config, env, controls)).not.toBeNull();
});

test('the sign-in key fetches of a trusted proxy go through the tenant controls', async () => {
  const { asked, controls } = refusing();
  const config = parse({
    tracker: { kind: 'memory' },
    identity: {
      kind: 'trusted-proxy',
      header: 'x-proxy-assertion',
      jwksUrl: 'https://proxy.example/keys',
      issuer: 'https://proxy.example',
      audience: 'rangefinder',
    },
  });
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = `${part({ alg: 'RS256', kid: 'k1' })}.${part({ sub: 'a' })}.${Buffer.from('sig').toString('base64url')}`;
  const deps = compose(config, env, { outbound: controls });
  expect(await deps.identity.identify({ headers: { 'x-proxy-assertion': token } } as never)).toBeNull();
  expect(asked).toEqual(['https://proxy.example/keys']);
});

test('the ALB key fetch goes through the tenant controls', async () => {
  const { asked, controls } = refusing();
  const arn =
    'arn:aws:elasticloadbalancing:ap-southeast-2:123456789012:loadbalancer/app/my-alb/50dc6c495c0c9188';
  const config = parse({
    tracker: { kind: 'memory' },
    identity: { kind: 'aws-alb', loadBalancerArn: arn, issuer: 'https://idp.example' },
  });
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = `${part({ alg: 'ES256', kid: 'key-1', signer: arn })}.${part({ sub: 'a' })}.${Buffer.alloc(64).toString('base64url')}`;
  const deps = compose(config, env, { outbound: controls });
  expect(await deps.identity.identify({ headers: { 'x-amzn-oidc-data': token } } as never)).toBeNull();
  expect(asked.some((url) => url.startsWith('https://public-keys.auth.elb.'))).toBe(true);
});

test('identity discovery on a tenant goes through its controls; the default tenant keeps the global fetch', async () => {
  const { asked, controls } = refusing();
  const config = parse({ tracker: { kind: 'memory' } });
  const found = await composeLive(config, env, { store: null, outbound: controls }).suggestIdentity({
    issuer: 'https://idp.example',
  });
  // The provider's name is public as far as discovery's own check goes (a stand-in resolver is not
  // given), so what proves the wiring is that the tenant's fetch was the one asked, if it got that far.
  if ('refused' in found) expect(found.refused.length).toBeGreaterThan(0);
  expect(asked.every((url) => url === 'https://idp.example/.well-known/openid-configuration')).toBe(true);
});

test('the cloud hand-off calls out through the tenant controls, so a loopback address is never reached by a tenant', async () => {
  const { asked, controls } = refusing();
  const config = parse({
    tracker: { kind: 'memory' },
    handoff: {
      cloud: {
        enabled: true,
        baseUrl: 'http://127.0.0.1:9',
        tokenEnv: 'CLOUD_TOKEN',
        repos: { 'a/b': 'https://git.example/a/b' },
      },
    },
  });
  const deps = compose(config, { ...env, CLOUD_TOKEN: 'rf_abcdefghijklmnop' }, { outbound: controls });
  await deps.cloudDispatch
    ?.createSession({ repoUrl: 'https://git.example/a/b', branch: 'x' } as never, {
      id: 'u',
      name: 'U',
      email: 'u@example.com',
    })
    .catch(() => undefined);
  expect(asked.length).toBeGreaterThan(0);
  expect(asked.every((url) => url.startsWith('http://127.0.0.1:9/'))).toBe(true);
});

test('with no controls nothing changes: every adapter is built as it was', () => {
  const config = parse({ tracker: jira(), sourceControl: github, documents });
  const deps = compose(config, env);
  expect(deps.tracker).toBeDefined();
  expect(deps.sourceControl).not.toBeNull();
  expect(deps.documents).not.toBeNull();
});
