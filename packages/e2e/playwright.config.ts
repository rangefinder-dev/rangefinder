import { defineConfig, devices } from '@playwright/test';

const inCi = process.env.CI !== undefined && process.env.CI !== '';
// Where a browser is installed by hand (no download): E2E_BROWSER_PATH=/usr/bin/google-chrome.
const executablePath = process.env.E2E_BROWSER_PATH;

export default defineConfig({
  testDir: './tests',
  globalSetup: './global-setup.ts',
  // Each test starts its own server on its own port, so tests never share state.
  fullyParallel: true,
  workers: inCi ? 2 : undefined,
  forbidOnly: inCi,
  // A retry hides a flaky test: only in CI, where a red run costs the most, and a retried pass is shown in the report.
  retries: inCi ? 1 : 0,
  reporter: inCi ? [['list'], ['html', { open: 'never' }]] : [['list']],
  outputDir: 'test-results',
  use: {
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
    // The page's own scripts and styles only: nothing is fetched from outside.
    serviceWorkers: 'block',
  },
  expect: { timeout: 10_000 },
  timeout: 45_000,
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // Tall and wide enough that the whole of the Team board is on screen: a drag that makes the
        // page scroll part way picks up whatever card has come under the pointer.
        viewport: { width: 1700, height: 2400 },
        ...(executablePath ? { launchOptions: { executablePath } } : {}),
      },
    },
  ],
});
