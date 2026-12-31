import { openConfiguredStore, type RangefinderConfig } from '@rangefinder-dev/compose';
import { AUDIT_LOG_CSV_HEADER, auditLogCsvRow, auditLogRows } from '@rangefinder-dev/server';
import { InputError, type Lines } from './plan-commands.js';

/**
 * `rangefinder audit-log verify|export`: the tenant audit log of the store the config names
 * (docs/audit-log.md). Not `rangefinder audit`, which looks at tickets. Both only read: the store is
 * opened for reading, with no key, and nothing is written, not even a note that it was read.
 *
 * verify walks the chain and says where the first break is, by row id. Exit 0 only when it holds.
 * export prints every row kept, oldest first, as CSV or JSON, with no setting value and no secret in it.
 */

const NO_STORE = 'No store is set up in this config, and the audit log is kept in the store.';
const NOT_MADE = 'The store has not been made yet, so there is no audit log.';

export interface AuditLogCommandResult extends Lines {
  /** True when verify found the chain broken: the exit code is then not 0. */
  broken: boolean;
}

export function auditLogCommand(
  config: RangefinderConfig,
  options: {
    sub: string | undefined;
    rest: string[];
    json: boolean;
    format?: string | undefined;
    env?: Record<string, string | undefined>;
  },
): AuditLogCommandResult {
  const { sub, rest } = options;
  if (sub !== 'verify' && sub !== 'export') {
    throw new InputError(
      sub ? `Unknown audit-log command: ${sub}` : 'audit-log needs a sub-command: verify or export.',
    );
  }
  if (rest.length > 0) throw new InputError(`audit-log ${sub} takes no arguments.`);
  const format = options.format ?? 'csv';
  if (sub === 'export' && format !== 'csv' && format !== 'json') {
    throw new InputError('--format is csv or json.');
  }
  if (!config.store) return { out: [NO_STORE], err: [], broken: false };
  const store = openConfiguredStore(config, options.env ?? process.env, { mode: 'read' });
  if (!store) return { out: [NOT_MADE], err: [], broken: false };
  try {
    if (sub === 'verify') {
      const chain = store.audit.verify();
      if (options.json) return { out: [JSON.stringify(chain, null, 2)], err: [], broken: !chain.ok };
      const out = [
        chain.ok
          ? `The audit log holds: ${chain.checked} rows checked, none changed, none missing from the middle.`
          : `The audit log does NOT hold. The first break is at row ${chain.broken?.id}: ${chain.broken?.reason}.`,
      ];
      if (chain.unchained > 0)
        out.push(`${chain.unchained} older rows come from before the chain and no hash covers them.`);
      if (chain.anchored)
        out.push('Older rows were removed by retention; the chain starts from the hash that was kept.');
      if (chain.headId !== null)
        out.push(`The newest row is ${chain.headId}; its hash is ${chain.headHash ?? 'none'}.`);
      out.push(
        'A row removed from the end cannot be seen here: compare the newest row with what you sent on.',
      );
      return { out, err: [], broken: !chain.ok };
    }
    const out: string[] = [];
    const rows = [...auditLogRows(store, {}, 'default')].flat();
    if (format === 'json') out.push(JSON.stringify(rows, null, 2));
    else {
      out.push(AUDIT_LOG_CSV_HEADER.trimEnd());
      for (const row of rows) out.push(auditLogCsvRow(row).trimEnd());
    }
    return { out, err: [], broken: false };
  } finally {
    store.close();
  }
}
