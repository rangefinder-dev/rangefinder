import type { MiddlewareHandler } from 'hono';
import { matchedRoutes } from 'hono/route';
import { routeTemplate } from './request-telemetry.js';

const CODE = /^[a-z][a-z0-9_]{0,59}$/;

/**
 * One line for each request the server could not answer (a 5xx): the method, the route template (what was
 * registered, never the path that was asked for), the status, the code the answer carried, and how long it took.
 * No query, no body, no header and no person: the same words that make up the telemetry's attributes.
 * Nothing here can fail the request.
 */
export function requestLog(write: (line: string) => void): MiddlewareHandler {
  return async (c, next) => {
    const started = performance.now();
    await next();
    try {
      const status = c.res.status;
      if (status < 500) return;
      const matched = matchedRoutes(c);
      const handler = matched.findLast((one) => one.method !== 'ALL') ?? matched.at(-1);
      let code = '';
      if (c.res.headers.get('content-type')?.includes('json')) {
        const body = (await c.res.clone().text()).slice(0, 400);
        try {
          const said = (JSON.parse(body) as { error?: unknown }).error;
          if (typeof said === 'string' && CODE.test(said)) code = ` (${said})`;
        } catch {
          // Not a code of ours: left out.
        }
      }
      const took = Math.round(performance.now() - started);
      write(
        `${c.req.method.slice(0, 7)} ${routeTemplate(handler?.path)} answered ${status}${code} in ${took} ms.`,
      );
    } catch {
      // A line that cannot be written never fails a request.
    }
  };
}
