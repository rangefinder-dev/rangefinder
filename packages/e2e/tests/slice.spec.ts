import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../support/fixtures.ts';

/** One of the stage groups of a slice's page ("Shaping", "Plan and tasks" ...): a details element named by its heading. */
function group(page: Page, title: string): Locator {
  return page
    .getByRole('group')
    .filter({ has: page.getByRole('heading', { level: 2, name: title, exact: true }) });
}

const open = async (box: Locator): Promise<boolean> => (await box.getAttribute('open')) !== null;

test.describe('a slice page', () => {
  test('names the slice and says where it stands', async ({ page }) => {
    await page.goto('/slices/CLAIM-1');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Claim for one item with a photo of the receipt CLAIM-1',
    );
    const article = page.getByRole('article');
    await expect(article.getByRole('term').filter({ hasText: /^Stage$/ })).toBeVisible();
    await expect(article.getByRole('definition').filter({ hasText: /^In build$/ })).toBeVisible();
    await expect(article.getByRole('definition').filter({ hasText: /^claims$/ })).toBeVisible();
    await expect(article.getByRole('link', { name: 'Its slices and notes' })).toHaveAttribute(
      'href',
      '/features/CLAIM',
    );
  });

  test('lays the work out in steps, and opens the one to do next', async ({ page }) => {
    await page.goto('/slices/CLAIM-1');
    const steps = [
      'Shaping',
      'Order and claim',
      'Specifying',
      'Plan and tasks',
      'Building',
      'Proof and learning',
      'History',
    ];
    for (const step of steps) await expect(group(page, step)).toBeVisible();
    // In build: the pull requests are what to look at, so that is the step that is open.
    const next = page.getByRole('complementary', { name: 'What to do next' });
    await expect(next).toContainText('4 of 4 tasks started: build them, and review the pull requests');
    await expect(group(page, 'Building')).toHaveAttribute('open', '');
    expect(await open(group(page, 'Shaping'))).toBe(false);
    await expect(group(page, 'Building').getByRole('region', { name: 'Pull requests' })).toBeVisible();
  });

  test('a step is opened and put away from its heading', async ({ page }) => {
    await page.goto('/slices/CLAIM-1');
    const specifying = group(page, 'Specifying');
    expect(await open(specifying)).toBe(false);
    await specifying.getByRole('heading', { name: 'Specifying' }).click();
    await expect(specifying).toHaveAttribute('open', '');
    await expect(specifying.getByRole('heading', { name: 'Examples' })).toBeVisible();
    await expect(
      specifying.getByText('they submit a claim for one item with a photo of the receipt'),
    ).toBeVisible();
    await specifying.getByRole('heading', { name: 'Specifying' }).click();
    await expect.poll(() => open(specifying)).toBe(false);
  });

  test('the next card has a link to the step it points at, and a blocked slice says so', async ({ page }) => {
    await page.goto('/slices/CLAIM-2');
    const next = page.getByRole('complementary', { name: 'What to do next' });
    await expect(next).toContainText(
      'Blocked: one thing is in the way. Agree how it will be built, and break it into tasks',
    );
    await expect(next.getByRole('link', { name: 'Go to it' })).toHaveAttribute('href', '#group-plan');
    await expect(group(page, 'Plan and tasks')).toHaveAttribute('open', '');
    await expect(
      page.getByRole('article').getByText('OPS-7 Look into the old claims system export'),
    ).toBeVisible();
  });

  test('lists the tasks of a slice with their stage, repo and risk when the plan is on', async ({ page }) => {
    await page.goto('/slices/CLAIM-1');
    await group(page, 'Plan and tasks').getByRole('heading', { name: 'Plan and tasks' }).click();
    const tasks = group(page, 'Plan and tasks').getByRole('region', { name: 'Tasks', exact: true });
    await expect(
      tasks.getByRole('row', { name: /CLAIM-11 Data change: claims table Proved insurer\/claims-service/ }),
    ).toBeVisible();
    await expect(tasks.getByRole('row', { name: /CLAIM-14 .* In build insurer\/android-app/ })).toContainText(
      'Blocked by PLAT-88',
    );
  });

  test('a slice that is not there says so and links back', async ({ page }) => {
    await page.goto('/slices/NOPE-1');
    await expect(page.getByText(/not found|could not be read|no slice/i).first()).toBeVisible();
    await expect(page.getByRole('link', { name: 'All slices' })).toBeVisible();
  });
});

test.describe('the plan of a slice', () => {
  test.use({ stackOptions: { modules: { plan: true } } });

  test('shows the plan kept on a slice, with the tier and reviewer of each task and the flag', async ({
    page,
  }) => {
    await page.goto('/slices/CLAIM-1');
    await group(page, 'Plan and tasks').getByRole('heading', { name: 'Plan and tasks' }).click();
    const plan = group(page, 'Plan and tasks');
    await expect(plan.getByRole('heading', { level: 2, name: 'Plan', exact: true })).toBeVisible();
    await expect(plan.getByText('Submitted by Ana Lima.')).toBeVisible();
    await expect(
      plan.getByText('The rules found nothing to challenge. That is not the same as a good plan.'),
    ).toBeVisible();
    await expect(
      plan.getByText('1 high-tier task. T1 has a named reviewer: Tom Okafor (tom-okafor).'),
    ).toBeVisible();
    const tasks = plan.getByRole('table', { name: 'Tasks in the plan' });
    await expect(tasks.getByRole('row', { name: /^T1 Data change: claims table/ })).toContainText(
      'High: a named person who knows that code reviews it',
    );
    await expect(tasks.getByRole('row', { name: /^T3 iOS change/ })).toContainText(
      'Low: the automated review checks it',
    );
    await expect(plan.getByText('claims.submit')).toBeVisible();
    await expect(plan.getByText('Approved by Ana Lima.')).toBeVisible();
  });

  test('offers the plan box to replace the plan, and refuses text that is no plan, naming what is wrong', async ({
    page,
  }) => {
    await page.goto('/slices/CLAIM-1');
    await group(page, 'Plan and tasks').getByRole('heading', { name: 'Plan and tasks' }).click();
    await page.getByRole('button', { name: 'Replace with a new plan' }).click();
    await page
      .getByRole('textbox', { name: "Your agent's reply, or the plan itself" })
      .fill('I would just start coding.');
    await page.getByRole('button', { name: 'Replace the plan on the slice' }).click();
    await expect(page.getByRole('alert').filter({ hasText: /plan/i })).toBeVisible();
    // Nothing was replaced: the plan kept on the slice is still the one that was there.
    await expect(page.getByText('Approved by Ana Lima.')).toBeVisible();
  });

  test('checks the context pack before it goes to an agent, with five lines each met or not', async ({
    page,
  }) => {
    await page.goto('/slices/CLAIM-2');
    await page.getByRole('button', { name: 'Check the context pack' }).click();
    const lines = page.getByRole('list', { name: 'The check of the context pack' }).getByRole('listitem');
    await expect(lines).toHaveCount(5);
    // Each line says its name and whether it is met, not met or not checked, then why.
    for (const label of ['Clear', 'Can act', 'True', 'Lean']) {
      await expect(
        lines.filter({ hasText: new RegExp(`^${label}, (met|not met|not checked):`) }),
      ).toHaveCount(1);
    }
    await expect(
      page.getByText('This check advises. Whether to give the pack to an agent is yours to decide.'),
    ).toBeVisible();
  });

  test('says how to draft a plan when drafting is not set up, and offers the pack to copy', async ({
    page,
  }) => {
    await page.goto('/slices/CLAIM-2');
    await expect(
      page.getByText(/Drafting a plan is not set up here: it needs plan.draft in the config/),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Copy the context pack' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Keep this plan on the slice' })).toBeVisible();
  });
});
