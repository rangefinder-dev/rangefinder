import { describe, expect, it } from 'vitest';
import { ApiError, api } from './api';
import { jsonResponse, mockFetch, sliceDetail } from './test/fixtures';

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

describe('api', () => {
  it('returns the parsed body on success', async () => {
    mockFetch(
      jsonResponse(200, {
        user: { id: 'u1', name: 'Ada Example', email: 'ada@example.com' },
        modules: { plan: true, review: false, boardSummary: false },
      }),
    );
    const me = await api.me();
    expect(me.user.name).toBe('Ada Example');
  });

  it('uses the error field of the body as the code', async () => {
    mockFetch(jsonResponse(502, { error: 'tracker_unavailable' }));
    const error = await failure(api.listSlices());
    expect(error.status).toBe(502);
    expect(error.code).toBe('tracker_unavailable');
  });

  it("uses code 'unknown' when the error body is not JSON", async () => {
    mockFetch(new Response('<html>Bad gateway</html>', { status: 502 }));
    const error = await failure(api.listSlices());
    expect(error.status).toBe(502);
    expect(error.code).toBe('unknown');
  });

  it("uses code 'unknown' when the error body has no error field", async () => {
    mockFetch(jsonResponse(500, { message: 'nope' }));
    const error = await failure(api.listSlices());
    expect(error.status).toBe(500);
    expect(error.code).toBe('unknown');
  });

  it("uses status 0 and code 'network' when fetch rejects", async () => {
    mockFetch(new TypeError('Failed to fetch'));
    const error = await failure(api.me());
    expect(error.status).toBe(0);
    expect(error.code).toBe('network');
  });

  it("uses code 'bad_response' when a 200 body is missing required fields", async () => {
    mockFetch(jsonResponse(200, { slices: [{ key: 'CLAIM-1' }] }));
    const error = await failure(api.listSlices());
    expect(error.status).toBe(200);
    expect(error.code).toBe('bad_response');
  });

  it("uses code 'bad_response' when a 200 body is not JSON", async () => {
    mockFetch(new Response('<html>index</html>', { status: 200 }));
    const error = await failure(api.me());
    expect(error.code).toBe('bad_response');
  });

  it('URL-encodes the slice key', async () => {
    const fetchMock = mockFetch(jsonResponse(200, sliceDetail));
    await api.getSlice('A/B 1');
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/slices/A%2FB%201');
  });
});
