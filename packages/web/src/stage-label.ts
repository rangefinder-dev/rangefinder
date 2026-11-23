import type { Stage } from '@rangefinder-dev/core/model';

const LABELS: Record<Stage, string> = {
  backlog: 'Backlog',
  ready: 'Ready',
  'in-build': 'In build',
  'in-review': 'In review',
  handover: 'Handover',
  'in-testing': 'In testing',
  'ready-for-release': 'Ready for release',
  'in-release-testing': 'In release testing',
  released: 'Released',
};

export function stageLabel(stage: Stage): string {
  return LABELS[stage];
}
