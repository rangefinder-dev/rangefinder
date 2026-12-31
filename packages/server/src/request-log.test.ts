import { Hono } from 'hono';
import { expect, test } from 'vitest';
import { requestLog } from './request-log.js';

function appWith(lines: string[]): Hono {
  const app = new Hono();
  app.use(
    '*',
    requestLog((line) => lines.push(line)),
  );
  app.get('/api/things/:key', (c) => c.json({ ok: c.req.param('key') }));
  app.put('/api/secrets/:name', (c) => c.json({ error: 'store_unavailable' }, 503));
  app.get('/api/plain', () => new Response('nope', { status: 500 }));
  app.get('/api/odd', (c) => c.json({ error: 'Has Words And A Secret-Looking-Value' }, 502));
  app.get('/api/boom', () => {
    throw new Error('words that may hold anything');
  });
  return app;
}

test('a request answered with a 5xx is one line with the method, the route template, the status and the code', async () => {
  const lines: string[] = [];
  const res = await appWith(lines).request('/api/secrets/JIRA_EMAIL?token=hunter2', { method: 'PUT' });
  expect(res.status).toBe(503);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(/^PUT \/api\/secrets\/:name answered 503 \(store_unavailable\) in \d+ ms\.$/);
  // Never the path asked for, the query or anything in them.
  expect(lines[0]).not.toContain('JIRA_EMAIL');
  expect(lines[0]).not.toContain('hunter2');
});

test('what is not 5xx is not logged, and a body that is not a code of ours is left out', async () => {
  const lines: string[] = [];
  const app = appWith(lines);
  await app.request('/api/things/SECRET-123');
  expect(lines).toEqual([]);
  await app.request('/api/plain');
  await app.request('/api/odd');
  expect(lines[0]).toMatch(/^GET \/api\/plain answered 500 in \d+ ms\.$/);
  expect(lines[1]).toMatch(/^GET \/api\/odd answered 502 in \d+ ms\.$/);
});

test('a handler that throws is still one line, without what the error said', async () => {
  const lines: string[] = [];
  const res = await appWith(lines).request('/api/boom');
  expect(res.status).toBe(500);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatch(/^GET \/api\/boom answered 500 in \d+ ms\.$/);
});
