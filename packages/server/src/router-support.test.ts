import { fileURLToPath } from 'node:url';
import { compose, loadConfig } from '@rangefinder-dev/compose';
import { Hono } from 'hono';
import { RegExpRouter } from 'hono/router/reg-exp-router';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

// A route the fast router cannot hold makes the whole app fall back to a router that does not
// understand "owner/name/number" addresses (the review pages), so every route is tried in it.
test('every route of the app can be held by the fast router', () => {
  const base = loadConfig(fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url)));
  const app = createApp(compose(base), () => undefined);
  const fast = new Hono({ router: new RegExpRouter() });
  const refused: string[] = [];
  for (const route of app.routes) {
    try {
      fast.on(route.method, route.path, () => new Response('x'));
    } catch {
      refused.push(`${route.method} ${route.path}`);
    }
  }
  expect(refused).toEqual([]);
});
