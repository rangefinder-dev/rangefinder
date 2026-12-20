import { describe, expect, it } from 'vitest';
import { describeProxyRequirements, TrustedProxyIdentityConfigSchema } from './config.js';

const minimal = {
  kind: 'trusted-proxy',
  header: 'x-proxy-assertion',
  jwksUrl: 'https://proxy.example/keys',
  issuer: 'https://proxy.example',
  audience: 'rangefinder',
};

const parse = (extra: Record<string, unknown> = {}) =>
  TrustedProxyIdentityConfigSchema.safeParse({ ...minimal, ...extra });

describe('TrustedProxyIdentityConfigSchema', () => {
  it('fills in the defaults', () => {
    expect(TrustedProxyIdentityConfigSchema.parse(minimal)).toEqual({
      ...minimal,
      algorithms: ['ES256', 'RS256'],
      claims: { id: 'sub', email: 'email', name: 'name' },
      adminsNeedVerifiedEmail: true,
      clockToleranceSeconds: 30,
      jwksCacheSeconds: 600,
      timeoutMs: 5000,
    });
  });

  it('accepts a list of audiences and partial claim names', () => {
    const config = TrustedProxyIdentityConfigSchema.parse({
      ...minimal,
      audience: ['a', 'b'],
      claims: { id: 'user_id' },
      allowedEmailDomains: [' Example.COM '],
    });
    expect(config.audience).toEqual(['a', 'b']);
    expect(config.claims).toEqual({ id: 'user_id', email: 'email', name: 'name' });
    expect(config.allowedEmailDomains).toEqual(['example.com']);
  });

  it.each(['none', 'None', 'NONE', 'HS256', 'HS384', 'HS512', 'hs256'])('refuses the algorithm %s', (alg) => {
    const result = parse({ algorithms: ['ES256', alg] });
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).toContain('can never be allowed');
  });

  it('refuses unknown algorithms and an empty allow-list', () => {
    expect(parse({ algorithms: ['ES256K'] }).success).toBe(false);
    expect(parse({ algorithms: [] }).success).toBe(false);
  });

  it.each([
    'http://proxy.example/keys',
    'file:///etc/keys.json',
    'not a url',
    'https://user:pass@proxy.example/keys',
  ])('refuses the key address %s', (jwksUrl) => {
    expect(parse({ jwksUrl }).success).toBe(false);
  });

  it('refuses unknown settings, at the top and inside claims', () => {
    expect(parse({ trustForwardedEmail: true }).success).toBe(false);
    expect(parse({ claims: { picture: 'picture' } }).success).toBe(false);
    expect(parse({ claims: { groups: 'groups' } }).success).toBe(true);
  });

  it('refuses a header name that is not lower-case, and other bad values', () => {
    expect(parse({ header: 'X-Proxy-Assertion' }).success).toBe(false);
    expect(parse({ header: 'x proxy' }).success).toBe(false);
    expect(parse({ clockToleranceSeconds: 301 }).success).toBe(false);
    expect(parse({ audience: [] }).success).toBe(false);
    expect(parse({ issuer: '' }).success).toBe(false);
    expect(parse({ allowedEmailDomains: ['@example.com'] }).success).toBe(false);
    expect(parse({ allowedEmailDomains: [] }).success).toBe(false);
    expect(parse({ kind: 'local' }).success).toBe(false);
  });
});

describe('describeProxyRequirements', () => {
  it('names the header, issuer, audience and key address in plain sentences', () => {
    const text = describeProxyRequirements(
      TrustedProxyIdentityConfigSchema.parse({ ...minimal, allowedEmailDomains: ['example.com'] }),
    );
    expect(text).toContain('"x-proxy-assertion"');
    expect(text).toContain('"https://proxy.example"');
    expect(text).toContain('"rangefinder"');
    expect(text).toContain('https://proxy.example/keys');
    expect(text).toContain('example.com');
    expect(text).toContain('only from the proxy');
    expect(text).not.toContain('—');
  });
});
