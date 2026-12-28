import { type Page, test } from '@playwright/test';
import { boardCard, sliceCell } from '../../packages/e2e/support/pages.ts';
import { type Stack, startStack } from '../../packages/e2e/support/stack.ts';
import { shoot } from './shoot.ts';

/**
 * The app as one person sees it, with the sample data in memory (the memory tracker and source
 * control the demo uses): no Jira, no GitHub, no outside connection. Every name in a shot is the
 * sample's own: a made-up insurer's claims team.
 */
test.describe.configure({ mode: 'serial' });
test.setTimeout(90_000);

let stack: Stack;

test.beforeAll(async () => {
  stack = await startStack({
    tracker: 'memory',
    modules: {
      plan: true,
      review: true,
      boardSummary: true,
      release: true,
      specify: true,
      reporting: true,
      operate: true,
    },
    config: {
      release: {
        flagLevel: 'gradual',
        environments: ['test', 'pre-production', 'production'],
        darkLabel: 'dark',
        owners: [],
      },
      reporting: { weeks: 12 },
      operate: { mainLine: ['main'] },
    },
  });
});

test.afterAll(async () => {
  await stack.close();
});

async function open(page: Page, path: string): Promise<void> {
  await page.goto(stack.url + path);
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(600);
}

const PAGES: Array<[name: string, path: string]> = [
  ['slices', '/'],
  ['board', '/board'],
  ['upstream', '/upstream'],
  ['walk', '/walk'],
  ['roadmap', '/roadmap'],
  ['review', '/reviews/insurer/ios-app/17'],
  ['release', '/release'],
  ['deployment', '/deployment'],
  ['setup-check', '/check'],
  ['first-run', '/first-run'],
  ['settings', '/settings'],
  ['reporting', '/reporting'],
  ['changes', '/changes'],
];

for (const [name, path] of PAGES) {
  test(`the ${name} page`, async ({ page }) => {
    await open(page, path);
    await shoot(page, name);
  });
}

test('the audit, run', async ({ page }) => {
  await open(page, '/audit');
  await page.getByRole('button', { name: 'Run the audit' }).click();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(1500);
  await shoot(page, 'audit');
});

test('a release', async ({ page }) => {
  await open(page, '/releases');
  await page.getByRole('link', { name: '2026.11', exact: true }).click();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(800);
  await shoot(page, 'releases');
});

test('a slice, with its plan and tasks', async ({ page }) => {
  await open(page, '/slices/CLAIM-1');
  await page.getByText('Plan and tasks', { exact: true }).click();
  await page.getByRole('heading', { name: 'Tasks', exact: true }).first().scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, -80));
  await shoot(page, 'plan');
});

test('a slice that is merged and dark', async ({ page }) => {
  await open(page, '/slices/CLAIM-1');
  await page.getByText('Proof and learning', { exact: true }).evaluate((el) => {
    const details = el.closest('details');
    if (details) details.open = true;
  });
  await page.getByRole('heading', { name: 'Proof', exact: true }).first().scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, -80));
  await shoot(page, 'proof-dark-flag');
});

// A move that breaks a gate: it asks why, and goes ahead when answered. It is never prevented.
test('a gate that asks for a comment', async ({ page }) => {
  await page.setViewportSize({ width: 1700, height: 2400 });
  await open(page, '/board');
  await boardCard(page, 'CLAIM-20').dragTo(await sliceCell(page, 'Shaping'));
  const ask = page.getByRole('group', { name: 'Moving CLAIM-20 to Shaping breaks a gate' });
  await ask.waitFor();
  await ask.getByRole('radio', { name: 'Yes' }).check();
  await ask
    .getByRole('textbox', { name: /Why this move is made all the same/ })
    .fill('The claims lead asked for shaping first.');
  await shoot(page, 'gate-comment', async () => {
    await ask.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.evaluate(() => window.scrollBy(0, -140));
  });
});
