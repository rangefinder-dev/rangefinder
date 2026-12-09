import { mkdirSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { ConfigError, type Deps } from '@rangefinder-dev/compose';
import {
  checkpointMarkdown,
  columnSays,
  type Distribution,
  type FlowResponse,
  historyFromSays,
  REPORT_BANNER,
  reportMarkdown,
  reportPeriod,
  type WeekSeries,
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

/** A weekly figure, with what was left out of it said beside it. */
const weekly = (series: WeekSeries, entered = ''): string => {
  if (series.why !== null) return series.why;
  const left =
    series.leftOut > 0 && entered !== ''
      ? ` ${series.leftOut} not counted: created already at or past ${entered}, so ${series.leftOut === 1 ? 'its history shows' : 'their histories show'} no entry.`
      : '';
  return `${series.weeks.map((n) => n ?? '-').join(', ')} (${series.total} in all).${left}`;
};
const spread = (stat: Distribution): string =>
  stat.median === null || stat.p85 === null
    ? (stat.why ?? 'n/a')
    : `median ${stat.median} days, 85th percentile ${stat.p85} days, from ${stat.n} ${stat.n === 1 ? 'slice' : 'slices'}.${stat.leftOut ? ` ${stat.leftOut}` : ''}`;

/** The measures in words. Every figure says what it rests on, or says n/a and why. */
export function formatFlow(data: FlowResponse): string[] {
  const out = [
    REPORT_BANNER,
    `Read at ${data.generatedAt.slice(0, 16).replace('T', ' ')} UTC.`,
    ...(data.historyFrom ? [historyFromSays(data.historyFrom)] : []),
    '',
  ];
  const { flow } = data;
  if (flow === null) out.push('The flow measures are n/a: there is no history to work them out from.', '');
  else {
    out.push(
      `${flow.historyWeeks} of ${flow.weeks.length} whole weeks of history, from the week starting ${flow.weeks[0] ?? '-'}. Weeks are Monday to Sunday in UTC; "-" is a week the history does not reach.`,
      '',
      // What weakens the figures is said with them, before the first of them.
      ...(data.notes.length > 0
        ? ['The figures below are weakened by this:', ...data.notes.map((note) => `  ${note}`), '']
        : []),
      `Slices reaching proved each week (the team's throughput): ${weekly(flow.throughput.teamDone, 'proved')}`,
      `Tasks reaching proved each week: ${weekly(flow.throughput.tasksTeamDone, 'proved')}`,
      `Slices released each week (the slice's own measure): ${weekly(flow.throughput.released, 'released')}`,
      '',
      `The team's cycle time, planning to proved: ${spread(flow.cycleTime.planningToTeamDone)}`,
      `The slice's cycle time, committed to released: ${spread(flow.cycleTime.committedToReleased)}`,
      ...(flow.sliceMeasures
        ? [
            `The slice's cycle time, committed to proved: ${spread(flow.sliceMeasures.committedToProved)}`,
            `The slice's cycle time, proved to released: ${spread(flow.sliceMeasures.provedToReleased)}`,
            `Slices proved or deployed and not yet released: ${flow.sliceMeasures.stockBetween.now}`,
          ]
        : []),
      '',
    );
  }
  out.push('Work in progress now:');
  if (data.columns === null) out.push('  n/a: the Team board could not be read.');
  for (const column of data.columns ?? []) out.push(`  ${columnSays(column, data.countBy)}`);
  out.push('');
  if (flow !== null) {
    out.push(
      `Ageing: ${flow.ageing.items.length + flow.ageing.notListed} in flight, ${flow.ageing.over} longer in their stage than 85 in a hundred finished stays there.`,
    );
    for (const item of flow.ageing.items.filter((one) => one.over === true).slice(0, 10)) {
      out.push(`  ${item.key}: ${item.days} days (85th percentile ${item.p85}).`);
    }
    const back = flow.rework.wentBackwards;
    out.push(
      '',
      `Defects raised each week: ${weekly(flow.rework.defectsRaised)}`,
      `Defects found after release: ${flow.rework.defectsAfterRelease.why}`,
      `Slices that went back to an earlier stage after build began: ${back.count} of ${back.of}${back.share === null ? `. ${back.why ?? ''}` : ` (${Math.round(back.share * 100)}%).`}`,
      `Slices reopened after release: ${flow.rework.reopened.count} of ${flow.rework.reopened.of} the history knows to have been released.`,
      '',
      'Trends:',
    );
    for (const trend of flow.trends) {
      out.push(
        `  ${trend.label}: ${trend.word === 'n/a' ? (trend.why ?? 'n/a') : `${trend.word}. ${trend.earlier} then ${trend.later}: ${trend.unit}.`}`,
      );
    }
    out.push('');
  }
  out.push('The DORA measures (of deployments, which a release is not):');
  for (const measure of data.dora) {
    out.push(
      `  ${measure.name}: ${measure.value === null ? (measure.why ?? 'n/a') : `${measure.value} ${measure.unit}, from ${measure.n}`} ${measure.beside}`,
    );
  }
  out.push('');
  const { forecast } = data;
  if (forecast === null) out.push('Forecast: n/a: there is no history to forecast from.');
  else if (forecast.why !== null) out.push(`Forecast: ${forecast.why}`);
  else {
    out.push(
      `Forecast: from the slices released in each of the last ${forecast.weeksOfHistory} whole weeks (${forecast.released} in all), by ${forecast.trials} seeded trials. Each date is the end of a week.`,
      `Whose rate: ${data.team === null ? "every team's weeks added together" : `the ${data.team} team's own weeks`}.`,
      ...(forecast.smallSample === true
        ? [
            `Small sample: only ${forecast.released} ${forecast.released === 1 ? 'slice was' : 'slices were'} released in these ${forecast.weeksOfHistory} weeks, which is too few to read a narrow range from: read the range as wide, and do not plan to its first date.`,
          ]
        : []),
    );
    data.queue.forEach((slice, index) => {
      const item = forecast.items[index];
      out.push(`  ${slice.key}: 50% by ${item?.p50 ?? 'n/a'}, 85% by ${item?.p85 ?? 'n/a'}.`);
    });
  }
  return out;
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
