import { HostTenantResolver, InMemoryTenantRegistry } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { buildTenantRuntime, createTenantHost } from './tenants.js';

function host(run: () => unknown, now: () => number, everyMs?: number) {
  const registry = new InMemoryTenantRegistry([]);
  const errors: unknown[] = [];
  const made = createTenantHost({
    resolver: new HostTenantResolver(registry),
    build: (tenant) => buildTenantRuntime(tenant, {}, () => {}),
    registry,
    background: { wanted: () => false, start: () => null },
    housekeeping: { run, ...(everyMs === undefined ? {} : { everyMs }) },
    logError: (error) => errors.push(error),
    now,
  });
  return { made, errors };
}

test('housekeeping runs at the first look and then at most once an hour', async () => {
  let at = 1_000_000;
  let runs = 0;
  const { made } = host(
    () => {
      runs += 1;
    },
    () => at,
  );
  await made.sync();
  await made.sync();
  expect(runs).toBe(1);
  at += 59 * 60_000;
  await made.sync();
  expect(runs).toBe(1);
  at += 2 * 60_000;
  await made.sync();
  expect(runs).toBe(2);
  await made.close();
});

test('a failing housekeeping is logged and does not stop the look', async () => {
  let at = 0;
  const { made, errors } = host(
    () => {
      throw new Error('disk full');
    },
    () => at,
    1000,
  );
  await made.sync();
  expect(errors).toHaveLength(1);
  expect(made.ready()).toBe(true);
  at += 2000;
  await made.sync();
  expect(errors).toHaveLength(2);
  await made.close();
});
