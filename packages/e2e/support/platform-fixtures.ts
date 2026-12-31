import { test as base, expect, type Page } from '@playwright/test';
import {
  browserArgs,
  type PlatformStack,
  type PlatformStackOptions,
  startPlatformStack,
} from './platform.ts';
import { freePort } from './stack.ts';

/**
 * A multi-tenant deployment for each test (its own platform store, tenants, fake provider and
 * port), and a browser context that reaches its `*.localhost` names. Tests import `test` and
 * `expect` from here, not from `@playwright/test`.
 */
interface Fixtures {
  platformOptions: PlatformStackOptions;
  platform: PlatformStack;
  /** Auto: the page's context sends the addresses the server makes without a port on to the server. */
  reachable: undefined;
}

interface WorkerFixtures {
  /** The port every test of this worker serves on: its browser is told once that `*.localhost` is this port. */
  workerPort: number;
}

export const test = base.extend<Fixtures, WorkerFixtures>({
  workerPort: [
    async ({ playwright: _unused }, use) => {
      await use(await freePort());
    },
    { scope: 'worker' },
  ],
  launchOptions: [
    async ({ launchOptions, workerPort }, use) => {
      await use({ ...launchOptions, args: [...(launchOptions.args ?? []), ...browserArgs(workerPort)] });
    },
    { scope: 'worker' },
  ],
  platformOptions: [{}, { option: true }],
  platform: async ({ platformOptions, workerPort }, use) => {
    const stack = await startPlatformStack(platformOptions, workerPort);
    try {
      await use(stack);
    } finally {
      await stack.close();
    }
  },
  reachable: [
    async ({ context, platform }, use) => {
      await platform.prepare(context);
      // A section that is set up starts folded on Connections; these tests work in every section, so every
      // page opens them all (the fold itself is covered by the page's own tests).
      await context.addInitScript(() => {
        const open = () => {
          const style = document.createElement('style');
          style.textContent = '.setting-folded { display: block !important; }';
          document.head.append(style);
        };
        if (document.head) open();
        else document.addEventListener('DOMContentLoaded', open);
      });
      await use(undefined);
    },
    { auto: true },
  ],
});

export { expect, type Page };
