import { describe, expect, it } from 'vitest';
import type { RangefinderConfig } from './config.js';
import { sessionPolicyOf } from './sessions.js';

const oidc = (sessionHours: number, idleMinutes: number) =>
  ({ kind: 'oidc', sessionHours, idleMinutes }) as unknown as RangefinderConfig['identity'];

describe('sessionPolicyOf', () => {
  it('uses what the sign-in section says when the platform sets no maximum', () => {
    expect(sessionPolicyOf(oidc(12, 30))).toEqual({ hours: 12, idleMinutes: 30 });
  });

  it('holds hours to the platform maximum', () => {
    expect(sessionPolicyOf(oidc(720, 30), { hours: 24, idleMinutes: 0 })).toEqual({
      hours: 24,
      idleMinutes: 30,
    });
  });

  it('holds idle time to the platform maximum, and a tenant that asked for no idle limit gets the maximum', () => {
    expect(sessionPolicyOf(oidc(8, 600), { hours: 720, idleMinutes: 60 }).idleMinutes).toBe(60);
    expect(sessionPolicyOf(oidc(8, 0), { hours: 720, idleMinutes: 60 }).idleMinutes).toBe(60);
    expect(sessionPolicyOf(oidc(8, 20), { hours: 720, idleMinutes: 60 }).idleMinutes).toBe(20);
  });

  it('keeps no idle limit when neither side sets one', () => {
    expect(sessionPolicyOf(oidc(8, 0), { hours: 720, idleMinutes: 0 }).idleMinutes).toBe(0);
  });

  it('falls back to a plain default for kinds that keep no sessions', () => {
    const proxy = { kind: 'trusted-proxy' } as unknown as RangefinderConfig['identity'];
    expect(sessionPolicyOf(proxy)).toEqual({ hours: 8, idleMinutes: 120 });
  });
});
