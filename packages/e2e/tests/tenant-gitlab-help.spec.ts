import { axeViolations, summarise } from '../support/axe.ts';
import { addSecret, openConnections, panel } from '../support/connections.ts';
import { expect, test } from '../support/platform-fixtures.ts';

/**
 * Settings on a tenant that chose GitLab: "Suggest from GitLab" for the projects, and the check
 * against what GitLab shows. The fake GitLab answers at a made-up address; no real service is
 * called. The API shapes it speaks were written from memory and are not checked against a real
 * GitLab (docs/gitlab.md).
 */

const ADA = 'ada@acme.example';
const HOST = 'acme.localhost';
const ADDRESS = 'https://gitlab.example/api/v4';

test('a GitLab tenant gets "Suggest from GitLab" for its projects, and a drift check that names what moved, was archived or is gone', async ({
  page,
  platform,
}) => {
  await platform.makeTenant({ id: 'acme', admins: [ADA] });
  const { gitlab, token } = platform.fakeGitLabFor('acme', {
    more: ['insurer/mobile/ios-app', 'other-group/secret'],
    fake: {
      archived: ['insurer/android-app'],
      renamed: { 'insurer/ios-app': 'insurer/mobile/ios-app' },
    },
  });
  await openConnections(page, platform, HOST, ADA);
  await addSecret(page, 'ACME_GITLAB_TOKEN', token);
  const code = panel(page, 'Source control');
  await code.getByLabel('Backend').selectOption('gitlab');
  await code.getByLabel('GitLab API address').fill(ADDRESS);
  await code.getByLabel('Name of the secret that holds the GitLab token').selectOption('ACME_GITLAB_TOKEN');
  await code
    .getByLabel('Projects, one on each line')
    .fill('insurer/claims-service\ninsurer/ios-app\ninsurer/android-app\ninsurer/gone');
  await code.getByRole('button', { name: 'Check these settings' }).click();
  await expect(code.getByRole('status').last()).toContainText('Checked. You can save.');
  await code.getByRole('button', { name: 'Save' }).click();
  await expect(code.getByRole('status').last()).toContainText('Saved. Source control is now in use.');

  await page.goto(`${platform.origin(HOST)}/settings/rules`);
  const projects = page.getByRole('region', { name: 'GitLab projects', exact: true });
  const box = projects.getByRole('textbox', { name: 'GitLab projects' });
  await expect(box).toHaveValue(/insurer\/claims-service/);
  await expect(projects.getByRole('button', { name: 'Suggest from GitHub' })).toHaveCount(0);
  await projects.getByRole('button', { name: 'Suggest from GitLab' }).click();
  // What the token can see in the group already named: its subgroup project is added, nothing is
  // removed, another group is never added, and the archived project is not offered again.
  await expect(box).toHaveValue(/insurer\/mobile\/ios-app/);
  await expect(box).toHaveValue(/insurer\/gone/);
  await expect(box).not.toHaveValue(/other-group/);
  await expect(projects.getByRole('status')).toContainText('from what the GitLab token can see');

  // Nothing was saved by the suggestion.
  const saved = await platform.rawCall(HOST, 'GET', '/api/settings', {
    as: { provider: 'acme', email: ADA },
  });
  const stored = (saved.json.settings as Array<{ key: string; value: string[] }>).find(
    (one) => one.key === 'sourceControl.repos',
  );
  expect(stored?.value).toEqual([
    'insurer/claims-service',
    'insurer/ios-app',
    'insurer/android-app',
    'insurer/gone',
  ]);

  await page.goto(`${platform.origin(HOST)}/settings/checks`);

  const drift = page.getByRole('region', { name: 'Check against Jira and GitLab', exact: true });
  await drift.getByRole('button', { name: 'Check now' }).click();
  await expect(
    drift.getByText(/"insurer\/ios-app" was renamed or moved to "insurer\/mobile\/ios-app"/),
  ).toBeVisible();
  await expect(drift.getByText(/"insurer\/android-app" is archived/)).toBeVisible();
  await expect(drift.getByText(/"insurer\/gone" was not found/)).toBeVisible();
  await expect(drift.getByText(/"insurer\/claims-service"/)).toHaveCount(0);

  await expect(page.locator('body')).not.toContainText(token);
  expect(summarise(await axeViolations(page, []))).toEqual([]);
  // Only reads: nothing was written, approved or merged.
  expect(gitlab.calls.every((call) => call.method === 'GET')).toBe(true);
  expect(gitlab.calls.every((call) => call.headers['private-token'] === token)).toBe(true);
  expect(gitlab.forbidden).toEqual([]);
});
