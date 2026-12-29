import {
  ConfigError,
  composeLive,
  DEFAULT_TENANT_ID,
  type PlatformLimits,
  tenantEnv,
} from '@rangefinder-dev/compose';
import { type CheckReport, checkPartsFor, checkSetup, withoutSecrets } from '@rangefinder-dev/server';
import type { OpenedPlatform } from './tenants-command.js';

/**
 * "rangefinder check --platform F --tenant ID": what the Setup check says for one tenant of a
 * shared server, from the command line of whoever runs it.
 *
 * It reads and nothing else. The tenant's store is opened for reading (nothing is made, migrated or
 * written), the agent is never sent a prompt, and every call goes through that tenant's own guarded
 * fetch (the deny list for addresses and its budget), as the Setup check page does for the tenant's
 * admin. The secrets are read as the server reads them: the tenant's own vault first, then what
 * the platform passes it. The report is cleaned of every secret, as the page's is.
 */
export async function checkTenant(
  opened: OpenedPlatform,
  id: string,
  limits: PlatformLimits | undefined,
  note: (line: string) => void,
): Promise<CheckReport> {
  const tenant = await opened.registry.get(id);
  if (!tenant) {
    throw new ConfigError(
      `There is no tenant "${id}" in the platform config or its store. "tenants list" shows them.`,
    );
  }
  if (tenant.status !== 'active') {
    note(
      `The tenant "${id}" is ${tenant.status}: it answers no one while it is, but its setup is checked all the same.`,
    );
  }
  const outbound = limits?.outboundFor(tenant.id);
  const live = composeLive(tenant.config, tenant.env, {
    mode: 'read-with-key',
    tenant: tenant.id,
    ...(outbound ? { outbound } : {}),
    logError: note,
  });
  try {
    // The check looks where the adapters look: for a tenant of a shared server, its own vault first.
    const env = tenant.id === DEFAULT_TENANT_ID ? tenant.env : tenantEnv(live.store, tenant.env);
    const { parts, secrets } = checkPartsFor(live, { env });
    return withoutSecrets(await checkSetup({ ...parts, testAgent: false }), secrets);
  } finally {
    live.close();
  }
}
