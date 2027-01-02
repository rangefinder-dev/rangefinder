import { axeViolations, summarise } from '../support/axe.ts';
import { addSecret, openConnections, panel } from '../support/connections.ts';
import type { PlatformStack } from '../support/platform.ts';
import { expect, test } from '../support/platform-fixtures.ts';

/**
 * Settings, Connections: the choice of backend for each part. Only the backends that exist can be
 * chosen; every kind the server lists has an adapter now, and a kind it does not know is refused
 * even when the page is bypassed. Against the fakes only: no real service is called.
 */

const ADA = 'ada@acme.example';
const HOST = 'acme.localhost';

test.beforeEach(async ({ platform }: { platform: PlatformStack }) => {
  await platform.makeTenant({ id: 'acme', admins: [ADA] });
});

test('every backend that exists is listed and can be chosen, and none is marked "Not available yet"', async ({
  page,
  platform,
}) => {
  await openConnections(page, platform, HOST, ADA);
  const code = panel(page, 'Source control');
  const work = panel(page, 'Tracker');
  await expect(work.getByRole('option', { name: 'Azure Boards', exact: true })).toBeEnabled();
  await expect(work.getByRole('option', { name: 'Jira Server or Data Center', exact: true })).toBeEnabled();
  // No kind is only planned any more: none is disabled, and none is marked.
  await expect(work.getByRole('option', { name: /Not available yet/ })).toHaveCount(0);
  await expect(code.getByRole('option', { name: /Not available yet/ })).toHaveCount(0);
  await expect(code.getByRole('option', { name: 'GitHub', exact: true })).toBeEnabled();
  await expect(code.getByRole('option', { name: 'GitLab', exact: true })).toBeEnabled();
  await expect(code.getByRole('option', { name: 'Bitbucket Cloud', exact: true })).toBeEnabled();
  await expect(code.getByRole('option', { name: 'Azure Repos', exact: true })).toBeEnabled();
  expect(summarise(await axeViolations(page, []))).toEqual([]);
});

test('choosing another kind shows the settings that kind needs, and a switch drops the old kind in the same save', async ({
  page,
  platform,
}) => {
  await openConnections(page, platform, HOST, ADA);
  await addSecret(page, 'ACME_HOOK_URL', 'https://hooks.example/placeholder');
  const chat = panel(page, 'Chat posts');
  await chat.getByLabel('Backend').selectOption('webhook');
  await chat.getByLabel('Name of the secret that holds the webhook address').selectOption('ACME_HOOK_URL');
  await chat.getByLabel('Format of the post (optional)').selectOption('plain-json');
  await chat.getByRole('button', { name: 'Check these settings' }).click();
  await expect(chat.getByRole('status').last()).toContainText('Checked. You can save.');
  await chat.getByRole('button', { name: 'Save' }).click();
  await expect(chat.getByRole('status').last()).toContainText('Saved. Chat posts is now in use.');

  // Another kind has no "format": the page does not show it, and the check says what is dropped.
  await chat.getByLabel('Backend').selectOption('teams');
  await expect(chat.getByLabel('Format of the post (optional)')).toHaveCount(0);
  // Nothing of the old kind is carried over: the new one starts empty.
  await expect(chat.getByLabel('Name of the secret that holds the webhook address')).toHaveValue('');
  await chat.getByLabel('Name of the secret that holds the webhook address').selectOption('ACME_HOOK_URL');
  await chat.getByRole('button', { name: 'Check these settings' }).click();
  await expect(chat).toContainText('drops what was set for Webhook');
  await chat.getByRole('button', { name: 'Save' }).click();
  await expect(chat.getByRole('status').last()).toContainText('Saved. Chat posts is now in use.');

  const seen = await platform.rawCall(HOST, 'GET', '/api/tenant-settings', {
    as: { provider: 'acme', email: ADA },
  });
  expect((seen.json.sections as Record<string, unknown>).notifier).toMatchObject({
    kind: 'teams',
    urlEnv: 'ACME_HOOK_URL',
  });
  expect(JSON.stringify((seen.json.sections as Record<string, unknown>).notifier)).not.toContain('format');
  expect(seen.text).not.toContain('hooks.example');
  expect(summarise(await axeViolations(page, []))).toEqual([]);
});

test('a backend the server does not know, named by a crafted request, is refused, and nothing is saved', async ({
  platform,
}) => {
  const as = { provider: 'acme', email: ADA };
  const before = await platform.rawCall(HOST, 'GET', '/api/tenant-settings', { as });
  const version = before.json.version;
  for (const section of [
    { tracker: { kind: 'trac', repos: ['acme-org/x'] } },
    { tracker: { kind: 'trac' } },
    { sourceControl: { kind: 'cvs' } },
  ]) {
    const check = await platform.rawCall(HOST, 'POST', '/api/tenant-settings/check', {
      as,
      body: { sections: section },
    });
    expect(check.json.ok).toBe(false);
    expect(check.text).toContain('not a kind of backend this server knows');
    const save = await platform.rawCall(HOST, 'PUT', '/api/tenant-settings', {
      as,
      body: { sections: section, version },
    });
    expect(save.status).toBe(400);
  }
  const after = await platform.rawCall(HOST, 'GET', '/api/tenant-settings', { as });
  expect(after.json.version).toBe(version);
  expect((after.json.sections as Record<string, unknown>).sourceControl).toEqual({ kind: 'none' });
});
