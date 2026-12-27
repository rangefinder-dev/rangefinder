import { describe, expect, it } from 'vitest';
import { ApiError } from './api';
import { errorMessage } from './load';

describe('errorMessage on a server that serves several organisations', () => {
  it('says plainly that there were too many requests', () => {
    expect(errorMessage(new ApiError(429, 'rate_limited'))).toBe(
      'Too many requests just now. Wait a minute, then try again',
    );
    // Whatever the server calls it, a 429 is a limit.
    expect(errorMessage(new ApiError(429, 'unknown'))).toMatch(/Too many requests/);
  });

  it('says when the organisation is suspended or waiting for approval', () => {
    expect(errorMessage(new ApiError(503, 'tenant_suspended'))).toMatch(/suspended/);
    expect(errorMessage(new ApiError(503, 'tenant_pending'))).toMatch(/waiting for a platform administrator/);
  });

  it('keeps the plain fallback for anything else', () => {
    expect(errorMessage(new ApiError(500, 'boom'))).toBe('Something went wrong');
  });
});

describe('errorMessage when a backend is down', () => {
  it.each(['tracker_unavailable', 'source-control_unavailable', 'documents_unavailable'])(
    'sends %s to the Setup check, where an admin can see why',
    (code) => {
      expect(errorMessage(new ApiError(502, code))).toMatch(
        /An admin can find out why on the Setup check page/,
      );
    },
  );
});
