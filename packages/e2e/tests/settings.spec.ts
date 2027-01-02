import { expect, test } from '../support/fixtures.ts';
import { jiraWrites } from '../support/stack.ts';

// Settings and the Setup check, over a fake Jira and a fake GitHub: the sample data behind the
// adapters, with a store, and the one local person as the admin.
test.use({ stackOptions: { tracker: 'jira' } });

const section = (page: import('@playwright/test').Page, name: string) =>
  page.getByRole('region', { name, exact: true });

test.describe('Settings', () => {
  test('opens with links to each section and says where to go for the rest', async ({ page }) => {
    await page.goto('/settings/rules');
    await expect(page.getByRole('heading', { level: 1, name: 'Rules and limits' })).toBeVisible();
    const sections = page.getByRole('navigation', { name: 'Settings sections' });
    await expect(sections.getByRole('link', { name: 'The board and its limits' })).toHaveAttribute(
      'href',
      '#group-board',
    );
    await page.goto('/settings/people');
    await expect(
      page.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: 'Secrets' }),
    ).toHaveAttribute('href', '#section-secrets');
    await page.goto('/settings/rules');
    await expect(page.getByRole('link', { name: 'Setup check' }).first()).toHaveAttribute('href', '/check');
    await expect(page.getByRole('link', { name: 'Download the settings in use as YAML' })).toHaveAttribute(
      'href',
      '/api/settings/export',
    );
  });

  test('choosing a section from the links puts the keyboard on its heading', async ({ page }) => {
    await page.goto('/settings/people');
    await page
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('link', { name: 'Secrets' })
      .click();
    await expect(page.getByRole('heading', { level: 2, name: 'Secrets', exact: true })).toBeFocused();
  });

  test('says where each value comes from', async ({ page }) => {
    await page.goto('/settings/rules');
    await expect(
      section(page, 'Days a released slice stays listed').getByText('From the config file.'),
    ).toBeVisible();
    await expect(section(page, 'Work-in-progress limits')).toContainText(
      'Planning and In testing: suggested by the book, in use because no limit is set for them. The rest: from the config file.',
    );
    // Not every setting applies: one that does not says why and cannot be set.
    const defects = section(page, 'Priorities that make a defect urgent');
    await expect(defects).toContainText('Does not apply here.');
    await expect(defects.getByRole('button', { name: 'Save' })).toHaveCount(0);
  });

  test('a tier 2 setting is changed in the app, kept, shown in the history and put back', async ({
    page,
  }) => {
    await page.goto('/settings/rules');
    const days = section(page, 'Days a released slice stays listed');
    const box = days.getByRole('spinbutton', { name: 'Days a released slice stays listed' });
    await expect(box).toHaveValue('14');
    await box.fill('21');
    await days.getByRole('button', { name: 'Save' }).click();
    await expect(days.getByRole('status')).toHaveText('Saved.');
    await expect(days.getByText(/^Changed in the app by Ada Admin on \d{4}-\d{2}-\d{2}\.$/)).toBeVisible();

    // Kept: a new reading of the page has it.
    await page.reload();
    await expect(section(page, 'Days a released slice stays listed').getByRole('spinbutton')).toHaveValue(
      '21',
    );

    // The history says who changed what.
    await page.goto('/settings/checks');
    const changes = section(page, 'Changes');
    await expect(changes.getByText('Nothing has been changed in the app yet.')).toHaveCount(0);
    await expect(changes).toContainText('board.releasedWithinDays');
    await expect(changes).toContainText('Ada Admin');

    // Put back: the file's value is in use again.
    await page.goto('/settings/rules');
    await section(page, 'Days a released slice stays listed')
      .getByRole('button', { name: "Return to the config file's value" })
      .click();
    await expect(section(page, 'Days a released slice stays listed').getByRole('spinbutton')).toHaveValue(
      '14',
    );
    await expect(
      section(page, 'Days a released slice stays listed').getByText('From the config file.'),
    ).toBeVisible();
  });

  test('a value that does not fit is refused in words and nothing is saved', async ({ page }) => {
    await page.goto('/settings/rules');
    const days = section(page, 'Days a released slice stays listed');
    await days.getByRole('spinbutton').fill('-3');
    await days.getByRole('button', { name: 'Save' }).click();
    await expect(days.getByRole('alert').or(days.getByRole('status')).first()).not.toHaveText('Saved.');
    await expect(days.getByText(/Changed in the app by/)).toHaveCount(0);
    await page.reload();
    await expect(section(page, 'Days a released slice stays listed').getByRole('spinbutton')).toHaveValue(
      '14',
    );
  });

  test('work-in-progress limits are saved whole and change what the Team board says', async ({ page }) => {
    await page.goto('/board');
    await expect(page.getByText('In testing is over its suggested limit')).toBeVisible();
    await page.goto('/settings/rules');
    const limits = section(page, 'Work-in-progress limits');
    await limits.getByRole('spinbutton', { name: 'Planning' }).fill('5');
    await limits.getByRole('spinbutton', { name: 'In testing' }).fill('5');
    await limits.getByRole('button', { name: 'Save' }).click();
    await expect(limits.getByRole('status')).toHaveText('Saved.');
    await page.goto('/board');
    await expect(page.getByText('11 slices in flight.')).toBeVisible();
    await expect(page.getByText(/is over its (suggested )?limit/)).toHaveCount(0);
  });
});

test.describe('Settings: suggestions from Jira and GitHub', () => {
  test('"Suggest from Jira" for a field fills the box and saves nothing until the admin saves', async ({
    page,
  }) => {
    await page.goto('/settings/rules');
    const team = section(page, 'Field that holds the owning team');
    const box = team.getByRole('textbox', { name: 'Field that holds the owning team' });
    await expect(box).toHaveValue('customfield_10001');
    await box.fill('');
    await team.getByRole('button', { name: 'Suggest from Jira' }).click();
    await expect(box).toHaveValue('customfield_10001');
    // Nothing was saved by asking: a new reading still shows the file's value as the source.
    await page.reload();
    await expect(
      section(page, 'Field that holds the owning team').getByText('From the config file.'),
    ).toBeVisible();
  });

  test('"Suggest from Jira" for the flagged field says what it found', async ({ page }) => {
    await page.goto('/settings/rules');
    const flagged = section(page, 'Field that says a ticket is flagged');
    await flagged.getByRole('button', { name: 'Suggest from Jira' }).click();
    await expect(flagged.getByRole('textbox')).toHaveValue('customfield_10021');
  });

  test('"Suggest from Jira" for the statuses places the ones it knows and names the rest', async ({
    page,
  }) => {
    await page.goto('/settings/rules');
    const map = section(page, 'Jira statuses and their stages');
    await map.getByRole('button', { name: 'Suggest from Jira' }).click();
    await expect(map.getByRole('status')).not.toBeEmpty();
    // The rows are a draft: still one row for each status, each with a stage to choose.
    await expect(map.getByRole('group', { name: 'Status 1', exact: true })).toBeVisible();
  });

  test('"Suggest from GitHub" for the repos adds what the credential can see', async ({ page }) => {
    await page.goto('/settings/rules');
    const repos = section(page, 'GitHub repos');
    await repos.getByRole('textbox', { name: 'GitHub repos' }).fill('insurer/claims-service');
    await repos.getByRole('button', { name: 'Suggest from GitHub' }).click();
    await expect(repos.getByRole('textbox', { name: 'GitHub repos' })).toHaveValue(/insurer\/claims-service/);
    await expect(repos.getByRole('textbox', { name: 'GitHub repos' })).toHaveValue(/insurer\/ios-app/);
  });

  test('"Suggest from GitHub" for the main line gives each repo its default branch', async ({ page }) => {
    await page.goto('/settings/rules');
    const main = section(page, 'Main line branches');
    await main.getByRole('button', { name: 'Suggest from GitHub' }).click();
    await expect(main.getByRole('textbox', { name: 'Main line branches' })).not.toHaveValue('');
  });

  test('"Look up who runs Jira and GitHub" lists people and changes nothing', async ({ page }) => {
    await page.goto('/settings/people');
    const admins = section(page, 'Who could be an admin');
    await admins.getByRole('button', { name: 'Look up who runs Jira and GitHub' }).click();
    await expect(admins.getByText('site.admin@example.test')).toBeVisible();
    await expect(admins.getByText('GitHub owners of insurer: insurer-owner.')).toBeVisible();
  });
});

test.describe('Settings: the check against Jira and GitHub', () => {
  test('"Check now" sets the settings against what Jira and GitHub say and changes nothing', async ({
    page,
    stack,
  }) => {
    await page.goto('/settings/checks');
    const drift = section(page, 'Check against Jira and GitHub');
    await drift.getByRole('button', { name: 'Check now' }).click();
    await expect(drift.getByRole('status').or(drift.getByRole('list')).first()).toBeVisible();
    // It only reads.
    expect(stack.jira ? jiraWrites(stack.jira) : []).toEqual([]);
  });
});

test.describe('Settings: secrets', () => {
  test('a secret is saved by name and purpose and its value is never shown again', async ({ page }) => {
    await page.goto('/settings/people');
    const secrets = section(page, 'Secrets');
    await secrets.getByText('Show', { exact: true }).click();
    await secrets.getByRole('textbox', { name: 'Name' }).fill('MODEL_API_KEY');
    await secrets.getByRole('combobox', { name: 'What it is for' }).selectOption({ label: "A model's key" });
    await secrets.getByRole('textbox', { name: 'Value' }).fill('sk-this-is-not-a-real-key-0001');
    await secrets.getByRole('button', { name: 'Save the secret' }).click();
    await expect(secrets.getByText('Saved MODEL_API_KEY. Its value cannot be shown again.')).toBeVisible();
    await expect(secrets.getByRole('cell', { name: 'MODEL_API_KEY', exact: true })).toBeVisible();
    // The value is gone from the box and is nowhere on the page.
    await expect(secrets.getByRole('textbox', { name: 'Value' })).toHaveValue('');
    await expect(page.locator('body')).not.toContainText('sk-this-is-not-a-real-key-0001');
    await page.reload();
    await expect(page.locator('body')).not.toContainText('sk-this-is-not-a-real-key-0001');
    await section(page, 'Secrets').getByText('Show', { exact: true }).click();
    await expect(
      page
        .getByRole('region', { name: 'Secrets', exact: true })
        .getByRole('cell', { name: 'MODEL_API_KEY', exact: true }),
    ).toBeVisible();
  });
});

test.describe('the Setup check', () => {
  test('tries each integration and says what works', async ({ page }) => {
    await page.goto('/check');
    await expect(page.getByRole('heading', { level: 1, name: 'Setup check' })).toBeVisible();
    await expect(
      page.getByRole('status').filter({ hasText: 'Everything that is set up is working.' }),
    ).toBeVisible();
    for (const name of ['Config', 'Tracker', 'Source control', 'Identity', 'Settings and store']) {
      const part = section(page, name);
      await expect(part.getByText('Working', { exact: true })).toBeVisible();
    }
    await expect(section(page, 'Tracker')).toContainText('The tracker is Jira, project CLAIM.');
    await expect(section(page, 'Source control')).toContainText(
      'insurer/claims-service: readable, 2 open pull requests.',
    );
    // What is not set up is said so, not hidden.
    await expect(section(page, 'Agent').getByText('Not set up', { exact: true })).toBeVisible();
    await expect(section(page, 'Notifier').getByText('Not set up', { exact: true })).toBeVisible();
  });

  test('a part is checked again on its own, by Jira, reading only', async ({ page, stack }) => {
    await page.goto('/check');
    const tracker = section(page, 'Tracker');
    await expect(tracker.getByText('Working', { exact: true })).toBeVisible();
    const before = stack.jira?.calls.length ?? 0;
    await tracker.getByRole('button', { name: 'Check now: Tracker' }).click();
    await expect.poll(() => stack.jira?.calls.length ?? 0).toBeGreaterThan(before);
    expect(stack.jira ? jiraWrites(stack.jira) : []).toEqual([]);
    await expect(tracker.getByText('Working', { exact: true })).toBeVisible();
  });

  test('says why when Jira refuses a request it makes', async ({ page, stack }) => {
    await page.goto('/check');
    await expect(section(page, 'Tracker').getByText('Working', { exact: true })).toBeVisible();
    stack.jira?.failNext(401);
    await section(page, 'Tracker').getByRole('button', { name: 'Check now: Tracker' }).click();
    await expect(section(page, 'Tracker')).toContainText('Jira answered 401');
  });
});
