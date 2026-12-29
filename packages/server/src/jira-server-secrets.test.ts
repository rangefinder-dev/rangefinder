import { RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { secretsOf } from './check-parts.js';

test('the Jira Server token is among the secrets that are never printed, in the form it is sent in too', () => {
  const config = RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: false },
    tracker: {
      kind: 'jira-server',
      baseUrl: 'https://jira.example.com',
      projectKey: 'CLAIM',
      tokenEnv: 'JS_TOKEN',
    },
    identity: { kind: 'local', user: { id: 'u', name: 'U', email: 'u@example.com' } },
    defaultTeam: null,
  });
  const values = secretsOf(config, { JS_TOKEN: 'jspat-123456' });
  expect(values).toContain('jspat-123456');
  expect(values).toContain('Bearer jspat-123456');
});
