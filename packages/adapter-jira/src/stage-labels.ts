import { isNotStarted, type Stage, stageIndex } from '@rangefinder-dev/core';
import { z } from 'zod';

/**
 * The stages a label may say when the workflow has no status for them: the book's upstream stages
 * before delivery, and closed. No other stage can be named here, so a label can never put work in
 * delivery or take it out.
 */
export const LABEL_STAGES = ['proposed', 'being-sliced', 'committed', 'closed'] as const;
export type LabelStage = (typeof LABEL_STAGES)[number];

/** One Jira label, bounded as every other label setting is. A Jira label cannot hold a space. */
const LabelSchema = z
  .string()
  .regex(
    /^[^\s\u0000-\u001f\u007f-\u009f]{1,255}$/,
    'must be one Jira label: 1 to 255 characters, no spaces',
  );

/** `tracker.stageLabels`: a label name for any of the stages a label may say. */
export const StageLabelsSchema = z
  .strictObject({
    proposed: LabelSchema.optional(),
    'being-sliced': LabelSchema.optional(),
    committed: LabelSchema.optional(),
    closed: LabelSchema.optional(),
  })
  .superRefine((setting, ctx) => {
    // One label for two stages would make the stage an accident of the order they are read in.
    const owner = new Map<string, LabelStage>();
    for (const stage of LABEL_STAGES) {
      const label = setting[stage]?.toLowerCase();
      if (label === undefined) continue;
      const other = owner.get(label);
      if (other === undefined) owner.set(label, stage);
      else {
        ctx.addIssue({
          code: 'custom',
          path: [stage],
          message: `the same label is also given for ${other}: a label names one stage (labels ignore letter case)`,
        });
      }
    }
  });
export type StageLabels = z.infer<typeof StageLabelsSchema>;

/**
 * The stage of a slice once its labels have had their say. A label only refines what the status
 * gives, and only in two cases:
 *
 * - a status that means not started (backlog, proposed, being sliced, committed) takes the
 *   furthest-along of those stages named by the status or by a label;
 * - a status that means released, with the closed label, is closed.
 *
 * Nothing else: a label never moves work that is at ready or beyond (other than released to
 * closed), and never moves anything backwards. Labels are compared without regard to letter case,
 * as Jira's own search compares them. `labels` is whatever Jira sent: anything that is not a list
 * of strings says nothing.
 */
export function refineStage(stage: Stage, labels: unknown, setting: StageLabels | undefined): Stage {
  if (setting === undefined || !Array.isArray(labels)) return stage;
  const carried = new Set<string>();
  for (const label of labels) if (typeof label === 'string') carried.add(label.toLowerCase());
  const says = (named: LabelStage): boolean => {
    const label = setting[named];
    return label !== undefined && carried.has(label.toLowerCase());
  };
  if (stage === 'released') return says('closed') ? 'closed' : stage;
  if (!isNotStarted(stage)) return stage;
  let furthest = stage;
  for (const named of ['proposed', 'being-sliced', 'committed'] as const) {
    if (says(named) && stageIndex(named) > stageIndex(furthest)) furthest = named;
  }
  return furthest;
}

/** Whether a stage can be reached through the labels configured, for a check to say. */
export function stagesByLabel(setting: StageLabels | undefined): LabelStage[] {
  return LABEL_STAGES.filter((stage) => setting?.[stage] !== undefined);
}
