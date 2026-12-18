import type { Stage } from '@rangefinder-dev/core/model';

const LABELS: Record<Stage, string> = {
  backlog: 'Backlog',
  proposed: 'Proposed',
  'being-sliced': 'Selected',
  sliced: 'Sliced',
  committed: 'Committed',
  shaping: 'Shaping',
  specifying: 'Specifying',
  planning: 'Planning',
  // The column that Ready was is Planning: a task or a defect at Ready is shown there.
  ready: 'Planning',
  'in-build': 'In build',
  'in-review': 'In review',
  handover: 'Handover',
  'in-testing': 'In testing',
  proved: 'Proved',
  deployed: 'Deployed',
  released: 'Released',
  closed: 'Closed',
};

export function stageLabel(stage: Stage): string {
  return LABELS[stage];
}
