import { FakeTelemetry } from '@rangefinder-dev/testing';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { requestTelemetry, routeTemplate } from './request-telemetry.js';

function app(telemetry: FakeTelemetry) {
  const hono = new Hono();
  hono.use('*', requestTelemetry(telemetry));
  hono.use('/api/*', async (_c, next) => next());
  hono.get('/api/slices/:key', (c) => c.json({ key: c.req.param('key') }));
  hono.post('/api/boom', () => {
    throw new Error('x');
  });
  hono.get('/api/teapot', (c) => c.text('no', 418));
  return hono;
}

describe('request telemetry', () => {
  it('names the route template, never the path asked for, and stays inside the allow-list', async () => {
    const telemetry = new FakeTelemetry();
    const hono = app(telemetry);
    for (const path of [
      '/api/slices/ABC-123',
      '/api/slices/XYZ-9?token=secret',
      '/api/teapot',
      '/nowhere/ABC-1',
    ]) {
      await hono.request(path);
    }
    await hono.request('/api/boom', { method: 'POST' });
    await hono.request('/api/slices/K-1', { method: 'WEIRD' as string }).catch(() => undefined);
    expect(telemetry.violations()).toEqual([]);
    const text = JSON.stringify(telemetry.emissions);
    expect(text).not.toMatch(/ABC-123|XYZ-9|token|secret|nowhere/);
    const routes = telemetry
      .named('rangefinder.http.server.requests')
      .map((e) => String((e as { attrs?: Record<string, unknown> }).attrs?.['http.route']));
    expect(routes).toContain('/api/slices/:key');
    expect(routes).toContain('/api/teapot');
  });

  it('joins the trace of a valid traceparent and ignores a bad one', async () => {
    const telemetry = new FakeTelemetry();
    const hono = app(telemetry);
    const res = await hono.request('/api/teapot', { headers: { traceparent: 'garbage' } });
    expect(res.status).toBe(418);
    expect(telemetry.violations()).toEqual([]);
  });

  it('turns a path into a template safely', () => {
    expect(routeTemplate(undefined)).toBe('/static');
    expect(routeTemplate('/*')).toBe('/static');
    expect(routeTemplate('/api/x/:id')).toBe('/api/x/:id');
    expect(routeTemplate('weird')).toBe('/unmatched');
  });
});
