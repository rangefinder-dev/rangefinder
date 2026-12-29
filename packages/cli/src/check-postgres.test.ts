import { RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { newKey } from '@rangefinder-dev/store';
import { expect, test } from 'vitest';
import { describeSettings } from './check-settings.js';

/** "rangefinder check" for a store kept in Postgres. No server is reached: an address that nothing listens on. */

const config = () =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    identity: {
      kind: 'trusted-proxy',
      header: 'x-proxy-assertion',
      jwksUrl: 'https://proxy.example/keys',
      issuer: 'https://proxy.example',
      audience: 'rangefinder',
    },
    store: { kind: 'postgres', urlEnv: 'RF_DATABASE_URL', keyEnv: 'RF_STORE_KEY', schema: 'rf_check' },
  });

test('a connection string that is not set is a problem that names the variable', () => {
  const found = describeSettings(config(), { RF_STORE_KEY: newKey() });
  expect(found.lines.join('\n')).toMatch(/in Postgres, in the schema rf_check \(store\.schema\)/);
  expect(found.problems.map((one) => one.message).join('\n')).toMatch(
    /RF_DATABASE_URL \(store\.urlEnv\) is not set/,
  );
});

test('a server that cannot be reached is a problem in plain words with no part of the connection string', () => {
  const found = describeSettings(config(), {
    RF_STORE_KEY: newKey(),
    RF_DATABASE_URL: 'postgres://someone:MARKER-pw@127.0.0.1:1/secretdb',
  });
  const all = JSON.stringify(found);
  expect(all).toMatch(/could not be reached/);
  for (const leak of ['MARKER-pw', 'someone', '127.0.0.1', 'secretdb']) expect(all).not.toContain(leak);
});
