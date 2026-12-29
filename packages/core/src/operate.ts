import { z } from 'zod';

/**
 * Operate (the book's chapter 13): a slice is not finished when it is released. What is here is
 * recorded by people or read from the tracker and source control Rangefinder already reads. It
 * has no access to logs, measures or alerting, and what it cannot see it says.
 *
 * Schemas, types and pure rules only, so a browser can load this.
 */

/** How far back "what changed recently" looks: the first question when something goes wrong. */
export const CHANGE_WINDOWS = ['24h', '3d', '7d'] as const;
export const ChangeWindowSchema = z.enum(CHANGE_WINDOWS);
export type ChangeWindow = z.infer<typeof ChangeWindowSchema>;
const WINDOW_HOURS: Record<ChangeWindow, number> = { '24h': 24, '3d': 72, '7d': 168 };
export const CHANGE_WINDOW_WORDS: Record<ChangeWindow, string> = {
  '24h': 'the last 24 hours',
  '3d': 'the last 3 days',
  '7d': 'the last 7 days',
};
export const changeWindowDays = (window: ChangeWindow): number => Math.ceil(WINDOW_HOURS[window] / 24);
export function changeWindowStart(window: ChangeWindow, now: Date): Date {
  return new Date(now.getTime() - WINDOW_HOURS[window] * 60 * 60 * 1000);
}

/** The most lines one answer lists. More are counted and said, never dropped silently. */
export const MAX_CHANGE_LINES = 200;
export const MAX_CHANGE_TEXT = 300;

export const CHANGE_KINDS = [
  'merge',
  'release',
  'flag-step',
  'flag-change',
  'released',
  'deployment',
] as const;
export const CHANGE_KIND_WORDS: Record<(typeof CHANGE_KINDS)[number], string> = {
  merge: 'Merge',
  release: 'Release',
  'flag-step': 'Flag step',
  'flag-change': 'Flag change',
  released: 'Moved to Released',
  deployment: 'Deployment',
};

/**
 * One thing that changed: when, what, and the slice or feature it is about in plain words, with
 * a link out. Strict, and with no field for a person: this is a list of changes, never of people.
 */
export const ChangeLineSchema = z.strictObject({
  at: z.iso.datetime(),
  /** True when only the day is known (a release's date in the tracker): the time is not shown. */
  dayOnly: z.literal(true).optional(),
  /**
   * That day, as the tracker says it: the site's own local day, shown as a date and never as a
   * time. `at` then only places the line in the list. Present exactly when `dayOnly` is.
   */
  day: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  kind: z.enum(CHANGE_KINDS),
  what: z.string().min(1).max(MAX_CHANGE_TEXT),
  /** The slice or feature, in plain words. Null when the change is about none that is known. */
  about: z.string().min(1).max(MAX_CHANGE_TEXT).nullable(),
  /** Where to read more: an https address, or a page of Rangefinder's own (a path). Null when there is none. */
  url: z.string().max(2000).nullable(),
});
export type ChangeLine = z.infer<typeof ChangeLineSchema>;

/** What no reading here can see, said on the page every time. */
export const CHANGES_CANNOT_SEE = [
  'Deployments: Rangefinder is told of none, so a deployment that changed nothing in the tracker or in source control is not here.',
  'Configuration changed outside these systems: a setting changed by hand, a feature flag switched in a flag service, infrastructure, a secret, a database changed directly.',
  'Merges that mention no slice or task of the board: a merge is found by the ticket key it names.',
] as const;

/**
 * What no reading here can see, where a source of deployments or a flag service is connected. With
 * deployments, the first line is about what that source does not report. With a flag service, the
 * flag line no longer names a flag service as unseen, and says what is seen of it instead: a flag
 * switched in the service is listed only for a flag that has a name on a slice here, and only as a
 * time, a kind and an environment: never who, and never in place of what people recorded.
 */
export function changesCannotSee(
  deploymentsFrom: string | null,
  flagService: string | null = null,
): string[] {
  const lines: string[] = [...CHANGES_CANNOT_SEE];
  if (deploymentsFrom !== null) {
    lines[0] = `Deployments: only those reported by ${deploymentsFrom}, to the environments named as production. A deployment made by a tool that does not report there, or to an environment not named as production, is not here.`;
  }
  if (flagService !== null) {
    lines[1] = `Configuration changed outside these systems: a setting changed by hand, infrastructure, a secret, a database changed directly. A flag switched in ${flagService} is listed only for a flag named on a slice here, and only the most lately changed slices are asked about.`;
  }
  return lines;
}

export const ChangesResponseSchema = z.strictObject({
  team: z.string().max(200).nullable(),
  window: ChangeWindowSchema,
  since: z.iso.datetime(),
  generatedAt: z.iso.datetime(),
  /**
   * When the oldest reading this answer rests on was made. The tracker holds its history of
   * status changes for a few minutes, so a move to Released may be that much behind.
   */
  oldestReadingAt: z.iso.datetime(),
  /** How many minutes the tracker may hold its history. Null when it holds none: every kind is then read for each answer. */
  historyHeldMinutes: z.number().int().min(1).max(600).nullable(),
  /** Newest first. */
  lines: z.array(ChangeLineSchema).max(MAX_CHANGE_LINES),
  /** How many older changes there are than are listed. */
  notShown: z.number().int().min(0),
  cannotSee: z.array(z.string().max(600)).max(10),
  /** What made this reading less than whole, in plain sentences: a source not connected, a bound reached. */
  notes: z.array(z.string().max(600)).max(20),
});
export type ChangesResponse = z.infer<typeof ChangesResponseSchema>;

const ORDER: Record<ChangeLine['kind'], number> = {
  merge: 0,
  release: 1,
  'flag-step': 2,
  'flag-change': 3,
  released: 4,
  deployment: 5,
};

/** The lines inside the window, newest first, at most the number one answer lists, and how many are not shown. */
export function orderChanges(
  lines: readonly ChangeLine[],
  period: { since: Date; until: Date },
): { lines: ChangeLine[]; notShown: number } {
  const within = lines
    .filter((one) => {
      const at = Date.parse(one.at);
      return Number.isFinite(at) && at >= period.since.getTime() && at <= period.until.getTime();
    })
    .map((one, place) => ({ one, place }))
    .sort(
      (a, b) =>
        Date.parse(b.one.at) - Date.parse(a.one.at) ||
        ORDER[a.one.kind] - ORDER[b.one.kind] ||
        // Two days placed at one moment (both held at the window's edge): the later day first.
        (b.one.day ?? '').localeCompare(a.one.day ?? '') ||
        a.place - b.place,
    )
    .map(({ one }) => one);
  return {
    lines: within.slice(0, MAX_CHANGE_LINES),
    notShown: Math.max(0, within.length - MAX_CHANGE_LINES),
  };
}

/** Text from a tracker or a repo as it may stand in Markdown: one line, with what Markdown would read as markup escaped. */
export function markdownText(text: string): string {
  return text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ')
    .trim()
    .replace(/([\\`*_{}[\]()!|<>~])/g, '\\$1');
}
const minute = (at: string): string => `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;
const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);

/** The list as Markdown, to paste into an incident channel: the same lines, the same order, nothing added. */
export function changesMarkdown(changes: ChangesResponse): string {
  const out = [
    `# What changed recently: ${CHANGE_WINDOW_WORDS[changes.window]}${changes.team ? `, ${markdownText(changes.team)}` : ''}`,
    '',
    `From ${minute(changes.since)} to ${minute(changes.generatedAt)}. Newest first.`,
    '',
  ];
  if (changes.lines.length === 0) out.push('Nothing was found in this window.');
  for (const line of changes.lines) {
    const link = line.url?.startsWith('https://') ? ` <${line.url.replace(/[<>\s]/g, '')}>` : '';
    out.push(
      `- ${line.dayOnly ? (line.day ?? line.at.slice(0, 10)) : minute(line.at)}: ${sentence(markdownText(line.what))}${
        line.about ? ` ${sentence(markdownText(line.about))}` : ''
      }${link}`,
    );
  }
  if (changes.notShown > 0) {
    out.push('', `${changes.notShown} older change${changes.notShown === 1 ? ' is' : 's are'} not shown.`);
  }
  if (changes.notes.length > 0)
    out.push('', 'Notes:', ...changes.notes.map((note) => `- ${markdownText(note)}`));
  out.push('', 'What this cannot see:', ...changes.cannotSee.map((one) => `- ${markdownText(one)}`), '');
  return out.join('\n');
}
