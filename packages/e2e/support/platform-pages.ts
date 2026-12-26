import type { Page } from '@playwright/test';
import type { PlatformStack } from './platform.ts';

/**
 * What the server answers a browser at `path` on `host`, asked as the app's own scripts ask
 * (accepting JSON): status and, where it is JSON, the body. It goes through the page itself, so it
 * uses the browser's cookies, its names for hosts and the sign-in the context carries (`page.request`
 * does none of that), and it leaves the page on `host`.
 */
export async function answerAt(
  page: Page,
  platform: PlatformStack,
  host: string,
  path: string,
): Promise<{ status: number; json: Record<string, unknown> & { error?: string }; text: string }> {
  const origin = platform.origin(host);
  // /healthz answers on any host that is served, so the page is on the host (and may then ask it).
  if (new URL(page.url(), 'http://none').origin !== origin) await page.goto(`${origin}/healthz`);
  const got = await page.evaluate(async (target) => {
    const response = await fetch(target, { headers: { accept: 'application/json' } });
    return { status: response.status, text: await response.text() };
  }, path);
  let json: Record<string, unknown> = {};
  try {
    json = JSON.parse(got.text);
  } catch {
    // Not JSON: the text is there to look at.
  }
  return { status: got.status, json, text: got.text };
}
