import { defineConfig, devices } from '@playwright/test';

const executablePath = process.env.E2E_BROWSER_PATH;

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  globalSetup: './global-setup.ts',
  fullyParallel: true,
  reporter: [['list']],
  outputDir: '../.cache/a11y-results',
  use: {
    ...devices['Desktop Chrome'],
    serviceWorkers: 'block',
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
  },
});
