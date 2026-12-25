import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { type NotifierMessage, PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { BOARD_SEND_PAUSE_MS } from './board-send.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_HEADERS = { 'content-type': 'application/json' };

function setup(options: { fail?: boolean; notifier?: boolean } = {}) {
  const sent: NotifierMessage[] = [];
  const base = compose(loadConfig(DEMO));
  const deps: Deps = {
    ...base,
    ...(options.notifier === false
      ? {}
      : {
          notifier: {
            send: async (message) => {
              if (options.fail) throw new PortUnavailableError('notifier', 'refused for a secret reason');
              sent.push(message);
            },
          },
        }),
  };
  let now = 1_000_000;
  const app = createApp(deps, { logError: () => {}, boardSend: { now: () => now } });
  const post = (digest: unknown, headers: Record<string, string> = JSON_HEADERS) =>
    app.request('/api/board/send', { method: 'POST', headers, body: JSON.stringify({ digest }) });
  return { app, sent, post, tick: (ms: number) => (now += ms) };
}

const previewOf = async (app: ReturnType<typeof setup>['app']) =>
  (await (await app.request('/api/board/send')).json()) as {
    available: boolean;
    via: string | null;
    text: string | null;
    digest: string | null;
  };

test('with no notifier, the preview offers nothing and a post is not found', async () => {
  const t = setup({ notifier: false });
  expect(await previewOf(t.app)).toEqual({ available: false, via: null, text: null, digest: null });
  expect((await t.post('a'.repeat(64))).status).toBe(404);
});

test('the preview is the exact text that is posted, with who sent it, and nothing is posted by looking', async () => {
  const t = setup();
  const preview = await previewOf(t.app);
  expect(preview.available).toBe(true);
  expect(preview.text).toMatch(/^Walk the board/);
  expect(preview.text).toMatch(/Sent from Rangefinder by Demo User$/);
  expect(t.sent).toEqual([]);
  const res = await t.post(preview.digest);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ sent: true });
  expect(t.sent).toHaveLength(1);
  expect(t.sent[0]?.text).toBe(preview.text);
  expect(t.sent[0]?.card?.title).toMatch(/\(sent by Demo User\)$/);
});

test('words that are not the ones shown are not posted', async () => {
  const t = setup();
  const res = await t.post('0'.repeat(64));
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ error: 'board_changed' });
  expect(t.sent).toEqual([]);
});

test('a body that is not a digest, or not JSON, is refused', async () => {
  const t = setup();
  expect((await t.post('short')).status).toBe(400);
  expect((await t.post('a'.repeat(64), { 'content-type': 'text/plain' })).status).toBe(415);
  expect(t.sent).toEqual([]);
});

test('a second post at once is refused, and one is allowed after the pause', async () => {
  const t = setup();
  const { digest } = await previewOf(t.app);
  expect((await t.post(digest)).status).toBe(200);
  const again = await t.post(digest);
  expect(again.status).toBe(429);
  expect(await again.json()).toEqual({ error: 'sent_just_now' });
  t.tick(BOARD_SEND_PAUSE_MS);
  expect((await t.post(digest)).status).toBe(200);
  expect(t.sent).toHaveLength(2);
});

test('a chat that cannot be reached says so, without saying why', async () => {
  const t = setup({ fail: true });
  const { digest } = await previewOf(t.app);
  const res = await t.post(digest);
  expect(res.status).toBe(502);
  const text = await res.text();
  expect(text).toBe('{"error":"notifier_unavailable"}');
  expect(text).not.toContain('secret');
});

test('a page of another site cannot post', async () => {
  const t = setup();
  const { digest } = await previewOf(t.app);
  const res = await t.post(digest, { ...JSON_HEADERS, 'sec-fetch-site': 'cross-site' });
  expect(res.status).toBe(403);
  expect(t.sent).toEqual([]);
});
