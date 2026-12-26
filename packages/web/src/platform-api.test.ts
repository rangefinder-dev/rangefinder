import { describe, expect, it } from 'vitest';
import { PlatformError, whyFailed } from './platform-api';

describe('whyFailed', () => {
  it('says plainly that the platform page asked too often', () => {
    expect(whyFailed(new PlatformError(429, 'rate_limited'))).toBe(
      'Too many requests just now. Wait a minute, then try again.',
    );
  });

  it('keeps the server own words where it gave some', () => {
    expect(whyFailed(new PlatformError(422, 'invalid_config', 'The host is taken.'))).toBe(
      'The host is taken.',
    );
  });
});
