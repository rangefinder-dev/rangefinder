/**
 * Stand-ins for Prometheus and Grafana: a `fetch` that answers the few requests the adapters make,
 * in the shapes the adapters were written from memory to read, and records every request. No test
 * reaches a network. These are written by the same hand as the adapters, so they prove the adapters
 * agree with themselves and nothing about the real services.
 */

export interface RecordedRequest {
  method: string;
  /** The address with its query string, as sent. */
  url: string;
  path: string;
  params: Record<string, string>;
  authorization: string | null;
}

export interface FakeSeries {
  metric: Record<string, string>;
  /** The value at a moment (seconds since the epoch). */
  at: (seconds: number) => number;
}

export interface FakePrometheusOptions {
  /** The bearer token the stand-in wants. Left out, none is wanted. */
  token?: string;
  alerts?: Array<{
    labels: Record<string, string>;
    annotations?: Record<string, string>;
    state: string;
    activeAt?: string;
  }>;
  /** What each query text answers with. A text not listed is refused with 400, as a wrong query is. */
  results?: Record<string, FakeSeries[]>;
  /** A query text to answer with a status of its own (500, say). */
  failing?: Record<string, number>;
}

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function record(input: string | URL | Request, init: RequestInit | undefined): RecordedRequest {
  const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
  const headers = new Headers(init?.headers);
  return {
    method: init?.method ?? 'GET',
    url: url.href,
    path: url.pathname,
    params: Object.fromEntries(url.searchParams),
    authorization: headers.get('authorization'),
  };
}

export function fakePrometheus(options: FakePrometheusOptions = {}): {
  fetch: typeof fetch;
  requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const handle = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = record(input, init);
    requests.push(request);
    if (options.token !== undefined && request.authorization !== `Bearer ${options.token}`) {
      return json({ status: 'error', errorType: 'unauthorized', error: 'who are you' }, 401);
    }
    if (request.path.endsWith('/api/v1/alerts')) {
      return json({
        status: 'success',
        data: { alerts: (options.alerts ?? []).map((one) => ({ annotations: {}, ...one })) },
      });
    }
    const query = request.params.query ?? '';
    const failing = options.failing?.[query];
    if (failing !== undefined) return json({ status: 'error', error: 'broken' }, failing);
    const series = options.results?.[query];
    if (series === undefined)
      return json({ status: 'error', errorType: 'bad_data', error: 'parse error' }, 400);
    if (request.path.endsWith('/api/v1/query_range')) {
      const start = Number(request.params.start);
      const end = Number(request.params.end);
      const step = Number.parseInt(request.params.step ?? '60', 10);
      return json({
        status: 'success',
        data: {
          resultType: 'matrix',
          result: series.map((one) => ({
            metric: one.metric,
            values: Array.from({ length: Math.floor((end - start) / step) + 1 }, (_, i) => [
              start + i * step,
              String(one.at(start + i * step)),
            ]),
          })),
        },
      });
    }
    if (request.path.endsWith('/api/v1/query')) {
      const time = Number(request.params.time);
      return json({
        status: 'success',
        data: {
          resultType: 'vector',
          result: series.map((one) => ({ metric: one.metric, value: [time, String(one.at(time))] })),
        },
      });
    }
    return json({ status: 'error', error: 'not found' }, 404);
  };
  return { fetch: handle as typeof fetch, requests };
}

export interface FakeGrafanaOptions {
  token: string;
  rules?: Array<{
    name: string;
    type?: string;
    annotations?: Record<string, string>;
    alerts?: Array<{
      labels: Record<string, string>;
      annotations?: Record<string, string>;
      state: string;
      activeAt?: string;
    }>;
  }>;
  dashboards?: Array<{ uid: string; title: string; tags?: string[] }>;
}

export function fakeGrafana(options: FakeGrafanaOptions): {
  fetch: typeof fetch;
  requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const handle = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = record(input, init);
    requests.push(request);
    if (request.authorization !== `Bearer ${options.token}`) return json({ message: 'Unauthorized' }, 401);
    if (request.path.endsWith('/api/prometheus/grafana/api/v1/rules')) {
      return json({
        status: 'success',
        data: {
          groups: [
            {
              name: 'group',
              file: 'folder',
              rules: (options.rules ?? []).map((one) => ({ type: 'alerting', ...one })),
            },
          ],
        },
      });
    }
    if (request.path.endsWith('/api/search')) {
      const tag = request.params.tag;
      const limit = Number(request.params.limit ?? '1000');
      return json(
        (options.dashboards ?? [])
          .filter((one) => tag === undefined || (one.tags ?? []).includes(tag))
          .slice(0, limit)
          .map((one) => ({ uid: one.uid, title: one.title, type: 'dash-db', url: `/d/${one.uid}/x` })),
      );
    }
    return json({ message: 'Not found' }, 404);
  };
  return { fetch: handle as typeof fetch, requests };
}
