import { z } from 'zod';
import type { Classification } from './classify.js';
import { MAX_PATH_CHARS } from './diff.js';

/**
 * The pre-scan as a person sees it before opening a review: by rule, from the diff alone, with no
 * model, so the same diff always gives the same answer. It counts what the change touches (public
 * contracts, production flows, tests, guards removed, shortcuts left in, scope), lists the files
 * behind the counts, and says where to look first. It points; it never decides.
 *
 * Kept in the review's record so the review screen shows it as the summary comment does.
 */

export const MAX_PRESCAN_FILES = 10;
export const MAX_PRESCAN_LOOK = 10;
const MAX_LOOK_CHARS = 400;

export const PRESCAN_ROW_IDS = [
  'contracts',
  'flows',
  'tests',
  'untested',
  'guards-removed',
  'unmentioned',
  'shortcuts',
  'out-of-scope',
] as const;

const NamedFiles = z
  .strictObject({
    files: z.array(z.string().min(1).max(MAX_PATH_CHARS)).max(MAX_PRESCAN_FILES),
    /** How many more there are than are listed. */
    more: z.number().int().min(0),
  })
  .optional();

export const PreScanSchema = z.strictObject({
  rows: z
    .array(
      z.strictObject({
        id: z.enum(PRESCAN_ROW_IDS),
        label: z.string().min(1).max(200),
        count: z.number().int().min(0),
      }),
    )
    .max(PRESCAN_ROW_IDS.length),
  size: z.strictObject({
    files: z.number().int().min(0),
    changedLines: z.number().int().min(0),
    large: z.boolean(),
  }),
  /** Short prompts, in the order the rules found them: where to look first, and why. */
  lookFirst: z.array(z.string().min(1).max(MAX_LOOK_CHARS)).max(MAX_PRESCAN_LOOK),
  lookFirstMore: z.number().int().min(0),
  contracts: NamedFiles,
  flows: NamedFiles,
  untested: NamedFiles,
});
export type PreScan = z.infer<typeof PreScanSchema>;

const listed = (all: readonly string[]): { files: string[]; more: number } | undefined =>
  all.length === 0
    ? undefined
    : { files: all.slice(0, MAX_PRESCAN_FILES), more: Math.max(0, all.length - MAX_PRESCAN_FILES) };

/** The pre-scan of a classified change. Pure and deterministic. */
export function preScanOf(c: Classification): PreScan {
  const s = c.attentionSignals;
  const flowFiles = c.flows.flatMap((flow) => flow.files);
  const rows: PreScan['rows'] = [
    { id: 'contracts', label: 'Public contract or schema files changed', count: c.contracts.length },
    { id: 'flows', label: 'Production flow files changed', count: flowFiles.length },
    { id: 'tests', label: 'Test files in the behavioural matrix', count: c.testMatrix.length },
    {
      id: 'untested',
      label: 'Source files changed with no changed test of the same name',
      count: c.untestedSources.length,
    },
    { id: 'guards-removed', label: 'Guards removed', count: s.removedGuards.length },
    {
      id: 'unmentioned',
      label: 'High-risk changes the description does not mention',
      count: s.stealthChanges.length,
    },
    { id: 'shortcuts', label: 'Shortcuts left in with no limit or trigger', count: s.shortcuts.length },
    {
      id: 'out-of-scope',
      label: "Files changed against the description's out-of-scope list",
      count: s.specAlignment.negativeSpaceViolations.length,
    },
  ];
  const look = s.humanFocusPrompts.map((p) => p.replace(/\s+/g, ' ').trim().slice(0, MAX_LOOK_CHARS));
  const named = {
    contracts: listed(c.contracts.map((entry) => entry.path)),
    flows: listed(flowFiles),
    untested: listed(c.untestedSources),
  };
  return {
    rows,
    size: { files: c.size.files, changedLines: c.size.changedLines, large: c.size.large },
    lookFirst: look.filter((p) => p !== '').slice(0, MAX_PRESCAN_LOOK),
    lookFirstMore: Math.max(0, look.length - MAX_PRESCAN_LOOK),
    ...(named.contracts ? { contracts: named.contracts } : {}),
    ...(named.flows ? { flows: named.flows } : {}),
    ...(named.untested ? { untested: named.untested } : {}),
  };
}
