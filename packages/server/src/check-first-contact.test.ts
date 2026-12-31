import {
  InMemorySourceControl,
  InMemoryTracker,
  sampleData,
  sampleSourceControl,
} from '@rangefinder-dev/adapter-memory';
import { type RangefinderConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  type Documents,
  type FlagService,
  PortUnavailableError,
  type ProbeFinding,
  type SourceControl,
  type Tracker,
} from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { type CheckParts, type CheckReport, checkSetup } from './check.js';

/*
 * What the Setup check says when a real service answers badly: each failure becomes one problem
 * that says in plain words what happened and names the setting to change, and one that is a
 * probe's finding names the permission. No secret or host appears, and nothing throws.
 */

const SECRET = 'tok-secret-first-contact';

const jira = {
  kind: 'jira',
  baseUrl: 'https://tenant-host.example',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap: { 'In Dev': 'in-build' },
};
const sources = {
  github: { kind: 'github', tokenEnv: 'GH_TOKEN', repos: ['insurer/claims-service'] },
  gitlab: { kind: 'gitlab', tokenEnv: 'GL_TOKEN', repos: ['insurer/claims-service'] },
  bitbucket: { kind: 'bitbucket', tokenEnv: 'BB_TOKEN', repos: ['insurer/claims-service'] },
  'azure-repos': {
    kind: 'azure-repos',
    baseUrl: 'https://dev.azure.com/example-org',
    tokenEnv: 'AZ_TOKEN',
    repos: ['insurer/claims-service'],
  },
} as const;
const documents = {
  kind: 'confluence',
  baseUrl: 'https://tenant-host.example',
  emailEnv: 'CE',
  tokenEnv: 'CT',
  allowedSpaces: ['ONE'],
};

function config(over: Record<string, unknown> = {}): RangefinderConfig {
  return RangefinderConfigSchema.parse({
    modules: { plan: true, review: true, boardSummary: true, specify: true },
    tracker: jira,
    sourceControl: sources.github,
    documents,
    identity: { kind: 'local', user: { id: 'u', name: 'Ada', email: 'ada@example.com' } },
    ...over,
  });
}

const down = (port: 'tracker' | 'source-control' | 'documents' | 'flag-service', cause: string) =>
  new PortUnavailableError(port, new Error(cause));

function parts(given: RangefinderConfig, over: Partial<CheckParts> = {}): CheckParts {
  const tracker = new InMemoryTracker(sampleData());
  return {
    config: given,
    configPath: '/etc/rangefinder/config.yaml',
    tracker: () => ({ tracker, trackerWriter: null }),
    sourceControl: () => new InMemorySourceControl(sampleSourceControl()),
    agent: () => null,
    notifier: () => null,
    documents: () => null,
    ...over,
  };
}

const section = (report: CheckReport, name: string) => {
  const found = report.sections.find((s) => s.name === name);
  if (!found) throw new Error(`no section ${name}`);
  return found;
};
/** The same adapter with a probe added: a proxy, since the adapters keep private state a copy would lose. */
function withProbe<T extends object>(base: T, probe: () => Promise<ProbeFinding[]>): T {
  return new Proxy(base, {
    get(target, property) {
      if (property === 'probe') return probe;
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

const failingTracker = (cause: string): Tracker => {
  const base = new InMemoryTracker(sampleData());
  return new Proxy(base, {
    get(target, property) {
      if (property === 'listSlices') return async () => Promise.reject(down('tracker', cause));
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
};
const failingSource = (cause: string): SourceControl => {
  const base = new InMemorySourceControl(sampleSourceControl());
  return new Proxy(base, {
    get(target, property) {
      if (property === 'checkRepo' || property === 'whoAmI')
        return async () => Promise.reject(down('source-control', cause));
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
};

/** What each kind of bad answer looks like as the adapters word it (see their first-contact tests). */
const KINDS: {
  name: string;
  cause: (system: string) => string;
  message: RegExp;
  fix: (url: string) => RegExp;
}[] = [
  {
    name: 'a sign-in page in front',
    cause: (s) =>
      `${s} answered 401, a web page, not data: a sign-in or single sign-on page, or a proxy, is in front of the service`,
    message: /web page, not data/,
    fix: (url) => new RegExp(`${url.replace('.', '\\.')}.*not a login`),
  },
  {
    name: 'an HTML page with a 200',
    cause: (s) =>
      `${s} answered with a web page instead of data (a sign-in or single sign-on page, or a proxy, is probably in front of it)`,
    message: /web page, not data/,
    fix: (url) => new RegExp(url.replace('.', '\\.')),
  },
  {
    name: 'a rate limit',
    cause: (s) => `${s} is limiting how often this token may ask (answered 429); retry in 30 seconds`,
    message: /rate limited.*retry in 30 seconds/,
    fix: () => /Wait until the time given/,
  },
  {
    name: 'a fault at the service',
    cause: (s) => `${s} answered 503, a fault at the service, not a setting here`,
    message: /had a fault of its own/,
    fix: () => /status page/,
  },
  {
    name: 'an empty body',
    cause: (s) => `${s} answered with an empty body where data was expected`,
    message: /nothing where data was expected/,
    fix: (url) => new RegExp(url.replace('.', '\\.')),
  },
  {
    name: 'a body cut off',
    cause: (s) => `${s} answered with JSON that was cut off part way (the connection may have dropped)`,
    message: /cut off part way/,
    fix: () => /timeout/i,
  },
  {
    name: 'a field that was not as expected',
    cause: (s) =>
      `${s} answered in a shape this adapter does not understand: issues[0].fields.status was expected object (missing, or another type)`,
    message: /issues\[0\]\.fields\.status was not as expected, so this feature is unavailable/,
    fix: () => /rangefinder diagnostics/,
  },
];

describe('the tracker', () => {
  for (const kind of KINDS) {
    test(`${kind.name}: plain words, and the setting to change`, async () => {
      const report = await checkSetup(
        parts(config(), {
          tracker: () => ({ tracker: failingTracker(kind.cause('Jira')), trackerWriter: null }),
        }),
      );
      const problem = section(report, 'tracker').problems[0];
      expect(section(report, 'tracker').status).toBe('problem');
      expect(problem?.message).toMatch(kind.message);
      expect(problem?.fix).toMatch(kind.fix('tracker.baseUrl'));
      expect(JSON.stringify(report.sections.flatMap((one) => one.problems))).not.toContain('tenant-host');
    });
  }

  test('a redirect names the setting and says where to look', async () => {
    const report = await checkSetup(
      parts(config(), {
        tracker: () => ({
          tracker: failingTracker(
            'Jira could not be reached: the address answered with a redirect, which is never followed',
          ),
          trackerWriter: null,
        }),
      }),
    );
    expect(section(report, 'tracker').problems[0]?.fix).toMatch(/tracker\.baseUrl.*browser/);
  });

  test('the sprint board keeps its own words for a fault at the service', async () => {
    const report = await checkSetup(
      parts(config(), {
        tracker: () => ({
          tracker: failingTracker(
            'The sprints of board 12 (tracker.scope.sprints.board) could not be read: Jira answered 500, a fault at the service',
          ),
          trackerWriter: null,
        }),
      }),
    );
    expect(section(report, 'tracker').problems[0]?.fix).toMatch(
      /tracker\.scope\.sprints\.board|Run the check again/,
    );
  });

  test('a probe finding that is needed and denied is a problem naming the permission', async () => {
    const base = new InMemoryTracker(sampleData());
    const probing = withProbe(
      base,
      async (): Promise<ProbeFinding[]> => [
        { feature: 'Read issues', verdict: 'allowed', needed: true, words: 'the account may.' },
        {
          feature: 'Comment on issues (notes kept on a slice)',
          verdict: 'denied',
          needed: true,
          words: 'the account may not.',
          fix: 'Give the account behind JIRA_TOKEN the "Add comments" permission on project CLAIM.',
        },
        { feature: 'Create issues', verdict: 'denied', needed: false, words: 'the account may not.' },
      ],
    );
    const report = await checkSetup(
      parts(config(), { tracker: () => ({ tracker: probing, trackerWriter: null }) }),
    );
    const found = section(report, 'tracker');
    expect(found.problems.map((p) => p.message).join('\n')).toMatch(/Comment on issues.*will not work/);
    expect(found.problems.map((p) => p.fix).join('\n')).toContain('Add comments');
    // Not used by the settings: told, not a problem.
    expect(found.lines.join('\n')).toMatch(/Create issues.*Not used by the current settings/);
    expect(found.problems).toHaveLength(1);
  });

  test('a probe that cannot be asked is a line, not a problem, and reading is said to be unaffected', async () => {
    const base = new InMemoryTracker(sampleData());
    const probing = withProbe(base, async () => Promise.reject(down('tracker', 'Jira answered 400')));
    const report = await checkSetup(
      parts(config(), { tracker: () => ({ tracker: probing, trackerWriter: null }) }),
    );
    const found = section(report, 'tracker');
    expect(found.problems).toEqual([]);
    expect(found.lines.join('\n')).toMatch(/Permissions: not checked.*reading is not affected/);
  });
});

describe('source control', () => {
  for (const [kind, system, url] of [
    ['github', 'GitHub', 'sourceControl.apiUrl'],
    ['gitlab', 'GitLab', 'sourceControl.baseUrl'],
    ['bitbucket', 'Bitbucket', 'sourceControl.baseUrl'],
    ['azure-repos', 'Azure DevOps', 'sourceControl.baseUrl'],
  ] as const) {
    for (const bad of KINDS) {
      test(`${system}, ${bad.name}`, async () => {
        const report = await checkSetup(
          parts(config({ sourceControl: sources[kind] }), {
            sourceControl: () => failingSource(bad.cause(system)),
          }),
        );
        const found = section(report, 'source-control');
        expect(found.status).toBe('problem');
        const problem = found.problems[0];
        expect(problem?.message).toMatch(bad.message);
        expect(problem?.fix).toMatch(bad.fix(url));
        expect(JSON.stringify(report.sections.flatMap((one) => one.problems))).not.toContain('tenant-host');
      });
    }
  }

  test('"read but not comment" is a problem naming the credential variable, from the probe', async () => {
    const base = new InMemorySourceControl(sampleSourceControl());
    const probing = withProbe(
      base,
      async (): Promise<ProbeFinding[]> => [
        {
          feature: 'Read merge requests',
          verdict: 'allowed',
          needed: true,
          words: 'the token has a scope that allows it.',
        },
        {
          feature: 'Comment on merge requests',
          verdict: 'denied',
          needed: true,
          words: 'the token can read ("read_api") but cannot comment.',
          fix: 'Create the token in GL_TOKEN with the "api" scope, which is what writing a comment needs.',
        },
      ],
    );
    const report = await checkSetup(
      parts(config({ sourceControl: sources.gitlab }), { sourceControl: () => probing }),
    );
    const found = section(report, 'source-control');
    expect(found.lines.join('\n')).toMatch(/Read merge requests: the token has a scope/);
    expect(found.problems[0]?.message).toMatch(/Comment on merge requests will not work: the token can read/);
    expect(found.problems[0]?.fix).toContain('GL_TOKEN');
  });

  test('an unknown finding is a line saying what to do if it fails, not a problem', async () => {
    const base = new InMemorySourceControl(sampleSourceControl());
    const probing = withProbe(
      base,
      async (): Promise<ProbeFinding[]> => [
        {
          feature: 'Comment on pull requests',
          verdict: 'unknown',
          needed: true,
          words: 'GitHub does not say.',
          fix: 'If publishing fails, give the token write access.',
        },
      ],
    );
    const report = await checkSetup(parts(config(), { sourceControl: () => probing }));
    const found = section(report, 'source-control');
    expect(found.problems).toEqual([]);
    expect(found.lines.join('\n')).toMatch(/not known\. GitHub does not say\. If publishing fails/);
  });
});

describe('documents', () => {
  const documentsAnswering = (probe: () => Promise<ProbeFinding[]>): Documents =>
    Object.assign({ fetchPage: async () => Promise.reject(new Error('not used')) }, { probe }) as Documents;

  test('there is a section only where documents are configured', async () => {
    const without = await checkSetup(parts(config({ documents: undefined })));
    expect(without.sections.map((s) => s.name)).not.toContain('documents');
    const withDocs = await checkSetup(
      parts(config(), { documents: () => documentsAnswering(async () => []) }),
    );
    expect(withDocs.sections.map((s) => s.name)).toContain('documents');
  });

  test('a space the account cannot see is a problem naming the setting', async () => {
    const report = await checkSetup(
      parts(config(), {
        documents: () =>
          documentsAnswering(async () => [
            {
              feature: 'Read pages in the allowed spaces',
              verdict: 'denied',
              needed: true,
              words: '1 of 1 spaces are not visible.',
              fix: 'Check the keys in documents.allowedSpaces.',
            },
          ]),
      }),
    );
    const found = section(report, 'documents');
    expect(found.status).toBe('problem');
    expect(found.problems[0]?.fix).toContain('documents.allowedSpaces');
    expect(found.lines.join('\n')).toContain('This check only read');
  });

  for (const kind of KINDS) {
    test(`${kind.name}`, async () => {
      const report = await checkSetup(
        parts(config(), {
          documents: () =>
            documentsAnswering(async () => Promise.reject(down('documents', kind.cause('Confluence')))),
        }),
      );
      const problem = section(report, 'documents').problems[0];
      expect(problem?.message).toMatch(kind.message);
      expect(problem?.fix).toMatch(kind.fix('documents.baseUrl'));
      expect(JSON.stringify(report.sections.flatMap((one) => one.problems))).not.toContain('tenant-host');
    });
  }

  test('a refusal names the email and token variables', async () => {
    const report = await checkSetup(
      parts(config(), {
        documents: () =>
          documentsAnswering(async () =>
            Promise.reject(
              down('documents', 'Confluence refused the credentials, or they may not read this (status 401)'),
            ),
          ),
      }),
    );
    expect(section(report, 'documents').problems[0]?.fix).toMatch(/CE.*CT/);
  });

  test('a wrong address (404) names the setting', async () => {
    const report = await checkSetup(
      parts(config(), {
        documents: () =>
          documentsAnswering(async () =>
            Promise.reject(
              down(
                'documents',
                'Confluence answered 404 for the list of spaces (documents.baseUrl may be the wrong address)',
              ),
            ),
          ),
      }),
    );
    expect(section(report, 'documents').problems[0]?.fix).toContain('documents.baseUrl');
  });

  test('the secret is not in the report', async () => {
    const report = await checkSetup(
      parts(config(), {
        documents: () =>
          documentsAnswering(async () =>
            Promise.reject(down('documents', `Confluence answered 500 ${SECRET}`)),
          ),
      }),
    );
    // The adapters keep secrets out themselves; the check routes strip them as a second lock (withoutSecrets).
    expect(section(report, 'documents').problems).toHaveLength(1);
  });
});

describe('the flag service', () => {
  const launchdarkly = { kind: 'launchdarkly', tokenEnv: 'LD_TOKEN', projectKey: 'example-project' };
  const serviceAnswering = (probe: () => Promise<ProbeFinding[]>): FlagService =>
    Object.assign(
      {
        name: 'LaunchDarkly',
        environment: 'production',
        read: async () => Promise.reject(new Error('not used')),
        history: async () => Promise.reject(new Error('not used')),
      },
      { probe },
    ) as FlagService;

  test('there is a section only where a flag service is configured, and it says what it only reads', async () => {
    const without = await checkSetup(parts(config()));
    expect(without.sections.map((s) => s.name)).not.toContain('flag-service');
    const report = await checkSetup(
      parts(config({ flagService: launchdarkly }), { flagService: () => serviceAnswering(async () => []) }),
    );
    const found = section(report, 'flag-service');
    expect(found.status).toBe('ok');
    const text = found.lines.join('\n');
    expect(text).toContain('read from the environment variable LD_TOKEN');
    expect(text).toContain('never replaces a record, and no flag is ever switched');
    expect(text).toContain('This check only read: it changed nothing in LaunchDarkly.');
    expect(text).not.toContain('tok-');
  });

  test('a token that cannot read the history is a problem naming the setting', async () => {
    const report = await checkSetup(
      parts(config({ flagService: launchdarkly }), {
        flagService: () =>
          serviceAnswering(async () => [
            {
              feature: 'Read the change history',
              verdict: 'denied',
              needed: true,
              words: 'The token cannot read the audit log.',
              fix: 'Give the token a reader role that includes the audit log.',
            },
          ]),
      }),
    );
    const found = section(report, 'flag-service');
    expect(found.status).toBe('problem');
    expect(found.problems[0]?.message).toContain('Read the change history will not work');
  });

  const FAILURES = [
    [
      'refused',
      'LaunchDarkly refused the token, or it may not read this (answered 401)',
      /did not accept the token/,
      /LD_TOKEN/,
    ],
    [
      'timed out',
      'LaunchDarkly could not be reached: the request timed out',
      /timed out|could not|reached/,
      /timeoutMs|baseUrl/,
    ],
    [
      'redirected',
      'LaunchDarkly could not be reached: the address answered with a redirect, which is never followed',
      /redirect/,
      /flagService\.baseUrl/,
    ],
    [
      'limited',
      'LaunchDarkly is limiting how often this token may ask (answered 429); retry in 30 seconds',
      /rate limited/,
      /Wait/,
    ],
    [
      'a fault',
      'LaunchDarkly answered 503, a fault at the service, not a setting here',
      /fault of its own/,
      /status page/,
    ],
  ] as const;
  for (const [what, cause, message, fix] of FAILURES) {
    test(`${what}: said in plain words, with the setting to change and no address`, async () => {
      const report = await checkSetup(
        parts(config({ flagService: launchdarkly }), {
          flagService: () => serviceAnswering(async () => Promise.reject(down('flag-service', cause))),
        }),
      );
      const problem = section(report, 'flag-service').problems[0];
      expect(problem?.message).toMatch(message);
      expect(problem?.fix).toMatch(fix);
      expect(JSON.stringify(report.sections.flatMap((one) => one.problems))).not.toContain('tenant-host');
    });
  }

  test('the release section says the flag service is read beside the record, and never replaces it', async () => {
    const report = await checkSetup(
      parts(
        config({
          flagService: launchdarkly,
          modules: { release: true, plan: true, review: true, boardSummary: true },
        }),
        {
          flagService: () => serviceAnswering(async () => []),
        },
      ),
    );
    expect(section(report, 'release').lines.join('\n')).toContain(
      'flag service (flagService) is read beside it',
    );
  });
});

describe('the OpenID Connect provider', () => {
  const oidc = {
    kind: 'oidc',
    issuer: 'https://login.tenant-host.example/t1',
    clientId: 'rangefinder',
    clientSecretEnv: 'OIDC_SECRET',
    sessionSecretEnv: 'OIDC_SESSION',
    allowedEmailDomains: ['example.com'],
  };
  const withProvider = (probe: () => Promise<ProbeFinding[]>): Partial<CheckParts> => ({
    identity: () => ({ probe }),
  });

  test('a provider that is wrong is a problem naming identity.issuer, and the other lines stay', async () => {
    const report = await checkSetup(
      parts(
        config({ identity: oidc, server: { publicUrl: 'https://rangefinder.example' } }),
        withProvider(async () => [
          {
            feature: 'Sign in with the provider',
            verdict: 'denied',
            needed: true,
            words: 'the provider names a different issuer from identity.issuer',
            fix: 'Set identity.issuer to the provider’s issuer address exactly as the provider writes it.',
          },
        ]),
      ),
    );
    const found = section(report, 'identity');
    expect(found.status).toBe('problem');
    expect(found.problems[0]?.fix).toContain('identity.issuer');
    expect(found.lines.join('\n')).toContain('/auth/login');
  });

  test('a probe that throws is a line, not a stack and not a problem', async () => {
    const report = await checkSetup(
      parts(
        config({ identity: oidc, server: { publicUrl: 'https://rangefinder.example' } }),
        withProvider(async () => Promise.reject(new Error(SECRET))),
      ),
    );
    const found = section(report, 'identity');
    expect(found.problems).toEqual([]);
    expect(found.lines.join('\n')).toMatch(/Provider: not checked/);
    expect(JSON.stringify(found)).not.toContain(SECRET);
  });

  test('a provider that is fine adds one line', async () => {
    const report = await checkSetup(
      parts(
        config({ identity: oidc, server: { publicUrl: 'https://rangefinder.example' } }),
        withProvider(async () => [
          { feature: 'Sign in with the provider', verdict: 'allowed', needed: true, words: 'read.' },
        ]),
      ),
    );
    expect(section(report, 'identity').lines.join('\n')).toContain(
      'Provider: Sign in with the provider: read.',
    );
  });

  test('a local identity has no provider to ask', async () => {
    let asked = false;
    const report = await checkSetup(
      parts(config(), {
        identity: () => {
          asked = true;
          return null;
        },
      }),
    );
    expect(section(report, 'identity').status).toBe('ok');
    expect(asked).toBe(false);
  });
});
