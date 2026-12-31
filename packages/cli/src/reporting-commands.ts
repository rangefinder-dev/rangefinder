import { mkdirSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { ConfigError, type Deps } from '@rangefinder-dev/compose';
import {
  capitalisationText,
  checkpointMarkdown,
  formatFlow,
  reportMarkdown,
  reportPeriod,
} from '@rangefinder-dev/core';
import { Reporting, ReportingRequestError } from '@rangefinder-dev/server';
import { outDirRefusal, settled, writeFresh } from './audit-command.js';
import { InputError, type Lines } from './plan-commands.js';

type ReportingDeps = Pick<Deps, 'tracker' | 'config' | 'clock'> &
  Pick<Partial<Deps>, 'releases' | 'flags' | 'deployments'>;

function moduleOrFail(deps: ReportingDeps): void {
  if (deps.config.modules.reporting !== true) {
    throw new ConfigError(
      'Reporting is switched off here: set modules.reporting to true in the config (docs/reporting.md).',
    );
  }
}

/** One command reads once: nothing is held between runs, and the cause of a failed reading is said at the terminal. */
const reporting = (err: string[]) =>
  new Reporting({
    keptMs: 0,
    logError: (error) => {
      const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : '';
      err.push(`Warning: a reading failed${cause ? `: ${cause}` : ''}.`);
    },
  });

export interface ReportLines extends Lines {
  writeFailed: boolean;
}

/**
 * The five-part report as Markdown, printed, or written to `out`. Reads only. A file is refused
 * inside a repository before anything is read: the report names real tickets.
 */
export async function reportCommand(
  deps: ReportingDeps,
  options: {
    team: string | null;
    since?: string | undefined;
    out?: string | undefined;
    checkpoint?: boolean | undefined;
  },
): Promise<ReportLines> {
  moduleOrFail(deps);
  if (options.checkpoint === true && options.since === undefined) {
    throw new InputError('--checkpoint needs --since <day>: the day the team began, as YYYY-MM-DD.');
  }
  if (reportPeriod(deps.clock.now(), options.since) === null) {
    throw new InputError('--since needs a day as YYYY-MM-DD, not after today and within the last 26 weeks.');
  }
  const file = options.out === undefined ? null : settled(options.out);
  if (file !== null) {
    const refusal = outDirRefusal(dirname(file), 'the report');
    if (refusal) throw new InputError(refusal);
  }
  const err: string[] = [];
  let text: string;
  try {
    if (options.checkpoint === true) {
      const made = await reporting(err).checkpoint(deps, options.team, options.since);
      if (made.checkpoint === null) {
        throw new InputError(
          `The checkpoint could not be made: ${made.missing.join(' ') || 'nothing is known.'}`,
        );
      }
      text = checkpointMarkdown(made.checkpoint, options.team);
    } else {
      text = reportMarkdown((await reporting(err).report(deps, options.team, options.since)).report);
    }
  } catch (error) {
    if (!(error instanceof ReportingRequestError)) throw error;
    throw new InputError('--since needs a day as YYYY-MM-DD, not after today and within the last 26 weeks.');
  }
  if (file === null) return { out: text.trimEnd().split('\n'), err, writeFailed: false };
  try {
    // A directory made here is the owner's alone; one that exists is left as its owner set it.
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFresh(dirname(file), basename(file), text);
    err.push(
      `Wrote the ${options.checkpoint === true ? 'checkpoint' : 'report'} to ${file}. It is the team's own data: treat it so.`,
    );
    return { out: [], err, writeFailed: false };
  } catch {
    err.push(
      `Could not write the ${options.checkpoint === true ? 'checkpoint' : 'report'} to ${file}. It is printed instead.`,
    );
    return { out: text.trimEnd().split('\n'), err, writeFailed: true };
  }
}

/** The flow measures, printed. Reads only. */
export async function flowCommand(
  deps: ReportingDeps,
  options: { team: string | null; json: boolean },
): Promise<Lines> {
  moduleOrFail(deps);
  const err: string[] = [];
  const data = await reporting(err).flow(deps, options.team);
  for (const note of data.missing) err.push(`Warning: ${note}`);
  return { out: options.json ? [JSON.stringify(data, null, 2)] : formatFlow(data), err };
}

/** Where the days in progress went, printed. Reads only, advises only, never by person. */
export async function capitalisationCommand(
  deps: ReportingDeps,
  options: { team: string | null; json: boolean },
): Promise<Lines> {
  moduleOrFail(deps);
  const err: string[] = [];
  const data = await reporting(err).capitalisation(deps, options.team);
  for (const note of data.missing) err.push(`Warning: ${note}`);
  if (options.json) return { out: [JSON.stringify(data, null, 2)], err };
  if (data.capitalisation === null) {
    return {
      out: ['Where the days in progress went: not known, because the history could not be read.'],
      err,
    };
  }
  return { out: capitalisationText(data.capitalisation), err };
}

export { formatFlow };
