import type { Deps } from '@rangefinder-dev/compose';
import { brief, type DiagnosisEvidence, type DiagnosisPack } from '@rangefinder-dev/core';
import {
  type AlertReading,
  type DashboardReading,
  type MeasureReading,
  type ObservedMeasure,
  type ObservedSeries,
  PortUnavailableError,
  shownLine,
} from '@rangefinder-dev/ports';

/*
 * What a connected metrics or alerting service shows around a moment: the alerts that are firing
 * or pending, the measures an admin chose, and links to dashboards. Read, never interpreted: no
 * model is asked about any of it here, and each line says where it was read from and when. Every
 * word of it came from the service (or from the admin's own settings) and is data: it goes into the
 * pack as evidence, and where a person later asks a model, inside the same fenced block as the rest.
 *
 * The queries are the admin's, fixed in the settings: nothing in an incident, a ticket or a page
 * chooses what is asked. The moment only says when.
 */

export const MAX_ALERTS_LISTED = 10;
export const MAX_MEASURES_LISTED = 12;
export const MAX_DASHBOARDS_LISTED = 5;

type Part = Omit<DiagnosisEvidence, 'id'>;

export interface Observed {
  parts: Part[];
  notes: string[];
  observed: NonNullable<DiagnosisPack['observed']> | null;
}

const when = (at: string): string => `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;

/** A number as a person reads it: four significant figures, no trailing noise. */
const figure = (value: number): string => String(Number(value.toPrecision(4)));

/** The sentence a failure comes to: the adapter's own words, which quote nothing the service said. */
function causeOf(error: unknown): string {
  const cause = error instanceof PortUnavailableError ? error.cause : null;
  return brief(shownLine(cause instanceof Error ? cause.message : 'it could not be read'), 200);
}

function seriesWords(one: ObservedMeasure, series: ObservedSeries, around: Date): string {
  const labels = series.labels === '' ? '' : `${brief(series.labels, 200)}: `;
  const points = series.points;
  if (points.length === 0) return `${labels}no value`;
  const unit = one.unit === null ? '' : ` ${one.unit}`;
  if (one.mode === 'instant') {
    return `${labels}${figure((points[0] as { value: number }).value)}${unit} at ${when(points[0]?.at ?? one.to)}`;
  }
  const before = points.filter((p) => Date.parse(p.at) <= around.getTime());
  const near = before.at(-1) ?? points[0];
  const values = points.map((p) => p.value);
  return `${labels}${figure((near as { value: number }).value)}${unit} at ${when(near?.at ?? one.from)}, lowest ${figure(Math.min(...values))}, highest ${figure(Math.max(...values))}, latest ${figure((points.at(-1) as { value: number }).value)}${unit} at ${when(points.at(-1)?.at ?? one.to)} (${points.length} points, ${when(one.from)} to ${when(one.to)})`;
}

/**
 * Reads what the connected service shows around `around`. A reading that fails is a note and
 * the others still stand. Nothing is thrown for the service being down.
 */
export async function readObserved(
  deps: Pick<Deps, 'observability'>,
  around: Date,
  now: Date,
): Promise<Observed> {
  const service = deps.observability;
  if (!service) return { parts: [], notes: [], observed: null };
  const notes: string[] = [];
  const settle = async <T>(what: string, run: Promise<T>): Promise<T | null> => {
    try {
      return await run;
    } catch (error) {
      if (!(error instanceof PortUnavailableError)) throw error;
      notes.push(`${what} could not be read from ${service.source} just now: ${causeOf(error)}.`);
      return null;
    }
  };
  const [alerts, measures, dashboards]: [
    AlertReading | null,
    MeasureReading | null,
    DashboardReading | null,
  ] = await Promise.all([
    service.reads.alerts ? settle('Alerts', service.alerts()) : null,
    service.reads.measures ? settle('Measures', service.measures(around, now)) : null,
    service.reads.dashboards ? settle('Dashboard links', service.dashboards()) : null,
  ]);
  const parts: Part[] = [];
  const source = service.source;

  if (alerts) {
    const shown = alerts.alerts.slice(0, MAX_ALERTS_LISTED);
    for (const one of shown) {
      parts.push({
        kind: 'alert',
        text: `${brief(one.name, 120)} is ${one.state === 'no-data' ? 'reporting no data' : one.state}${one.severity ? ` (severity ${brief(one.severity, 40)})` : ''}${one.since ? `, active since ${when(one.since)}` : ''}${one.summary ? `. It says: ${brief(one.summary, 300)}` : ''}`,
        at: one.since,
        url: null,
        source: one.source,
        readAt: alerts.readAt,
      });
    }
    const left = alerts.alerts.length - shown.length + alerts.notShown;
    if (alerts.alerts.length === 0) {
      notes.push(
        `${source} lists no alert as firing or pending at ${when(alerts.readAt)}${alerts.rules === null ? '' : ` (it has ${alerts.rules} alert ${alerts.rules === 1 ? 'rule' : 'rules'})`}.`,
      );
    } else if (left > 0) {
      notes.push(`${left} more alerts are firing or pending and are not shown here.`);
    }
    for (const note of alerts.notes) notes.push(brief(note, 300));
  }

  if (measures) {
    for (const one of measures.measures.slice(0, MAX_MEASURES_LISTED)) {
      const lines = one.series.map((series) => seriesWords(one, series, around));
      parts.push({
        kind: 'measure',
        text: `${brief(one.label, 100)} [${brief(one.name, 40)}]: ${lines.length === 0 ? 'the query returned no series' : lines.join('; ')}${one.seriesNotShown > 0 ? `; ${one.seriesNotShown} more series not shown` : ''}`,
        at: around.toISOString(),
        url: null,
        source: one.source,
        readAt: measures.readAt,
      });
    }
    for (const note of measures.notes) notes.push(brief(note, 300));
  }

  if (dashboards) {
    for (const link of dashboards.links.slice(0, MAX_DASHBOARDS_LISTED)) {
      parts.push({
        kind: 'dashboard',
        text: `Dashboard: ${brief(link.title, 120)}`,
        at: null,
        url: link.url,
        source: link.source,
        readAt: dashboards.readAt,
      });
    }
    if (dashboards.notShown > 0) notes.push('There are more dashboards than are linked here.');
    for (const note of dashboards.notes) notes.push(brief(note, 300));
  }

  const read = [alerts?.readAt, measures?.readAt, dashboards?.readAt].filter((at): at is string => !!at);
  return {
    parts,
    notes,
    observed: {
      source,
      readAt: read.sort().at(-1) ?? now.toISOString(),
      alerts: parts.filter((one) => one.kind === 'alert').length,
      measures: parts.filter((one) => one.kind === 'measure').length,
      dashboards: parts.filter((one) => one.kind === 'dashboard').length,
    },
  };
}
