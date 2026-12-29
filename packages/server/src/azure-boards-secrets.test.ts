import { RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { secretsOf } from './check-parts.js';

test('the Azure Boards token is among the secrets that are never printed, in the form it is sent in too', () => {
  const config = RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: false },
    tracker: {
      kind: 'azure-boards',
      baseUrl: 'https://dev.azure.com/example-org',
      project: 'Claims',
      tokenEnv: 'AZ_TOKEN',
    },
    identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
    defaultTeam: null,
  });
  const values = secretsOf(config, { AZ_TOKEN: 'azpat-123456' });
  expect(values).toContain('azpat-123456');
  expect(values).toContain(Buffer.from(':azpat-123456').toString('base64'));
});
