import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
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
export function settled(path: string): string {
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
export function outDirRefusal(dir: string, what = 'the audit'): string | null {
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
    `Not writing ${what} to ${target}: it is inside the repository at ${root}, and ${what === 'the audit' ? 'the audit names' : `${what} name`} real tickets that could then be committed. ` +
    `Give --out a directory outside the repository (for example ${join(dirname(root), 'rangefinder-audit')}), or one under config/local/, which git ignores.`
  );
}

/**
 * Writes `name` in `dir` without ever writing through what is already there: the text goes to a new
 * file of an unguessable name, made only if nothing has that name, and is then renamed into place.
 * A link at `name` is replaced by the file; what it pointed at is not touched. Readable by the owner
 * only: the files name real tickets.
 */
export function writeFresh(dir: string, name: string, text: string): void {
  const temp = join(dir, `.${name}.${randomBytes(8).toString('hex')}.tmp`);
  try {
    writeFileSync(temp, text, { flag: 'wx', mode: 0o600 });
    renameSync(temp, join(dir, name));
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

const codeOf = (error: unknown): string => {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return typeof code === 'string' && /^[A-Z0-9_]{1,30}$/.test(code) ? ` (${code})` : '';
};

/** The audit's lines, and whether its files could not be written after it had run. */
export interface AuditLines extends Lines {
  writeFailed: boolean;
}

/**
 * Runs the audit and prints it. Reads only: no ticket is changed, and there is no option that would.
 *
 * With `out`, everything that can be known to stop the files being written is found out first, so
 * that a run which cannot leave its files costs no requests. If a write fails all the same, the
 * report is still printed, since the reading has been paid for, and `writeFailed` is set.
 */
export async function auditCommand(
  deps: Pick<Deps, 'tracker' | 'sourceControl' | 'clock' | 'config'>,
  options: AuditCommandOptions,
): Promise<AuditLines> {
  const refusal = options.out === undefined ? null : outDirRefusal(options.out);
  if (refusal) throw new InputError(refusal);
  const dir = options.out === undefined ? null : settled(options.out);
  if (dir !== null) {
    try {
      // A directory made here is the owner's alone; one that exists is left as its owner set it.
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const probe = join(dir, `.audit-probe.${randomBytes(8).toString('hex')}.tmp`);
      writeFileSync(probe, '', { flag: 'wx', mode: 0o600 });
      rmSync(probe, { force: true });
    } catch (error) {
      throw new InputError(`Could not write to ${dir}${codeOf(error)}. Nothing was read.`);
    }
  }

  const err: string[] = [];
  const report = await runAudit(deps, {
    team: options.team,
    sourceControl: options.sourceControl,
    // Shown to the person at the terminal, who can act on it. Never part of the report or its files.
    onSourceControlFailure: (repo, cause) =>
      err.push(`Source control: ${repo} could not be reached: ${cause}`),
  });
  let writeFailed = false;
  if (dir !== null) {
    let writing = 'audit.csv';
    try {
      writeFresh(dir, writing, auditCsv(report));
      writing = 'audit.md';
      writeFresh(dir, writing, auditMarkdown(report));
      err.push(
        `Wrote audit.csv and audit.md to ${dir}. They name real tickets: treat them as the team's own data.`,
      );
    } catch (error) {
      writeFailed = true;
      err.push(
        `Could not write ${writing} to ${dir}${codeOf(error)}. The report is printed all the same; do not rely on the files in that directory.`,
      );
    }
  }
  return {
    out: options.json ? [JSON.stringify(report, null, 2)] : formatAuditText(report),
    err,
    writeFailed,
  };
}
