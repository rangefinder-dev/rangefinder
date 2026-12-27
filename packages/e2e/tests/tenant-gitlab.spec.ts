import { axeViolations, summarise } from '../support/axe.ts';
import { addSecret, openConnections, panel } from '../support/connections.ts';
import type { Page } from '../support/platform-fixtures.ts';
import { expect, test } from '../support/platform-fixtures.ts';
import { answerAt } from '../support/platform-pages.ts';

/**
 * Settings, Connections: a tenant's admin chooses GitLab for where the code is. The fake GitLab
 * answers at a made-up address; no real service is called. The API shapes it speaks were written
 * from memory and are not checked against a real GitLab (docs/gitlab.md).
 */

const ADA = 'ada@acme.example';
const HOST = 'acme.localhost';
const ADDRESS = 'https://gitlab.example/api/v4';

test.beforeEach(async ({ platform }) => {
  await platform.makeTenant({ id: 'acme', admins: [ADA] });
});

const checkAndSave = async (page: Page, saved: string) => {
  const part = panel(page, 'Source control');
  await part.getByRole('button', { name: 'Check these settings' }).click();
  await expect(part.getByRole('status').last()).toContainText('Checked. You can save.');
  await part.getByRole('button', { name: 'Save' }).click();
  await expect(part.getByRole('status').last()).toContainText(saved);
};

test('GitLab can be chosen: address, secret name and projects are saved, the token is not shown, and the Setup check reads the fake with it', async ({
  page,
  platform,
}) => {
  const { gitlab, token } = platform.fakeGitLabFor('acme');
  await openConnections(page, platform, HOST, ADA);
  await addSecret(page, 'ACME_GITLAB_TOKEN', token);
  const code = panel(page, 'Source control');
  await code.getByLabel('Backend').selectOption('gitlab');
  await code.getByLabel('GitLab API address').fill(ADDRESS);
  await code.getByLabel('Name of the secret that holds the GitLab token').fill('ACME_GITLAB_TOKEN');
  await code.getByLabel('Projects, one on each line').fill('insurer/claims-service\ninsurer/ios-app');
  await checkAndSave(page, 'Saved. Source control is now in use.');

  await page.goto(`${platform.origin(HOST)}/settings/connections`);
  const again = panel(page, 'Source control');
  await expect(again.getByLabel('Backend')).toHaveValue('gitlab');
  await expect(again.getByLabel('GitLab API address')).toHaveValue(ADDRESS);
  await expect(again.getByLabel('Projects, one on each line')).toHaveValue(
    'insurer/claims-service\ninsurer/ios-app',
  );
  await expect(page.locator('body')).not.toContainText(token);
  expect(summarise(await axeViolations(page, []))).toEqual([]);

  // The tenant now reads its code from the fake GitLab, with the token its own secret holds.
  const checked = await answerAt(page, platform, HOST, '/api/check/section/source-control');
  expect(checked.status, checked.text).toBe(200);
  expect(checked.text).toContain(`Source control is GitLab at ${ADDRESS}`);
  expect(checked.text).toContain('insurer/claims-service: readable');
  expect(checked.text).not.toContain(token);
  expect(gitlab.calls.length).toBeGreaterThan(0);
  expect(gitlab.calls.every((call) => call.headers['private-token'] === token)).toBe(true);
  // It only read: nothing was written, and nothing approved or merged.
  expect(gitlab.calls.every((call) => call.method === 'GET')).toBe(true);
  expect(gitlab.forbidden).toEqual([]);
});

test('switching GitHub to GitLab clears the old fields, says what is dropped, and saves only GitLab’s', async ({
  page,
  platform,
}) => {
  platform.fakeGitLabFor('acme');
  await openConnections(page, platform, HOST, ADA);
  await addSecret(page, 'ACME_GITHUB_TOKEN', 'ghp-token-of-acme');
  await addSecret(page, 'ACME_GITLAB_TOKEN', 'glpat-placeholder');
  const code = panel(page, 'Source control');
  await code.getByLabel('Backend').selectOption('github');
  await code.getByLabel('Name of the secret that holds the GitHub token').fill('ACME_GITHUB_TOKEN');
  await code.getByLabel('Repositories, one on each line').fill('acme-org/claims-service');
  await checkAndSave(page, 'Saved. Source control is now in use.');

  await code.getByLabel('Backend').selectOption('gitlab');
  // Nothing of GitHub is carried over: its boxes are gone and GitLab's start empty.
  await expect(code.getByLabel('GitHub API address')).toHaveCount(0);
  await expect(code.getByLabel('Name of the secret that holds the GitHub token')).toHaveCount(0);
  await expect(code.getByLabel('GitLab API address')).toHaveValue('');
  await expect(code.getByLabel('Projects, one on each line')).toHaveValue('');
  await code.getByLabel('GitLab API address').fill(ADDRESS);
  await code.getByLabel('Name of the secret that holds the GitLab token').fill('ACME_GITLAB_TOKEN');
  await code.getByLabel('Projects, one on each line').fill('acme-org/platform/claims-service');
  await code.getByRole('button', { name: 'Check these settings' }).click();
  await expect(code).toContainText('drops what was set for GitHub');
  await code.getByRole('button', { name: 'Save' }).click();
  await expect(code.getByRole('status').last()).toContainText('Saved. Source control is now in use.');

  const seen = await platform.rawCall(HOST, 'GET', '/api/tenant-settings', {
    as: { provider: 'acme', email: ADA },
  });
  const saved = (seen.json.sections as Record<string, unknown>).sourceControl;
  expect(saved).toMatchObject({
    kind: 'gitlab',
    baseUrl: ADDRESS,
    tokenEnv: 'ACME_GITLAB_TOKEN',
    repos: ['acme-org/platform/claims-service'],
  });
  expect(JSON.stringify(saved)).not.toContain('ACME_GITHUB_TOKEN');
  expect(JSON.stringify(saved)).not.toContain('apiUrl');
  expect(seen.text).not.toContain('glpat-placeholder');
});

test('a token name that is not set is refused beside its box, and so is a project path that could climb', async ({
  page,
  platform,
}) => {
  platform.fakeGitLabFor('acme');
  await openConnections(page, platform, HOST, ADA);
  const code = panel(page, 'Source control');
  await code.getByLabel('Backend').selectOption('gitlab');
  await code.getByLabel('GitLab API address').fill(ADDRESS);
  await code.getByLabel('Name of the secret that holds the GitLab token').fill('ACME_GITLAB_TOKEN');
  await code.getByLabel('Projects, one on each line').fill('acme-org/claims-service');
  await code.getByRole('button', { name: 'Check these settings' }).click();
  await expect(code.getByRole('alert')).toContainText('These settings cannot be saved yet.');
  await expect(code.getByLabel('Name of the secret that holds the GitLab token')).toHaveAccessibleDescription(
    /ACME_GITLAB_TOKEN, which is not set. Add it under Secrets first/,
  );
  await addSecret(page, 'ACME_GITLAB_TOKEN', 'glpat-placeholder');
  await code.getByLabel('Projects, one on each line').fill('acme-org/../claims-service');
  await code.getByRole('button', { name: 'Check these settings' }).click();
  await expect(code.getByRole('alert')).toContainText('These settings cannot be saved yet.');
  await expect(code.getByLabel('Projects, one on each line')).toHaveAttribute('aria-invalid', 'true');
});
