import { parseTraceparent, type Telemetry } from '@rangefinder-dev/ports';
import type { MiddlewareHandler } from 'hono';
import { matchedRoutes } from 'hono/route';

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

/**
 * The template of the route that answered, such as "/api/slices/:key": what was registered, never
 * the path that was asked for, so no ticket key or other id can be in it. A request that matched
 * only the catch-all (the web app's files) is "/static".
 */
export function routeTemplate(path: string | undefined): string {
  if (path === undefined || path === '*' || path === '/*') return '/static';
  return path.startsWith('/') ? path : '/unmatched';
}

/**
 * One server span and two measures for each request: count and duration, by method, route template
 * and status class. A `traceparent` the caller sent is continued; nothing else of the request is read.
 * Nothing here can fail the request: a request is answered as it would be without it.
 */
export function requestTelemetry(telemetry: Telemetry): MiddlewareHandler {
  return async (c, next) => {
    if (!telemetry.enabled) return next();
    const parent = parseTraceparent(c.req.header('traceparent')) ?? undefined;
    const span = telemetry.startSpan('rangefinder.server.request', undefined, parent);
    const started = performance.now();
    try {
      await telemetry.within(span, () => next());
    } finally {
      try {
        const method = METHODS.has(c.req.method) ? c.req.method : 'OTHER';
        // The handler that answered: the last route registered for this very method, else the last of any
        // (middleware is registered for every method, and would name "/api/*" for every request).
        const matched = matchedRoutes(c);
        const handler = matched.findLast((one) => one.method !== 'ALL') ?? matched.at(-1);
        const route = routeTemplate(handler?.path);
        const status = c.res.status;
        const attrs = {
          'http.request.method': method,
          'http.route': route,
          'http.response.status_class': `${Math.floor(status / 100)}xx`,
        };
        for (const [key, value] of Object.entries(attrs)) span.setAttribute(key, value);
        span.setStatus(status >= 500 ? 'error' : 'ok');
        span.end();
        telemetry.count('rangefinder.http.server.requests', 1, attrs);
        telemetry.record('rangefinder.http.server.duration', (performance.now() - started) / 1000, attrs);
      } catch {
        // Telemetry never fails a request.
      }
    }
  };
}
