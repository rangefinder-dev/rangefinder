import { AsyncLocalStorage } from 'node:async_hooks';

/** The tenant of a deployment that is not multi-tenant, and the one an existing config becomes. */
export const DEFAULT_TENANT_ID = 'default';

const scope = new AsyncLocalStorage<string>();

/**
 * Runs `work` as one tenant. Anything in this process that holds state shared by every request
 * (a queue of writers, say) reads the tenant from here and keeps a separate copy for each, so
 * that two tenants never wait on each other or see each other's entries.
 */
export function runInTenant<T>(tenantId: string, work: () => T): T {
  return scope.run(tenantId, work);
}

/** The tenant the running request belongs to. Outside any request: the default tenant. */
export function currentTenantId(): string {
  return scope.getStore() ?? DEFAULT_TENANT_ID;
}
