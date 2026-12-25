import { test as base, expect, type Page } from '@playwright/test';
import { type Stack, type StackOptions, startStack } from './stack.ts';

/**
 * A tab that belongs to a test: a fresh server for each test (its own sample data, store and
 * fakes), so that a test that moves a card or saves a setting leaves nothing for the next.
 */
interface Fixtures {
  stackOptions: StackOptions;
  stack: Stack;
}

export const test = base.extend<Fixtures>({
  stackOptions: [{}, { option: true }],
  stack: async ({ stackOptions }, use) => {
    const stack = await startStack(stackOptions);
    try {
      await use(stack);
    } finally {
      await stack.close();
    }
  },
  baseURL: async ({ stack }, use) => {
    await use(stack.url);
  },
  context: async ({ context, stack }, use) => {
    await stack.idp?.attach(context);
    await use(context);
  },
});

export { expect, type Page };
