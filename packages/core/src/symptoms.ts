import { z } from 'zod';

/**
 * "Symptoms seen in your data": the book's habit of diagnosing before changing anything (chapter
 * 25) asks what hurts first. This is the part of that list the tracker's own data can show, made
 * without a model, read-only, and never about a person. Every row points to a chapter of the book,
 * and says "n/a" where the data cannot tell. A row is a place to start a conversation, not a
 * verdict: the team confirms what it sees.
 *
 * Symptoms that no data here can show are left out, and docs/board.md names them: tasks assigned
 * from outside the team, late nights before every release, and every question waiting for someone
 * not in the room. Pure, so that a browser can load it.
 */

export const SYMPTOM_IDS = [
  'over-limit',
  'no-examples',
  'ageing',
  'defects-no-team',
  'unplanned-rising',
  'learn-undecided',
] as const;

/** The chapter each row points to: the board (16), Specify (8), unplanned work (23), Learn (15). */
export const SYMPTOM_ROWS: ReadonlyArray<{
  id: (typeof SYMPTOM_IDS)[number];
  label: string;
  chapter: number;
}> = [
  { id: 'over-limit', label: 'Work over its limit', chapter: 16 },
  { id: 'no-examples', label: 'Slices in Planning with no examples', chapter: 8 },
  { id: 'ageing', label: 'Work that has stopped moving', chapter: 16 },
  { id: 'defects-no-team', label: 'Defects with no team', chapter: 23 },
  { id: 'unplanned-rising', label: 'Unplanned work rising', chapter: 23 },
  { id: 'learn-undecided', label: 'Released with no Learn decision', chapter: 15 },
];

export const SymptomSchema = z.strictObject({
  id: z.enum(SYMPTOM_IDS),
  label: z.string().max(100),
  chapter: z.number().int().min(1).max(40),
  state: z.enum(['seen', 'not seen', 'n/a']),
  says: z.string().max(300),
});
export type Symptom = z.infer<typeof SymptomSchema>;

export const SymptomsSchema = z.strictObject({
  rows: z.array(SymptomSchema).max(SYMPTOM_IDS.length),
  /** Always said with the list: these are places to look, and the team confirms them. */
  note: z.string().max(300),
});
export type Symptoms = z.infer<typeof SymptomsSchema>;

export const SYMPTOMS_NOTE =
  'These are what the numbers show, not a diagnosis. Look at them together with the team and see whether it recognises them.';

export interface SymptomsInput {
  /** The team columns over their limit. Null: not known. */
  columnsOver: number | null;
  /** Slices in Planning with no example. Null: not known. */
  noExamplesAtPlanning: number | null;
  /** Slices not moved for longer than `board.staleAfterDays`. Null: not known. */
  ageing: number | null;
  /** Defects no team owns. Null where the tracker reads no defects or cannot say who owns one. */
  defectsWithNoTeam: number | null;
  /** The trend of defects raised, from the reporting history. 'n/a' where it was not read. */
  unplanned: 'rising' | 'steady' | 'falling' | 'n/a';
  /** Released slices past their review date with no decision. Null where Learn is off or unread. */
  learnUndecided: number | null;
}

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function symptomsSeen(input: SymptomsInput): Symptom[] {
  const counted = (
    id: (typeof SYMPTOM_IDS)[number],
    value: number | null,
    says: (n: number) => string,
    why: string,
  ): Symptom => {
    const row = SYMPTOM_ROWS.find((one) => one.id === id) as (typeof SYMPTOM_ROWS)[number];
    if (value === null) return { ...row, state: 'n/a', says: `n/a: ${why}` };
    return value > 0
      ? { ...row, state: 'seen', says: says(value) }
      : { ...row, state: 'not seen', says: 'None now.' };
  };
  const unplannedRow = SYMPTOM_ROWS.find(
    (one) => one.id === 'unplanned-rising',
  ) as (typeof SYMPTOM_ROWS)[number];
  return [
    counted(
      'over-limit',
      input.columnsOver,
      (n) =>
        `${count(n, 'column is', 'columns are')} over their limit.`.replace(
          '1 column is over their',
          '1 column is over its',
        ),
      'the board could not be read.',
    ),
    counted(
      'no-examples',
      input.noExamplesAtPlanning,
      (n) => `${count(n, 'slice is', 'slices are')} in Planning with no examples.`,
      'the slices could not be read.',
    ),
    counted(
      'ageing',
      input.ageing,
      (n) => `${count(n, 'slice has', 'slices have')} not moved for longer than the days agreed.`,
      'the slices could not be read.',
    ),
    counted(
      'defects-no-team',
      input.defectsWithNoTeam,
      (n) => `${count(n, 'defect has', 'defects have')} no team.`,
      'this tracker reads no defects, or cannot say who owns one.',
    ),
    input.unplanned === 'n/a'
      ? {
          ...unplannedRow,
          state: 'n/a',
          says: 'n/a: the history is not read (the Reporting module is off) or could not be.',
        }
      : input.unplanned === 'rising'
        ? {
            ...unplannedRow,
            state: 'seen',
            says: 'Defects raised each week are rising, the four latest weeks against the four before.',
          }
        : { ...unplannedRow, state: 'not seen', says: `Defects raised are ${input.unplanned}.` },
    counted(
      'learn-undecided',
      input.learnUndecided,
      (n) =>
        `${count(n, 'released slice is', 'released slices are')} past their review date with no decision.`.replace(
          '1 released slice is past their',
          '1 released slice is past its',
        ),
      'proof and release is off, or the notes could not be read.',
    ),
  ];
}
