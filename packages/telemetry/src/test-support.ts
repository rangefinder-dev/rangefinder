/** A collector that answers from memory: the fake `fetch` the exporter is given in tests. Never opens a socket. */
export interface Received {
  url: string;
  signal: 'metrics' | 'traces' | 'logs';
  headers: Record<string, string>;
  body: unknown;
  text: string;
  redirect: string | undefined;
}

export type Answer =
  | { status: number; body?: string; headers?: Record<string, string> }
  | 'throw'
  | 'timeout'
  | 'refuse';

export function fakeCollector(answers: Answer[] = []) {
  const received: Received[] = [];
  const queue = [...answers];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const text = String(init?.body ?? '');
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, name) => {
      headers[name] = value;
    });
    received.push({
      url,
      signal: url.split('/').pop() as Received['signal'],
      headers,
      body: JSON.parse(text),
      text,
      redirect: init?.redirect,
    });
    const answer = queue.shift() ?? { status: 200, body: '{}' };
    if (answer === 'throw') throw new TypeError('fetch failed');
    if (answer === 'timeout') throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
    if (answer === 'refuse') throw Object.assign(new Error('refused'), { name: 'OutboundRefused' });
    return new Response(answer.body ?? '{}', { status: answer.status, headers: answer.headers ?? {} });
  };
  return { fetch: fakeFetch, received };
}
