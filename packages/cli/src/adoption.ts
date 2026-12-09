/**
 * The adoption section of `rangefinder check`: whether the setup carries what the book's practices
 * lean on. Every item is advice. None is a problem, none stops anything, and each that is not met
 * says what to change. Pure: `check.ts` gathers the facts and this words them. Nothing here is
 * about a person; the counts are of tickets and of teams.
 */

export type AdoptionState = 'ok' | 'to-fix' | 'unknown';

export interface AdoptionItem {
  id: 'done-category' | 'owning-team' | 'dark-marker' | 'build-signal' | 'column-limits' | 'tester';
  state: AdoptionState;
  line: string;
  /** What to change; null where nothing needs to be. */
  fix: string | null;
}

export interface AdoptionInput {
  /** The tracker's statuses that the file maps to the last team stage (Proved). Null: this tracker has no status map. */
  provedStatuses: readonly string[] | null;
  /** Jira's category per status name. Null: the tracker cannot say. */
  categories: ReadonlyMap<string, string> | null;
  /** The slices read, for the share with no owning team. Null: they could not be read. */
  slices: ReadonlyArray<{ owningTeam?: string | null | undefined }> | null;
  /** True when the check read one team's slices only (a default team is set): the share with no team cannot be told from them. */
  oneTeam?: boolean;
  /** The label that marks work merged and dark, where configured. */
  darkMarker: string | null;
  /** Whether source control can say how the main line's build went. */
  buildSignal: 'configured' | 'not' | 'unknown';
  /** The team columns with no limit of the team's own. */
  unsetLimits: readonly string[];
  /** Teams with no tester named, only where the tracker states testers; null where it does not. */
  testersMissing: readonly string[] | null;
}

const COLUMN_WORDS: Record<string, string> = {
  ready: 'Planning',
  'in-build': 'In build',
  'in-review': 'In review',
  handover: 'Handover',
  'in-testing': 'In testing',
};

const list = (names: readonly string[]): string =>
  names.length <= 3 ? names.join(', ') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`;

export function adoptionItems(input: AdoptionInput): AdoptionItem[] {
  const items: AdoptionItem[] = [];

  if (input.provedStatuses !== null && input.provedStatuses.length === 0) {
    items.push({
      id: 'done-category',
      state: 'to-fix',
      line: 'No tracker status is mapped to Proved, the last stage the team owns.',
      fix: "Map the status where the tester has proved a slice to proved in tracker.statusMap (docs/jira-setup.md), and put that status in Jira's done category.",
    });
  } else if (input.provedStatuses === null || input.categories === null) {
    items.push({
      id: 'done-category',
      state: 'unknown',
      line: "Whether the status for Proved is in Jira's done category could not be told: this tracker does not say.",
      fix: null,
    });
  } else {
    const proved = input.provedStatuses;
    const off = proved.filter((name) => input.categories?.get(name) !== 'done');
    items.push(
      off.length === 0
        ? {
            id: 'done-category',
            state: 'ok',
            line: `The last team stage (Proved) maps to ${list(proved)}, which Jira puts in its done category.`,
            fix: null,
          }
        : {
            id: 'done-category',
            state: 'to-fix',
            line: `The last team stage (Proved) maps to ${list(off)}, which Jira does not put in its done category, so Jira's own reports count the work as still open.`,
            fix: "Move that status into Jira's done category in the workflow settings.",
          },
    );
  }

  if (input.slices === null || input.slices.length === 0) {
    items.push({
      id: 'owning-team',
      state: 'unknown',
      line: input.oneTeam
        ? "The share of tickets with no owning-team value could not be told: a default team is set, so only that team's slices were read, and each of them has a team."
        : 'The share of tickets with no owning-team value could not be told: no slices were read.',
      fix: null,
    });
  } else {
    const none = input.slices.filter((slice) => !slice.owningTeam).length;
    const total = input.slices.length;
    items.push(
      none === 0
        ? {
            id: 'owning-team',
            state: 'ok',
            line: `Every one of ${total} slices read has an owning team.`,
            fix: null,
          }
        : {
            id: 'owning-team',
            state: 'to-fix',
            line: `${none} of ${total} slices read (${Math.round((none / total) * 100)}%) have no owning-team value, so no team's board shows them.`,
            fix: 'Set the owning-team field on those tickets, or make it required where they are raised (tracker.owningTeamField).',
          },
    );
  }

  items.push(
    input.darkMarker !== null
      ? {
          id: 'dark-marker',
          state: 'ok',
          line: `Work that is merged and not yet on is marked with the label ${input.darkMarker}.`,
          fix: null,
        }
      : {
          id: 'dark-marker',
          state: 'to-fix',
          line: 'No dark marker is configured, so work that is merged and not yet switched on cannot be told from work not yet done.',
          fix: 'Switch the release module on and name the label in release.darkLabel (docs/release.md).',
        },
  );

  items.push(
    input.buildSignal === 'configured'
      ? {
          id: 'build-signal',
          state: 'ok',
          line: 'Source control is configured with an adapter that can read the main line build. Whether the host reports checks on it is not known here.',
          fix: null,
        }
      : input.buildSignal === 'unknown'
        ? {
            id: 'build-signal',
            state: 'unknown',
            line: 'Whether a build signal is configured could not be told: source control could not be built.',
            fix: null,
          }
        : {
            id: 'build-signal',
            state: 'to-fix',
            line: 'No build signal is configured, so a red main line is not pointed out on the board.',
            fix: 'Configure sourceControl for a host that reports check runs (docs/github.md).',
          },
  );

  items.push(
    input.unsetLimits.length === 0
      ? {
          id: 'column-limits',
          state: 'ok',
          line: 'Every team column has a limit.',
          fix: null,
        }
      : {
          id: 'column-limits',
          state: 'to-fix',
          line: `No limit of the team's own is set for ${list(input.unsetLimits.map((column) => COLUMN_WORDS[column] ?? column))}.`,
          fix: 'Set board.limits for each team column (docs/board.md); a column with none is never over its limit.',
        },
  );

  // Only where the tracker states testers: nothing here guesses a tester from who moved a ticket.
  if (input.testersMissing !== null) {
    items.push(
      input.testersMissing.length === 0
        ? { id: 'tester', state: 'ok', line: 'Every team has a tester named.', fix: null }
        : {
            id: 'tester',
            state: 'to-fix',
            line: `No tester is named for ${list(input.testersMissing)}.`,
            fix: 'Name a tester for each team where the tracker keeps one.',
          },
    );
  }
  return items;
}

/** The lines of the section: each item once, and its fix on the line after where there is one. */
export function adoptionLines(items: readonly AdoptionItem[]): string[] {
  return items.flatMap((item) => [
    `${item.state === 'ok' ? 'In place' : item.state === 'unknown' ? 'Not known' : 'Not yet'}: ${item.line}`,
    ...(item.fix === null ? [] : [`To fix: ${item.fix}`]),
  ]);
}
