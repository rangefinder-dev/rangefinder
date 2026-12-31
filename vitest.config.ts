import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const pkg = (name: string) => fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url));

const webConfig = fileURLToPath(new URL('./packages/web/vitest.config.ts', import.meta.url));

// More specific entries first: '@rangefinder-dev/core/model' must not fall through to the plain core alias.
export const alias = {
  '@rangefinder-dev/core/model': fileURLToPath(new URL('./packages/core/src/model.ts', import.meta.url)),
  '@rangefinder-dev/core': pkg('core'),
  '@rangefinder-dev/ports': pkg('ports'),
  '@rangefinder-dev/testing': pkg('testing'),
  '@rangefinder-dev/adapter-memory': pkg('adapter-memory'),
  '@rangefinder-dev/adapter-jira': pkg('adapter-jira'),
  '@rangefinder-dev/adapter-github': pkg('adapter-github'),
  '@rangefinder-dev/adapter-gitlab': pkg('adapter-gitlab'),
  '@rangefinder-dev/adapter-azure-boards': pkg('adapter-azure-boards'),
  '@rangefinder-dev/adapter-bitbucket': pkg('adapter-bitbucket'),
  '@rangefinder-dev/adapter-jira-server': pkg('adapter-jira-server'),
  '@rangefinder-dev/adapter-azure-repos': pkg('adapter-azure-repos'),
  '@rangefinder-dev/adapter-observability': pkg('adapter-observability'),
  '@rangefinder-dev/adapter-flags-launchdarkly': pkg('adapter-flags-launchdarkly'),
  '@rangefinder-dev/adapter-deployments': pkg('adapter-deployments'),
  '@rangefinder-dev/adapter-agent-command': pkg('adapter-agent-command'),
  '@rangefinder-dev/adapter-agent-api': pkg('adapter-agent-api'),
  '@rangefinder-dev/adapter-dispatch-cloud-agents': pkg('adapter-dispatch-cloud-agents'),
  '@rangefinder-dev/adapter-identity-proxy': pkg('adapter-identity-proxy'),
  '@rangefinder-dev/adapter-confluence': pkg('adapter-confluence'),
  '@rangefinder-dev/plan': pkg('plan'),
  '@rangefinder-dev/release': pkg('release'),
  '@rangefinder-dev/adapter-flags-recorded': pkg('adapter-flags-recorded'),
  '@rangefinder-dev/specify': pkg('specify'),
  '@rangefinder-dev/board-summary': pkg('board-summary'),
  '@rangefinder-dev/reporting': pkg('reporting'),
  '@rangefinder-dev/adapter-mailer-resend': pkg('adapter-mailer-resend'),
  '@rangefinder-dev/adapter-notifier-webhook': pkg('adapter-notifier-webhook'),
  '@rangefinder-dev/adapter-notifier-teams': pkg('adapter-notifier-teams'),
  '@rangefinder-dev/telemetry': pkg('telemetry'),
  '@rangefinder-dev/review': pkg('review'),
  '@rangefinder-dev/store': pkg('store'),
  '@rangefinder-dev/checkouts': pkg('checkouts'),
  '@rangefinder-dev/compose': pkg('compose'),
  '@rangefinder-dev/server': pkg('server'),
  '@rangefinder-dev/cli': pkg('cli'),
  '@rangefinder-dev/jira-bootstrap': pkg('jira-bootstrap'),
};

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.{ts,tsx}'],
      exclude: ['**/*.test.{ts,tsx}', '**/test-support/**', '**/*.d.ts', 'packages/web/src/main.tsx'],
      reporter: ['text-summary', 'json-summary'],
      reportsDirectory: 'coverage',
    },
    globalSetup: [fileURLToPath(new URL('./vitest.global-setup.ts', import.meta.url))],
    projects: [
      {
        resolve: { alias },
        test: {
          name: 'node',
          environment: 'node',
          setupFiles: [fileURLToPath(new URL('./vitest.no-network.ts', import.meta.url))],
          include: ['packages/*/src/**/*.test.ts', 'site/tests/**/*.test.ts'],
          exclude: ['packages/web/**'],
        },
      },
      ...(existsSync(webConfig) ? ['packages/web/vitest.config.ts'] : []),
    ],
  },
});
