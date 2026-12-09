import { isNotStarted, type Stage, sliceStage, stageIndex } from '@rangefinder-dev/core';
import { z } from 'zod';

/**
 * The stages a label may say when the workflow has no status for them: the book's upstream stages
 * before delivery (proposed, selected, sliced, committed), and closed. No other stage can be named here, so a label can never put work in
 * delivery or take it out.
 */
export const LABEL_STAGES = ['proposed', 'being-sliced', 'sliced', 'committed', 'closed'] as const;
export type LabelStage = (typeof LABEL_STAGES)[number];

/** One Jira label, bounded as every other label setting is. A Jira label cannot hold a space. */
const LabelSchema = z
  .string()
  .regex(
    /^[^\s\u0000-\u001f\u007f-\u009f]{1,255}$/,
    'must be one Jira label: 1 to 255 characters, no spaces',
  );

/**
 * One label for two stages would make the stage an accident of the order they are read in. Each
 * clash is reported on the later stage, naming the earlier one; `written` gives each stage's name
 * as the person wrote it.
 */
function sameLabelTwice(
  setting: Partial<Record<LabelStage, string>>,
  ctx: z.RefinementCtx,
  written: (stage: LabelStage) => string = (stage) => stage,
): boolean {
  const owner = new Map<string, LabelStage>();
  let clashed = false;
  for (const stage of LABEL_STAGES) {
    const label = setting[stage]?.toLowerCase();
    if (label === undefined) continue;
    const other = owner.get(label);
    if (other === undefined) owner.set(label, stage);
    else {
      clashed = true;
      ctx.addIssue({
        code: 'custom',
        path: [written(stage)],
        message: `the same label is also given for ${written(other)}: a label names one stage (labels ignore letter case)`,
      });
    }
  }
  return clashed;
}

/** `tracker.stageLabels` as it is held: a label name for any of the stages a label may say. */
export const StageLabelsSchema = z
  .strictObject({
    proposed: LabelSchema.optional(),
    'being-sliced': LabelSchema.optional(),
    sliced: LabelSchema.optional(),
    committed: LabelSchema.optional(),
    closed: LabelSchema.optional(),
  })
  .superRefine((setting, ctx) => {
    sameLabelTwice(setting, ctx);
  });
export type StageLabels = z.infer<typeof StageLabelsSchema>;

/**
 * `tracker.stageLabels` as a person may write it, in a config file or in a value kept by the app:
 * the stage the book now calls "selected" is written `selected`. `being-shaped` and `being-sliced`,
 * the spellings from before the renames, still read, and the setting is held as `being-sliced`.
 * What is wrong with it is said in the spelling the person wrote.
 */
export const StageLabelsFileSchema = z
  .strictObject({
    proposed: LabelSchema.optional(),
    selected: LabelSchema.optional(),
    'being-shaped': LabelSchema.optional(),
    'being-sliced': LabelSchema.optional(),
    sliced: LabelSchema.optional(),
    committed: LabelSchema.optional(),
    closed: LabelSchema.optional(),
  })
  .transform(({ selected, 'being-shaped': shaped, ...rest }, ctx): StageLabels => {
    const spellings = [
      ['selected', selected],
      ['being-shaped', shaped],
      ['being-sliced', rest['being-sliced']],
    ] as const;
    const given = spellings.filter(([, label]) => label !== undefined);
    const [first, second] = given;
    if (first && second) {
      ctx.addIssue({
        code: 'custom',
        path: [first[0] === 'selected' || first[0] === 'being-shaped' ? first[0] : second[0]],
        message:
          first[0] === 'being-shaped' && second[0] === 'being-sliced'
            ? 'is the same stage as being-sliced, the spelling from before the rename: give one of them'
            : `is the same stage as ${second[0]}: give one of them`,
      });
      return z.NEVER;
    }
    const spelling = first?.[0] ?? 'being-sliced';
    const label = first?.[1];
    if (label === undefined) return sameLabelTwice(rest, ctx) ? z.NEVER : rest;
    // In the place the stage has in every list, so that nothing downstream sees a new order.
    const { proposed, ...after } = rest;
    const held = { ...(proposed === undefined ? {} : { proposed }), 'being-sliced': label, ...after };
    const clashed = sameLabelTwice(held, ctx, (stage) => (stage === 'being-sliced' ? spelling : stage));
    return clashed ? z.NEVER : held;
  });

/**
 * The stage of a slice once its labels have had their say, and what the status gives, read as a
 * slice's: see `refineSliceStage`. A label only refines what the status gives, and only in two cases:
 *
 * - a status that means not started (backlog, proposed, selected, sliced, committed) takes the
 *   furthest-along of those stages named by the status or by a label;
 * - a status that means released, with the closed label, is closed.
 *
 * Nothing else: a label never moves work that is at specifying or beyond (other than released to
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
  for (const named of ['proposed', 'being-sliced', 'sliced', 'committed'] as const) {
    if (says(named) && stageIndex(named) > stageIndex(furthest)) furthest = named;
  }
  return furthest;
}

/** Whether a stage can be reached through the labels configured, for a check to say. */
export function stagesByLabel(setting: StageLabels | undefined): LabelStage[] {
  return LABEL_STAGES.filter((stage) => setting?.[stage] !== undefined);
}

/**
 * The stage of a slice (a story, or a feature) from the stage its status is mapped to and its labels.
 * What the status gives is read as a slice's first: a status that a site, or a config written before
 * the book's new status line, maps to Ready, In review or Handover stands for planning, in build or
 * in testing, because those three are a task's stages now (see `sliceStage`). Then the labels refine
 * it as `refineStage` says. Never for a task or a defect: they keep all three.
 */
export function refineSliceStage(stage: Stage, labels: unknown, setting: StageLabels | undefined): Stage {
  return refineStage(sliceStage(stage), labels, setting);
}
