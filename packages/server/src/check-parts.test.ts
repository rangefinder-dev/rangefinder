import { fileURLToPath } from 'node:url';
import { loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { checkParts } from './check-parts.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

test("a tenant whose sign-in is the platform's is not refused by every part of the check", () => {
  const base = RangefinderConfigSchema.parse({ ...loadConfig(DEMO), demo: false });
  const config = RangefinderConfigSchema.parse({ ...base, identity: { kind: 'platform' } });
  const parts = checkParts(config, 'the settings', {});
  // Each part is built on its own: none of them stops at "a single config file cannot use it".
  expect(() => parts.tracker()).not.toThrow();
  expect(() => parts.sourceControl()).not.toThrow();
  expect(() => parts.notifier()).not.toThrow();
});
