import { sampleData } from '@rangefinder-dev/adapter-memory';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { CANARY, HOSTILE_FAILURES, HOSTILE_RESPONSES, REDIRECT_RESPONSE } from '@rangefinder-dev/testing';
import { describe, expect, test } from 'vitest';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraTracker } from './jira-tracker.js';
import { fakeJira, singleProjectSeed } from './test-support/fake-jira.js';

/*
 * First contact with a real Jira: the answers a fake never gives. Whatever comes back, a read ends
 * as a PortUnavailableError whose words say what kind of answer it was, and never as a TypeError or
 * a ZodError, and never repeats the token, the account, the site's address or anything it said.
 */

const TOKEN = 'tok-secret-first-contact';
const EMAIL = 'bot@tenant-host.example';
const HOST = 'https://tenant-host.example';

const config = JiraTrackerConfigSchema.parse({
  kind: 'jira',
  baseUrl: HOST,
  projectKey: 'CLAIM',
  auth: { emailEnv: 'E', tokenEnv: 'T' },
  statusMap: { 'In Dev': 'in-build' },
  rankField: 'customfield_10019',
});

/** For the tests that use the fake, which answers only at its own address. */
const fakeConfig = JiraTrackerConfigSchema.parse({
  kind: 'jira',
  baseUrl: 'https://example.atlassian.net',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'E', tokenEnv: 'T' },
  statusMap: { 'In Dev': 'in-build' },
  rankField: 'customfield_10019',
});

const answering = (make: () => Response): typeof fetch => (async () => make()) as unknown as typeof fetch;
const failing = (error: () => Error): typeof fetch =>
  (async () => {
    throw error();
  }) as unknown as typeof fetch;

async function causeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    expect(error).toBeInstanceOf(PortUnavailableError);
    const cause = (error as PortUnavailableError).cause;
    expect(cause).toBeInstanceOf(Error);
    return (cause as Error).message;
  }
  throw new Error('it did not fail');
}

function leaks(text: string): void {
  for (const secret of [
    TOKEN,
    EMAIL,
    'tenant-host',
    CANARY,
    Buffer.from(`${EMAIL}:${TOKEN}`).toString('base64'),
  ]) {
    expect(text).not.toContain(secret);
  }
}

describe('Jira answers badly', () => {
  for (const hostile of HOSTILE_RESPONSES) {
    test(`${hostile.name}: a specific cause, and nothing leaked`, async () => {
      const tracker = new JiraTracker(
        config,
        { email: EMAIL, token: TOKEN },
        { fetch: answering(hostile.make) },
      );
      const cause = await causeOf(tracker.listSlices({}));
      expect(cause).toMatch(hostile.cause);
      leaks(cause);
    });
  }

  test(REDIRECT_RESPONSE.name, async () => {
    const tracker = new JiraTracker(
      config,
      { email: EMAIL, token: TOKEN },
      { fetch: answering(REDIRECT_RESPONSE.make) },
    );
    const cause = await causeOf(tracker.listSlices({}));
    expect(cause).toMatch(REDIRECT_RESPONSE.cause);
    leaks(cause);
  });

  for (const failure of HOSTILE_FAILURES) {
    test(`${failure.name}: a specific cause, and nothing leaked`, async () => {
      const tracker = new JiraTracker(
        config,
        { email: EMAIL, token: TOKEN },
        { fetch: failing(failure.error) },
      );
      const cause = await causeOf(tracker.listSlices({}));
      expect(cause).toMatch(failure.cause);
      leaks(cause);
    });
  }

  test('a search answer with a renamed field names the field and quotes no value', async () => {
    const seed = singleProjectSeed(sampleData());
    const jira = fakeJira(seed);
    const inner = jira.fetch;
    // Every issue's "fields" is renamed, as a different Jira version might.
    const renamed: typeof fetch = async (input, init) => {
      const response = await inner(input, init);
      if (!String(input).includes('/search/jql')) return response;
      const body = (await response.json()) as { issues?: Record<string, unknown>[] };
      for (const issue of body.issues ?? []) {
        issue.fieldsRenamed = issue.fields;
        delete issue.fields;
      }
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const tracker = new JiraTracker(fakeConfig, { email: EMAIL, token: TOKEN }, { fetch: renamed });
    const cause = await causeOf(tracker.listSlices({}));
    expect(cause).toMatch(/shape this adapter does not understand: .*fields/);
    leaks(cause);
  });
});

describe('the read-only probe of what the account may do', () => {
  const seed = () => singleProjectSeed(sampleData());
  const make = (options: Parameters<typeof fakeJira>[1] = {}, overrides: Record<string, unknown> = {}) => {
    const jira = fakeJira(seed(), options);
    return new JiraTracker(
      JiraTrackerConfigSchema.parse({ ...fakeConfig, ...overrides }),
      { email: EMAIL, token: TOKEN },
      { fetch: jira.fetch },
    );
  };

  test('says per feature what the account may do', async () => {
    const found = await make({ deniedPermissions: ['ADD_COMMENTS'] }, { writes: { enabled: true } }).probe();
    const by = Object.fromEntries(found.map((one) => [one.feature, one]));
    expect(by['Read issues']).toMatchObject({ verdict: 'allowed', needed: true });
    expect(by['Comment on issues (notes kept on a slice)']).toMatchObject({
      verdict: 'denied',
      needed: true,
    });
    expect(by['Comment on issues (notes kept on a slice)']?.fix).toContain('tracker.writes.enabled');
    expect(by['Edit issues']).toMatchObject({ verdict: 'allowed', needed: false });
  });

  test('a denied comment permission is not needed while writes are off', async () => {
    const found = await make({ deniedPermissions: ['ADD_COMMENTS'] }).probe();
    expect(found.find((one) => one.feature.startsWith('Comment'))).toMatchObject({
      verdict: 'denied',
      needed: false,
    });
  });

  test('an answer without the permissions says "unknown" and names the field', async () => {
    const found = await make({ permissionsAnswer: { somethingElse: true } }).probe();
    expect(found).toHaveLength(1);
    expect(found[0]?.verdict).toBe('unknown');
    expect(found[0]?.words).toMatch(/permissions/);
  });

  test('only reads', async () => {
    const jira = fakeJira(seed());
    const methods: string[] = [];
    const watching: typeof fetch = (input, init) => {
      methods.push(init?.method ?? 'GET');
      return jira.fetch(input, init);
    };
    await new JiraTracker(fakeConfig, { email: EMAIL, token: TOKEN }, { fetch: watching }).probe();
    expect(new Set(methods)).toEqual(new Set(['GET']));
  });

  test('a refused credential is thrown like any other read, with the status', async () => {
    const tracker = new JiraTracker(
      config,
      { email: EMAIL, token: TOKEN },
      { fetch: answering(() => new Response('{}', { status: 401 })) },
    );
    expect(await causeOf(tracker.probe())).toMatch(/answered 401/);
  });
});
