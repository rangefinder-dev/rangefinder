import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { Deps } from '@rangefinder-dev/compose';
import { auditCsv, auditMarkdown, formatAuditText, runAudit } from '@rangefinder-dev/server';
import { InputError, type Lines } from './plan-commands.js';

export interface AuditCommandOptions {
  /** The team whose slices to read; null is every team. */
  team: string | null;
  /** False to read the tracker only. */
  sourceControl: boolean;
  json: boolean;
  /** Where to write audit.csv and audit.md as well. */
  out?: string | undefined;
}

/** The one place inside a checkout that is never committed: real configs already live there. */
const IGNORED = ['config', 'local'];

/** The path with every link on the way resolved, as far as the path exists yet. */
function settled(path: string): string {
  const missing: string[] = [];
  let at = resolve(path);
  // Bounded by the depth of the path: each turn removes one part of it.
  while (!existsSync(at) && dirname(at) !== at) {
    missing.unshift(basename(at));
    at = dirname(at);
  }
  try {
    return join(realpathSync(at), ...missing);
  } catch {
    return join(at, ...missing);
  }
}

/**
 * Why the audit's files may not be written to `dir`, or null when they may. The output names real
 * tickets, so it is kept out of any git checkout (this one, or the team's own), where one `git add`
 * would publish it. `config/local/` is the exception: it is ignored, and real configs live there.
 */
export function outDirRefusal(dir: string): string | null {
  const target = settled(dir);
  let root: string | null = null;
  for (let at = target; ; at = dirname(at)) {
    // A clone has a .git directory; a worktree has a .git file. Either marks a checkout.
    if (existsSync(join(at, '.git'))) {
      root = at;
      break;
    }
    if (dirname(at) === at) break;
  }
  if (root === null) return null;
  const within = relative(join(root, ...IGNORED), target);
  if (within === '' || (!within.startsWith('..') && !isAbsolute(within))) return null;
  return (
    `Not writing the audit to ${target}: it is inside the repository at ${root}, and the audit names real tickets that could then be committed. ` +
    `Give --out a directory outside the repository (for example ${join(dirname(root), 'rangefinder-audit')}), or one under config/local/, which git ignores.`
  );
}

/** Runs the audit and prints it. Reads only: no ticket is changed, and there is no option that would. */
export async function auditCommand(
  deps: Pick<Deps, 'tracker' | 'sourceControl' | 'clock' | 'config'>,
  options: AuditCommandOptions,
): Promise<Lines> {
  // Refused before anything is read: a run that cannot leave its files should not cost the requests.
  const refusal = options.out === undefined ? null : outDirRefusal(options.out);
  if (refusal) throw new InputError(refusal);

  const report = await runAudit(deps, { team: options.team, sourceControl: options.sourceControl });
  const err: string[] = [];
  if (options.out !== undefined) {
    const dir = settled(options.out);
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, 'audit.csv'), auditCsv(report));
      writeFileSync(join(dir, 'audit.md'), auditMarkdown(report));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      throw new InputError(`Could not write the audit to ${dir}${code ? ` (${code})` : ''}.`);
    }
    err.push(
      `Wrote audit.csv and audit.md to ${dir}. They name real tickets: treat them as the team's own data.`,
    );
  }
  return { out: options.json ? [JSON.stringify(report, null, 2)] : formatAuditText(report), err };
}
