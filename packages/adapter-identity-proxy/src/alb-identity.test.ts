import { generateKeyPairSync, sign } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { AwsAlbIdentityConfigSchema } from './alb-config.js';
import { AwsAlbIdentity } from './alb-identity.js';

const ARN =
  'arn:aws:elasticloadbalancing:ap-southeast-2:123456789012:loadbalancer/app/my-alb/50dc6c495c0c9188';
const KID = '11111111-2222-3333-4444-555555555555';
const NOW = 1_800_000_000_000;
const ISSUER = 'https://idp.example/issuer';

const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const PEM = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString();

const config = (extra: Record<string, unknown> = {}) =>
  AwsAlbIdentityConfigSchema.parse({ kind: 'aws-alb', loadBalancerArn: ARN, issuer: ISSUER, ...extra });

/** The ALB's own shape: standard base64, padding kept, signed over the text as sent. */
function token(
  options: {
    header?: Record<string, unknown>;
    payload?: Record<string, unknown>;
    key?: typeof pair.privateKey;
    padded?: boolean;
  } = {},
): string {
  const header = {
    typ: 'JWT',
    kid: KID,
    alg: 'ES256',
    iss: ISSUER,
    signer: ARN,
    exp: NOW / 1000 + 60,
    ...options.header,
  };
  const payload = {
    sub: 'u-1',
    email: 'ann@example.com',
    email_verified: 'true',
    name: 'Ann',
    iss: ISSUER,
    exp: NOW / 1000 + 60,
    ...options.payload,
  };
  const enc = (value: object) => {
    const b64 = Buffer.from(JSON.stringify(value)).toString('base64');
    return options.padded === false ? b64.replace(/=+$/, '').replaceAll('+', '-').replaceAll('/', '_') : b64;
  };
  const text = `${enc(header)}.${enc(payload)}`;
  const signature = sign('sha256', Buffer.from(text), {
    key: options.key ?? pair.privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return `${text}.${signature.toString('base64')}`;
}

function harness(extra: Record<string, unknown> = {}) {
  const asked: string[] = [];
  const warned: string[] = [];
  let now = NOW;
  let status = 200;
  let body = PEM;
  const identity = new AwsAlbIdentity(config(extra), {
    now: () => now,
    logger: { warn: (m) => warned.push(m) },
    fetch: (async (url: string) => {
      asked.push(url);
      return new Response(body, { status });
    }) as unknown as typeof fetch,
  });
  return {
    asked,
    warned,
    identity,
    advance: (ms: number) => {
      now += ms;
    },
    answer: (s: number, b = PEM) => {
      status = s;
      body = b;
    },
    who: (value: string | undefined) =>
      identity.identify({ headers: value === undefined ? {} : { 'x-amzn-oidc-data': value } }),
  };
}

describe('signing people in from an ALB', () => {
  test('a padded token signed by the configured load balancer signs the person in', async () => {
    const h = harness();
    const user = await h.who(token());
    expect(user).toMatchObject({ id: 'u-1', email: 'ann@example.com', name: 'Ann', emailVerified: true });
    expect(h.asked).toEqual([`https://public-keys.auth.elb.ap-southeast-2.amazonaws.com/${KID}`]);
  });

  test('a token that is a proper unpadded JWT works too', async () => {
    expect(await harness().who(token({ padded: false }))).toMatchObject({ id: 'u-1' });
  });

  test('the key is kept: the second request does not ask AWS again', async () => {
    const h = harness();
    await h.who(token());
    await h.who(token());
    expect(h.asked).toHaveLength(1);
  });

  test('a token from another load balancer is refused before any key is fetched', async () => {
    const h = harness();
    const stranger = ARN.replace('my-alb', 'their-alb');
    expect(await h.who(token({ header: { signer: stranger } }))).toBeNull();
    expect(h.asked).toEqual([]);
    expect(h.warned).toEqual(['aws-alb identity: signer mismatch']);
  });

  test('a token signed by someone else with our signer in it is refused', async () => {
    const h = harness();
    expect(await h.who(token({ key: other.privateKey }))).toBeNull();
    expect(h.warned).toEqual(['aws-alb identity: bad signature']);
  });

  test('a changed payload is refused', async () => {
    const [head, , sig] = token().split('.') as [string, string, string];
    const forged = Buffer.from(
      JSON.stringify({ sub: 'admin', email: 'a@example.com', iss: ISSUER, exp: NOW / 1000 + 60 }),
    ).toString('base64');
    expect(await harness().who(`${head}.${forged}.${sig}`)).toBeNull();
  });

  test('only ES256 is allowed, and nothing is fetched for another algorithm', async () => {
    const h = harness();
    expect(await h.who(token({ header: { alg: 'RS256' } }))).toBeNull();
    expect(await h.who(token({ header: { alg: 'none' } }))).toBeNull();
    expect(h.asked).toEqual([]);
  });

  test('a key id that is not a plain id is never put in an address', async () => {
    const h = harness();
    expect(await h.who(token({ header: { kid: '../../evil' } }))).toBeNull();
    expect(h.asked).toEqual([]);
    expect(h.warned).toEqual(['aws-alb identity: key id unusable']);
  });

  test('an expired token, a wrong issuer and a missing expiry are each refused', async () => {
    const h = harness();
    expect(await h.who(token({ payload: { exp: NOW / 1000 - 120 } }))).toBeNull();
    expect(await h.who(token({ payload: { iss: 'https://other' } }))).toBeNull();
    expect(await h.who(token({ payload: { exp: undefined } }))).toBeNull();
    expect(h.warned).toEqual([
      'aws-alb identity: token expired',
      'aws-alb identity: issuer mismatch',
      'aws-alb identity: token has no expiry',
    ]);
  });

  test('a token that expires later is accepted, and refused once its time has passed', async () => {
    const h = harness();
    const t = token();
    expect(await h.who(t)).not.toBeNull();
    h.advance(200_000);
    expect(await h.who(t)).toBeNull();
  });

  test('clientId, when set, must match the token', async () => {
    const h = harness({ clientId: 'abc' });
    expect(await h.who(token({ header: { client: 'abc' } }))).not.toBeNull();
    expect(await h.who(token({ header: { client: 'zzz' } }))).toBeNull();
    expect(await h.who(token())).toBeNull();
  });

  test('allowedEmailDomains narrows who is signed in', async () => {
    const h = harness({ allowedEmailDomains: ['corp.example'] });
    expect(await h.who(token())).toBeNull();
    expect(await h.who(token({ payload: { email: 'bo@corp.example' } }))).not.toBeNull();
  });

  test('an unconfirmed address ("false" as text) signs nobody in', async () => {
    expect(await harness().who(token({ payload: { email_verified: 'false' } }))).toBeNull();
  });

  test('no header, junk, joined tokens, and huge tokens are all nobody', async () => {
    const h = harness();
    expect(await h.who(undefined)).toBeNull();
    expect(await h.who('')).toBeNull();
    expect(await h.who('a.b')).toBeNull();
    expect(await h.who(`${token()}, ${token()}`)).toBeNull();
    expect(await h.who('a'.repeat(20_000))).toBeNull();
  });

  test('the key server being down means nobody, and the key is asked for again later', async () => {
    const h = harness();
    h.answer(500);
    expect(await h.who(token())).toBeNull();
    h.answer(200);
    expect(await h.who(token())).toBeNull(); // too soon: not asked again yet
    h.advance(6000);
    expect(await h.who(token())).not.toBeNull();
  });

  test('a key that is not a P-256 public key is not used', async () => {
    const h = harness();
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 })
      .publicKey.export({ type: 'spki', format: 'pem' })
      .toString();
    h.answer(200, rsa);
    expect(await h.who(token())).toBeNull();
  });

  test('forged key ids cannot make a flood of calls to AWS', async () => {
    const h = harness();
    h.answer(404);
    for (let i = 0; i < 50; i += 1) await h.who(token({ header: { kid: `fake-${i}` } }));
    expect(h.asked.length).toBe(1);
  });
});

describe('the ALB config', () => {
  test('wants an Application Load Balancer ARN', () => {
    expect(() => config({ loadBalancerArn: 'arn:aws:s3:::bucket' })).toThrow();
    expect(() => config({ loadBalancerArn: 'my-alb' })).toThrow();
  });
  test('refuses settings it does not know', () => {
    expect(() => config({ jwksUrl: 'https://x.example/keys' })).toThrow();
  });
});

describe('groups', () => {
  test('are read from the named claim, and only those wanted are kept', async () => {
    const identity = new AwsAlbIdentity(config({ claims: { groups: 'cognito:groups' } }), {
      now: () => NOW,
      keepGroups: new Set(['readers', 'owners']),
      fetch: (async () => new Response(PEM)) as unknown as typeof fetch,
    });
    const user = await identity.identify({
      headers: {
        'x-amzn-oidc-data': token({ payload: { 'cognito:groups': ['readers', 'noise', 'readers', 7, ''] } }),
      },
      remoteAddress: '',
    });
    expect(user?.groups).toEqual(['readers']);
  });

  test('are not read when the config names no claim', async () => {
    const h = harness();
    expect((await h.who(token({ payload: { groups: ['owners'] } })))?.groups).toBeUndefined();
  });
});
