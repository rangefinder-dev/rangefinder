import { z } from 'zod';
import { historySteps, type StageHistory } from './flow.js';
import type { Stage } from './stage.js';

/**
 * Capitalisation by slice: where the days of work in progress went, for the window the flow
 * measures read, as a share, by slice, by feature and by kind of work. A read-only report that
 * advises: it says where days went, and never what may be capitalised (that is for the people who
 * keep the books). It is a measure of the team's system, so it is never per person: the history it
 * is made from has no field for one.
 *
 * "In progress" is what the active-slices limit counts: from Planning to In testing, whether the
 * ticket was blocked or not (the days blocked are part of what it cost). A day is a whole 24 hours.
 *
 * Pure: the same history always gives the same answer.
 */

export const CAPITALISED_STAGES: readonly Stage[] = [
  'ready',
  'in-build',
  'in-review',
  'handover',
  'in-testing',
];
/** The most slices listed one by one; the rest are counted, and their days are in every total. */
export const MAX_CAPITALISATION_ITEMS = 50;
export const MAX_CAPITALISATION_FEATURES = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

const KINDS = ['slice', 'defect', 'spike', 'enabling'] as const;
const text = (max: number) => z.string().max(max);

const Share = z.number().min(0).max(100);
const Days = z.number().min(0);

export const CapitalisationSchema = z.strictObject({
  /** The first and last day of the window the days were counted in, as `YYYY-MM-DD`. */
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** The days of work in progress in the window, over all the work read. Null when none was. */
  totalDays: Days.nullable(),
  /** Slices, defects, spikes and enabling work, each with its days and its share of the total. */
  kinds: z
    .array(
      z.strictObject({
        kind: z.enum(KINDS),
        items: z.number().int().min(0),
        days: Days,
        share: Share.nullable(),
      }),
    )
    .max(KINDS.length),
  /** By feature, most days first. A slice whose feature is not known is under "no feature known" (key null). */
  features: z
    .array(
      z.strictObject({
        featureKey: z.string().min(1).max(100).nullable(),
        items: z.number().int().min(1),
        days: Days,
        share: Share.nullable(),
      }),
    )
    .max(MAX_CAPITALISATION_FEATURES),
  featuresMore: z.number().int().min(0),
  /** By slice (or defect, spike, enabling work), most days first. */
  items: z
    .array(
      z.strictObject({
        key: z.string().min(1).max(100),
        kind: z.enum(KINDS),
        featureKey: z.string().min(1).max(100).nullable(),
        days: Days,
        share: Share.nullable(),
      }),
    )
    .max(MAX_CAPITALISATION_ITEMS),
  itemsMore: z.number().int().min(0),
  /** Said beside the figures where they are weaker than they look. Plain words. */
  notes: z.array(text(600)).max(8),
  /** What the report is for and not for. Fixed words. */
  advice: z.array(text(600)).max(4),
});
export type Capitalisation = z.infer<typeof CapitalisationSchema>;

/** What the page and the command ask for: the report, or why there is none. */
export const CapitalisationResponseSchema = z.strictObject({
  team: z.string().max(200).nullable(),
  generatedAt: z.iso.datetime(),
  /** Null when the history could not be read: `missing` then says so. */
  capitalisation: CapitalisationSchema.nullable(),
  /** What could not be read at all. */
  missing: z.array(text(600)).max(12),
});
export type CapitalisationResponse = z.infer<typeof CapitalisationResponseSchema>;

export interface CapitalisationInput {
  history: readonly StageHistory[];
  /** The feature a slice belongs to, where it is known. */
  featureOf: (key: string) => string | null | undefined;
  /** The window: from the first moment counted to the last. */
  from: Date;
  to: Date;
}

const day = (at: Date): string => at.toISOString().slice(0, 10);
const round = (n: number, places = 1): number => Math.round(n * 10 ** places) / 10 ** places;

/** Days an item stood in a stage of work in progress, within [from, to]. */
function daysInProgress(item: StageHistory, from: number, to: number): number {
  const steps = historySteps(item);
  let ms = 0;
  for (const [index, step] of steps.entries()) {
    if (!CAPITALISED_STAGES.includes(step.stage)) continue;
    const start = Math.max(step.at, from);
    const end = Math.min(steps[index + 1]?.at ?? to, to);
    if (end > start) ms += end - start;
  }
  return ms / DAY_MS;
}

/** Where the days went, from the history alone. */
export function capitalisation(input: CapitalisationInput): Capitalisation {
  const from = input.from.getTime();
  const to = input.to.getTime();
  const counted = [...input.history]
    // A task is counted for throughput and nowhere else.
    .filter((item): item is StageHistory & { kind: (typeof KINDS)[number] } => item.kind !== 'task')
    .map((item) => ({
      key: item.key,
      kind: item.kind,
      featureKey: item.kind === 'slice' ? (input.featureOf(item.key) ?? null) : null,
      days: daysInProgress(item, from, to),
      partial: item.partial === true,
    }))
    .filter((one) => one.days > 0)
    .sort((a, b) => b.days - a.days || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

  const total = counted.reduce((sum, one) => sum + one.days, 0);
  const share = (days: number): number | null => (total > 0 ? round((days / total) * 100) : null);

  const kinds = KINDS.flatMap((kind) => {
    const of = counted.filter((one) => one.kind === kind);
    return of.length === 0
      ? []
      : [
          {
            kind,
            items: of.length,
            days: round(of.reduce((s, o) => s + o.days, 0)),
            share: share(of.reduce((s, o) => s + o.days, 0)),
          },
        ];
  });

  const byFeature = new Map<string | null, { items: number; days: number }>();
  for (const one of counted) {
    const held = byFeature.get(one.featureKey) ?? { items: 0, days: 0 };
    byFeature.set(one.featureKey, { items: held.items + 1, days: held.days + one.days });
  }
  const features = [...byFeature]
    .sort(([ka, a], [kb, b]) => b.days - a.days || String(ka).localeCompare(String(kb)))
    .map(([featureKey, held]) => ({
      featureKey,
      items: held.items,
      days: round(held.days),
      share: share(held.days),
    }));

  const notes: string[] = [];
  const partial = counted.filter((one) => one.partial).length;
  if (partial > 0) {
    notes.push(
      `${partial} ${partial === 1 ? 'ticket' : 'tickets'} began before anything the tracker still has: ${partial === 1 ? 'its days are' : 'their days are'} counted from the earliest it knows, so may be short.`,
    );
  }
  const noFeature = counted.filter((one) => one.kind === 'slice' && one.featureKey === null).length;
  if (noFeature > 0) {
    notes.push(
      `${noFeature} ${noFeature === 1 ? 'slice has' : 'slices have'} no feature known here (it has none, or it is not among the slices read), and is listed under "no feature known".`,
    );
  }
  notes.push(
    'Defects are not split by type: the tracker\u2019s history does not say which type a defect is, so every defect is one kind here.',
  );
  if (total === 0)
    notes.unshift('n/a: nothing was in progress in this window, so there is nothing to share out.');

  return {
    from: day(input.from),
    to: day(input.to),
    totalDays: total > 0 ? round(total) : null,
    kinds,
    features: features.slice(0, MAX_CAPITALISATION_FEATURES),
    featuresMore: Math.max(0, features.length - MAX_CAPITALISATION_FEATURES),
    items: counted.slice(0, MAX_CAPITALISATION_ITEMS).map((one) => ({
      key: one.key,
      kind: one.kind,
      featureKey: one.featureKey,
      days: round(one.days),
      share: share(one.days),
    })),
    itemsMore: Math.max(0, counted.length - MAX_CAPITALISATION_ITEMS),
    notes: notes.slice(0, 8),
    advice: [
      'This says where the days in progress went. It does not say what may be capitalised: that is for the people who keep the books, with the rules they work to.',
      'It counts every day from Planning to In testing, blocked days included, and is a measure of the team\u2019s system: nothing here is by person.',
    ],
  };
}

/** The report as plain text, for the terminal and for a download. Titles are never in it, so no ticket text can be. */
export function capitalisationText(report: Capitalisation): string[] {
  const lines = [`Where the days in progress went, ${report.from} to ${report.to}`, ''];
  if (report.totalDays === null)
    return [...lines, ...report.notes.filter((n) => n.startsWith('n/a')), '', ...report.advice];
  lines.push(`${report.totalDays} days in progress in all.`, '', 'By kind of work');
  for (const one of report.kinds)
    lines.push(
      `- ${one.kind}: ${one.days} days, ${one.share}% (${one.items} ${one.items === 1 ? 'item' : 'items'})`,
    );
  lines.push('', 'By feature');
  for (const one of report.features) {
    lines.push(
      `- ${one.featureKey ?? 'no feature known'}: ${one.days} days, ${one.share}% (${one.items} ${one.items === 1 ? 'item' : 'items'})`,
    );
  }
  if (report.featuresMore > 0) lines.push(`- and ${report.featuresMore} more features`);
  lines.push('', 'By slice');
  for (const one of report.items) {
    lines.push(
      `- ${one.key} (${one.kind}${one.featureKey ? `, ${one.featureKey}` : ''}): ${one.days} days, ${one.share}%`,
    );
  }
  if (report.itemsMore > 0) lines.push(`- and ${report.itemsMore} more, with fewer days each`);
  return [...lines, '', ...report.notes, '', ...report.advice];
}
