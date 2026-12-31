import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, it } from 'vitest';
import { LaunchDarklyConfigSchema } from './config.js';
import { directionOf, kindOf, LaunchDarklyFlags } from './launchdarkly-flags.js';
import { type FakeFlag, fakeLaunchDarkly } from './test-support/fake-launchdarkly.js';

const BASE = 'https://ld.example.test';
const TOKEN = 'api-example-token-value-0000';
const config = LaunchDarklyConfigSchema.parse({
  kind: 'launchdarkly',
  baseUrl: BASE,
  tokenEnv: 'EXAMPLE_LD_TOKEN',
  projectKey: 'example-project',
});

const NOW = Date.parse('2026-12-01T10:00:00.000Z');
const photo: FakeFlag = {
  key: 'claims.photo-upload',
  environments: {
    test: { on: true, fallthrough: { variation: 0 }, lastModified: NOW - 86_400_000 },
    production: {
      on: true,
      lastModified: NOW,
      fallthrough: {
        rollout: {
          variations: [
            { variation: 0, weight: 25_000 },
            { variation: 1, weight: 75_000 },
          ],
        },
      },
    },
  },
};

function setup(over: { flags?: FakeFlag[] } = {}) {
  const fake = fakeLaunchDarkly(BASE, 'example-project', TOKEN, { flags: over.flags ?? [photo] });
  const flags = new LaunchDarklyFlags(config, TOKEN, { fetch: fake.fetch });
  return { fake, flags };
}

const failure = async (run: () => Promise<unknown>): Promise<string> => {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(PortUnavailableError);
    expect((error as PortUnavailableError).port).toBe('flag-service');
    return String((error as Error).cause instanceof Error ? (error as Error).cause?.message : '');
  }
  throw new Error('expected a failure');
};

describe('reading a flag', () => {
  it('says where it stands in every environment, with the token in the header and nothing in the address', async () => {
    const { fake, flags } = setup();
    const flag = await flags.read('claims.photo-upload');
    expect(flag.existence).toBe('there');
    expect(flag.environments.map((env) => [env.key, env.on, env.rung, env.audience])).toEqual([
      ['test', true, 'everyone', null],
      ['production', true, 'group', '25% of users'],
    ]);
    expect(flag.environments[1]?.changedAt).toBe('2026-12-01T10:00:00.000Z');
    const [request] = fake.requests;
    expect(request?.url).toBe(`${BASE}/api/v2/flags/example-project/claims.photo-upload`);
    expect(request?.authorization).toBe(TOKEN);
    expect(request?.url).not.toContain(TOKEN);
    expect(request?.redirect).toBe('error');
    expect(request?.hasSignal).toBe(true);
    expect(request?.apiVersion).toMatch(/^\d{8}$/);
  });

  it('only ever reads', async () => {
    const { fake, flags } = setup();
    await flags.read('claims.photo-upload');
    await flags.history('claims.photo-upload', new Date(0));
    await flags.probe();
    expect(fake.requests.length).toBeGreaterThan(2);
    expect(fake.writes).toEqual([]);
    expect(fake.requests.every((one) => one.method === 'GET')).toBe(true);
    expect(
      Object.getOwnPropertyNames(Object.getPrototypeOf(flags)).filter((n) =>
        /^(set|toggle|update|write|switch|create|delete)/i.test(n),
      ),
    ).toEqual([]);
  });

  it('says an archived flag is archived', async () => {
    const { flags } = setup({ flags: [{ ...photo, archived: true }] });
    expect((await flags.read('claims.photo-upload')).existence).toBe('archived');
  });

  it('tells a removed flag from one that was never there, by the service history', async () => {
    const { fake, flags } = setup({ flags: [] });
    expect(await flags.read('claims.photo-upload')).toEqual({
      existence: 'not-found',
      environments: [],
      removedAt: null,
    });
    fake.audit.push({ flagKey: 'claims.photo-upload', date: NOW, actions: ['deleteFlag'] });
    expect(await flags.read('claims.photo-upload')).toEqual({
      existence: 'removed',
      environments: [],
      removedAt: '2026-12-01T10:00:00.000Z',
    });
  });

  it('never puts a key LaunchDarkly cannot hold in an address', async () => {
    const { fake, flags } = setup();
    for (const key of ['../x', 'a b', 'a/b', '', 'x'.repeat(101), 'a?b=1']) {
      expect((await flags.read(key)).existence).toBe('not-found');
      expect(await flags.history(key, new Date(0))).toEqual([]);
    }
    expect(fake.requests).toEqual([]);
  });
});

describe('the history of a flag', () => {
  it('lists the changes in the window, newest first, with no person and no text of the service’s', async () => {
    const { fake, flags } = setup();
    fake.audit.push(
      {
        flagKey: 'claims.photo-upload',
        date: NOW - 3_600_000,
        actions: ['updateOn'],
        environment: 'production',
        shortDescription: 'Turned on [Ana Lima](mailto:ana@example.test) in Production',
        member: { firstName: 'Ana', lastName: 'Lima', email: 'ana@example.test' },
      },
      { flagKey: 'claims.photo-upload', date: NOW, actions: ['updateRules'], environment: 'test' },
      { flagKey: 'claims.photo-upload', date: NOW - 10 * 86_400_000, actions: ['createFlag'] },
      { flagKey: 'other.flag', date: NOW, actions: ['updateOn'] },
    );
    const changes = await flags.history('claims.photo-upload', new Date(NOW - 86_400_000));
    expect(changes).toEqual([
      { at: '2026-12-01T10:00:00.000Z', kind: 'targeting', environment: 'test', direction: null },
      { at: '2026-12-01T09:00:00.000Z', kind: 'switched', environment: 'production', direction: 'on' },
    ]);
    expect(JSON.stringify(changes)).not.toMatch(/Ana|Lima|@/);
  });

  it('is limited, and asks for no more than the limit', async () => {
    const { fake, flags } = setup();
    for (let i = 0; i < 5; i += 1) {
      fake.audit.push({ flagKey: 'claims.photo-upload', date: NOW - i * 1000, actions: ['updateOn'] });
    }
    expect(await flags.history('claims.photo-upload', new Date(0), 2)).toHaveLength(2);
    expect(fake.requests.at(-1)?.url).toContain('limit=2');
  });

  it('is refused plainly where the token cannot read the audit log', async () => {
    const { fake, flags } = setup();
    fake.auditForbidden = true;
    expect(await failure(() => flags.history('claims.photo-upload', new Date(0)))).toMatch(
      /refused the token.*403/,
    );
  });
});

describe('when LaunchDarkly cannot be asked', () => {
  it('says a wrong token was refused, without the token or the address', async () => {
    const fake = fakeLaunchDarkly(BASE, 'example-project', TOKEN, { flags: [photo] });
    const flags = new LaunchDarklyFlags(config, 'api-wrong-token-1111', { fetch: fake.fetch });
    const why = await failure(() => flags.read('claims.photo-upload'));
    expect(why).toMatch(/refused the token/);
    for (const secret of ['api-wrong-token-1111', TOKEN, BASE, 'ld.example.test'])
      expect(why).not.toContain(secret);
  });

  it('says when the network is down, and when a redirect was not followed', async () => {
    const { fake, flags } = setup();
    fake.down = true;
    expect(await failure(() => flags.read('claims.photo-upload'))).toBe(
      'LaunchDarkly could not be reached: ECONNREFUSED',
    );
    fake.down = false;
    fake.redirectTo = 'https://elsewhere.example.test/';
    expect(await failure(() => flags.read('claims.photo-upload'))).toMatch(
      /redirect, which is never followed/,
    );
  });

  it('says it is being limited, and when to try again', async () => {
    const { fake, flags } = setup();
    fake.nextAnswer = new Response('{}', { status: 429, headers: { 'retry-after': '30' } });
    expect(await failure(() => flags.read('claims.photo-upload'))).toMatch(/limiting.*retry in 30 seconds/);
  });

  it('says a web page is not data, even for a 404', async () => {
    const { fake, flags } = setup();
    fake.nextAnswer = new Response('<html></html>', {
      status: 404,
      headers: { 'content-type': 'text/html' },
    });
    expect(await failure(() => flags.read('claims.photo-upload'))).toMatch(/web page instead of data/);
    fake.nextAnswer = new Response('<html></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    });
    expect(await failure(() => flags.read('claims.photo-upload'))).toMatch(/web page/);
  });

  it('says which field was wrong in an answer it does not understand, quoting no value', async () => {
    const { fake, flags } = setup();
    fake.nextAnswer = new Response(
      JSON.stringify({ key: 'x', environments: { production: { on: 'secret-value' } } }),
      {
        status: 200,
        headers: { 'content-type': 'application/json' },
      },
    );
    const why = await failure(() => flags.read('claims.photo-upload'));
    expect(why).toMatch(/shape this adapter does not understand/);
    expect(why).not.toContain('secret-value');
  });

  it('says a server fault is the service’s, not a setting', async () => {
    const { fake, flags } = setup();
    fake.nextAnswer = new Response('', { status: 503 });
    expect(await failure(() => flags.read('claims.photo-upload'))).toMatch(
      /answered 503.*fault at the service/,
    );
  });

  it('refuses an answer larger than it reads', async () => {
    const { fake, flags } = setup();
    fake.nextAnswer = new Response('x'.repeat(2_100_000), { status: 200 });
    expect(await failure(() => flags.read('claims.photo-upload'))).toMatch(/more than this adapter reads/);
  });
});

describe('the probe', () => {
  it('finds the project, the environment and the history readable', async () => {
    const { flags } = setup();
    const found = await flags.probe();
    expect(found.map((one) => [one.feature, one.verdict])).toEqual([
      ['Read flags in the project', 'allowed'],
      ['The environment is there', 'allowed'],
      ['Read the change history', 'allowed'],
    ]);
  });

  it('says what is missing: an environment, the audit log, the project', async () => {
    const { fake, flags } = setup();
    fake.projectEnvironments = ['test'];
    fake.auditForbidden = true;
    const found = await flags.probe();
    expect(found.find((one) => one.feature === 'The environment is there')).toMatchObject({
      verdict: 'denied',
      fix: expect.stringContaining('flagService.environment'),
    });
    expect(found.find((one) => one.feature === 'Read the change history')?.verdict).toBe('denied');
    const other = new LaunchDarklyFlags({ ...config, projectKey: 'nope' }, TOKEN, { fetch: fake.fetch });
    expect((await other.probe())[0]).toMatchObject({
      verdict: 'denied',
      fix: expect.stringContaining('flagService.projectKey'),
    });
  });
});

describe('kinds and directions', () => {
  it('reads which way a switch went, and says nothing where the words do not', () => {
    expect(directionOf('Turned off the flag')).toBe('off');
    expect(directionOf('TURNED ON the flag')).toBe('on');
    expect(directionOf('Changed the flag')).toBeNull();
  });

  it('classifies what an entry did', () => {
    expect(kindOf(['deleteFlag'])).toBe('removed');
    expect(kindOf(['updateOn'])).toBe('switched');
    expect(kindOf(['updateFallthrough'])).toBe('targeting');
    expect(kindOf(['archiveFlag'])).toBe('archived');
    expect(kindOf(['createFlag'])).toBe('created');
    expect(kindOf(['updateName'])).toBe('other');
  });
});
