import { defineConfig, devices } from '@playwright/test';

// Where a browser is installed by hand (no download): E2E_BROWSER_PATH=/usr/bin/google-chrome.
const executablePath = process.env.E2E_BROWSER_PATH;

export default defineConfig({
  testDir: '.',
  testMatch: '*.shots.ts',
  globalSetup: './global-setup.ts',
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  outputDir: '../.cache/test-results',
  timeout: 90_000,
  use: {
    serviceWorkers: 'block',
    // One size for every shot, so the pages that show them can rely on it.
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    ...devices['Desktop Chrome'],
    ...(executablePath ? { launchOptions: { executablePath } } : {}),
  },
});
