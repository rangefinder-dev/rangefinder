import { expect, test } from '../support/fixtures.ts';
import { boardCard, boardColumns, sliceCell } from '../support/pages.ts';

test.describe('the Team board', () => {
  test('shows the columns in order, with the slices of the sample in them', async ({ page }) => {
    await page.goto('/board');
    await expect(page.getByRole('heading', { level: 1, name: 'Team board' })).toBeVisible();
    expect(await boardColumns(page)).toEqual([
      'Committed',
      'Shaping',
      'Specifying',
      'Planning',
      'In build',
      'In testing',
      'Proved',
    ]);
    await expect(
      page.getByRole('list', { name: 'In build: slices' }).getByRole('link', { name: 'CLAIM-1' }),
    ).toBeVisible();
    await expect(
      page.getByRole('list', { name: 'Planning: slices' }).getByRole('link', { name: 'CLAIM-2' }),
    ).toBeVisible();
    // A column with no slice has an empty cell, which is where a card can be dropped.
    await expect(await sliceCell(page, 'Shaping')).toBeEmpty();
  });

  test('says where a column is over its limit, in words', async ({ page }) => {
    await page.goto('/board');
    await expect(
      page.getByText(/In testing is over its suggested limit: finish something before starting anything new/),
    ).toBeVisible();
  });

  test('the filter narrows the cards by key or title, and clearing it brings them back', async ({ page }) => {
    await page.goto('/board');
    const filter = page.getByRole('searchbox', { name: 'Filter' });
    await filter.fill('photo');
    await expect(boardCard(page, 'CLAIM-20')).toBeVisible();
    await expect(boardCard(page, 'RENEW-1')).toHaveCount(0);
    await filter.fill('');
    await expect(boardCard(page, 'RENEW-1')).toBeVisible();
  });

  test('a card opens its slice', async ({ page }) => {
    await page.goto('/board');
    await boardCard(page, 'CLAIM-1').getByRole('link', { name: 'CLAIM-1' }).click();
    await expect(page).toHaveURL(/\/slices\/CLAIM-1$/);
    await expect(page.getByRole('heading', { level: 1 })).toContainText('CLAIM-1');
  });

  test.describe('moving a card', () => {
    test('dragging a card to another column asks the one question first, then moves it', async ({ page }) => {
      await page.goto('/board');
      await boardCard(page, 'CLAIM-2').dragTo(await sliceCell(page, 'In build'));
      const ask = page.getByRole('group', { name: 'Moving CLAIM-2 to In build: one question first' });
      await expect(ask).toBeVisible();
      // The answer is needed before the move can be made.
      await expect(ask.getByRole('button', { name: 'Move' })).toBeDisabled();
      await ask.getByRole('radio', { name: 'Yes' }).check();
      await ask.getByRole('button', { name: 'Move' }).click();
      await expect(
        page.getByRole('list', { name: 'In build: slices' }).getByRole('link', { name: 'CLAIM-2' }),
      ).toBeVisible();
      await expect(
        page.getByRole('list', { name: 'Planning: slices' }).getByRole('link', { name: 'CLAIM-2' }),
      ).toHaveCount(0);
      // The move was made in the tracker, not only on this page: a new reading agrees.
      await page.reload();
      await expect(
        page.getByRole('list', { name: 'In build: slices' }).getByRole('link', { name: 'CLAIM-2' }),
      ).toBeVisible();
    });

    test('cancelling the question leaves the card where it was', async ({ page }) => {
      await page.goto('/board');
      await boardCard(page, 'CLAIM-2').dragTo(await sliceCell(page, 'In build'));
      const ask = page.getByRole('group', { name: 'Moving CLAIM-2 to In build: one question first' });
      await ask.getByRole('button', { name: 'Cancel' }).click();
      await expect(ask).toHaveCount(0);
      await expect(
        page.getByRole('list', { name: 'Planning: slices' }).getByRole('link', { name: 'CLAIM-2' }),
      ).toBeVisible();
    });

    test('dragging onto an empty column moves the card there', async ({ page }) => {
      await page.goto('/board');
      const specifying = await sliceCell(page, 'Specifying');
      await expect(specifying).toBeEmpty();
      await boardCard(page, 'RENEW-1').dragTo(specifying);
      await expect(
        specifying.getByRole('list', { name: 'Specifying: slices' }).getByRole('link', { name: 'RENEW-1' }),
      ).toBeVisible();
      await expect(
        page.getByRole('list', { name: 'Planning: slices' }).getByRole('link', { name: 'RENEW-1' }),
      ).toHaveCount(0);
    });

    test('a card is drawn in its new column at once, before the tracker has answered', async ({ page }) => {
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      let reached = false;
      await page.route('**/api/issues/RENEW-1/move', async (route) => {
        reached = true;
        await held;
        await route.continue();
      });
      await page.goto('/board');
      const specifying = await sliceCell(page, 'Specifying');
      await boardCard(page, 'RENEW-1').dragTo(specifying);
      // The request is on its way and has not been answered, and the card is already there.
      await expect(specifying.getByRole('link', { name: 'RENEW-1' })).toBeVisible();
      expect(reached).toBe(true);
      const answered = page.waitForResponse((response) =>
        response.url().endsWith('/api/issues/RENEW-1/move'),
      );
      release();
      expect((await answered).status()).toBe(200);
      // Answered, the board is read again and still has it there.
      await expect(specifying.getByRole('link', { name: 'RENEW-1' })).toBeVisible();
      await page.reload();
      await expect(
        (await sliceCell(page, 'Specifying')).getByRole('link', { name: 'RENEW-1' }),
      ).toBeVisible();
    });

    test('a refused move puts the card back and says why', async ({ page }) => {
      await page.route('**/api/issues/RENEW-1/move', (route) =>
        route.fulfill({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'not_allowed_by_jira', message: 'Jira would not move this ticket.' }),
        }),
      );
      await page.goto('/board');
      await boardCard(page, 'RENEW-1').dragTo(await sliceCell(page, 'Specifying'));
      await expect(page.getByText('Jira would not move this ticket.')).toBeVisible();
      await expect(
        page.getByRole('list', { name: 'Planning: slices' }).getByRole('link', { name: 'RENEW-1' }),
      ).toBeVisible();
      await expect(await sliceCell(page, 'Specifying')).toBeEmpty();
    });

    test('a move that breaks a gate is made when the person says why, and never prevented', async ({
      page,
    }) => {
      await page.goto('/board');
      await boardCard(page, 'CLAIM-20').dragTo(await sliceCell(page, 'Shaping'));
      const ask = page.getByRole('group', { name: 'Moving CLAIM-20 to Shaping breaks a gate' });
      await expect(ask).toBeVisible();
      await expect(ask).toContainText('More slices than the slice limit');
      await expect(ask).toContainText('This move breaks a gate. Say why, and the move goes ahead.');
      await ask.getByRole('radio', { name: 'Yes' }).check();
      await ask
        .getByRole('textbox', { name: /Why this move is made all the same/ })
        .fill('The claims lead asked for shaping first.');
      await ask.getByRole('button', { name: 'Move with this comment' }).click();
      await expect(
        (await sliceCell(page, 'Shaping'))
          .getByRole('list', { name: 'Shaping: slices' })
          .getByRole('link', { name: 'CLAIM-20' }),
      ).toBeVisible();
    });

    test('a card can be moved with the keyboard from its Move button', async ({ page }) => {
      await page.goto('/board');
      const move = page.getByRole('button', { name: 'Move RENEW-1', exact: true });
      await move.focus();
      await page.keyboard.press('Enter');
      await expect(move).toHaveAttribute('aria-expanded', 'true');
      const menu = page.getByRole('menu');
      await expect(menu.getByRole('menuitem', { name: 'Specifying' })).toBeVisible();
      // Escape puts the menu away and gives the keyboard back to the button.
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await expect(move).toBeFocused();
      await page.keyboard.press('Enter');
      await menu.getByRole('menuitem', { name: 'Specifying' }).focus();
      await page.keyboard.press('Enter');
      await expect(
        (await sliceCell(page, 'Specifying'))
          .getByRole('list', { name: 'Specifying: slices' })
          .getByRole('link', { name: 'RENEW-1' }),
      ).toBeVisible();
    });
  });
});

test.describe('the Upstream board', () => {
  test('shows features and slices as different cards', async ({ page }) => {
    await page.goto('/upstream');
    await expect(page.getByRole('heading', { level: 1, name: 'Upstream' })).toBeVisible();
    // A feature is a card of its own, named as one, and opens the feature.
    const feature = page.getByRole('listitem', { name: 'Feature: Cancel a policy' });
    await expect(feature).toBeVisible();
    await expect(feature.getByRole('link', { name: 'Cancel a policy' })).toHaveAttribute(
      'href',
      '/features/END',
    );
    // A slice is a chip that names its key, its title and the feature it belongs to.
    const slice = page.getByRole('link', { name: /^RENEW-2 Renew at the same price with one tap/ });
    await expect(slice).toBeVisible();
    await expect(slice).toHaveAttribute('href', '/slices/RENEW-2');
  });

  test('a feature in Proposed does not list slices, and one in Selected says it is not sliced yet', async ({
    page,
  }) => {
    await page.goto('/upstream');
    const proposed = page.getByRole('region', { name: 'Proposed', exact: true });
    const cancel = proposed.getByRole('listitem', { name: 'Feature: Cancel a policy' });
    await expect(cancel).toBeVisible();
    // Nothing has been sliced out of a proposed feature, so it is not asked to show any.
    await expect(cancel.getByRole('list')).toHaveCount(0);
    await expect(cancel).not.toContainText('Not sliced yet');
    const selected = page.getByRole('region', { name: 'Selected', exact: true });
    await expect(selected.getByRole('listitem', { name: 'Feature: Pay monthly' })).toContainText(
      'Not sliced yet.',
    );
  });

  test('says how many features and slices there are at each stage', async ({ page }) => {
    await page.goto('/upstream');
    await expect(
      page.getByText(/2 features in Discovery, 23 slices: 6 proposed, 1 selected, 2 sliced, 2 committed/),
    ).toBeVisible();
  });

  test('a slice is moved up and down in rank with its own buttons, and the order is kept', async ({
    page,
  }) => {
    await page.goto('/upstream');
    const sliced = page
      .getByRole('region', { name: 'Sliced', exact: true })
      .getByRole('list', { name: 'Sliced' });
    await expect(sliced.getByRole('listitem').first()).toContainText('ADDON-1');
    await sliced.getByRole('button', { name: 'Move up ADDON-2' }).click();
    await expect(sliced.getByRole('listitem').first()).toContainText('ADDON-2');
    await page.reload();
    await expect(
      page
        .getByRole('region', { name: 'Sliced', exact: true })
        .getByRole('list', { name: 'Sliced' })
        .getByRole('listitem')
        .first(),
    ).toContainText('ADDON-2');
  });

  test('switching the order to key lists slices by key', async ({ page }) => {
    await page.goto('/upstream');
    await page.getByRole('radio', { name: 'Key' }).check();
    await expect(page.getByRole('radio', { name: 'Key' })).toBeChecked();
    const proposed = page.getByRole('list', { name: 'Proposed: requests' }).getByRole('listitem');
    await expect(proposed.first()).toContainText('CLAIM-16');
  });
});
