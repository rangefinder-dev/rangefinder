import type {
  BoardCard,
  BoardColumnsResponse,
  BoardDefect,
  BoardTask,
  ReleaseDefect,
  ReleaseResponse,
  ReleaseSlice,
  Stage,
} from '@rangefinder-dev/core/model';

export const claim = { key: 'CLAIM', title: 'Make a claim', url: 'https://tracker.example/browse/CLAIM' };
export const quote = { key: 'QUOTE', title: 'Get a quote and buy', url: null };

export function card(key: string, stage: Stage, over: Partial<BoardCard> = {}): BoardCard {
  return {
    key,
    title: `Slice ${key}`,
    stage,
    url: null,
    featureKey: 'CLAIM',
    feature: claim,
    progress: { total: 4, teamDone: 1 },
    blockers: [],
    blockerCount: 0,
    staleDays: null,
    tasks: [],
    tasksMore: 0,
    ...over,
  };
}

export function boardTask(key: string, stage: Stage, over: Partial<BoardTask> = {}): BoardTask {
  return { key, title: `Task ${key}`, stage, repo: null, url: null, blockers: [], blockerCount: 0, ...over };
}

export function defect(key: string, stage: Stage, over: Partial<BoardDefect> = {}): BoardDefect {
  return {
    key,
    title: `Defect ${key}`,
    stage,
    url: null,
    priority: 'Medium',
    urgent: false,
    owningTeam: 'claims',
    featureKey: null,
    blockers: [],
    blockerCount: 0,
    staleDays: null,
    ...over,
  };
}

/** A board with something in every state the page has words for. */
export const boardColumns = (): BoardColumnsResponse => ({
  asOf: '2026-11-23T00:00:00.000Z',
  countBy: 'task',
  staleAfterDays: 3,
  columns: [
    {
      stage: 'backlog',
      count: 0,
      defects: 0,
      defectsNotCounted: 0,
      defectsUrgent: 0,
      limit: null,
      state: 'under',
    },
    {
      stage: 'specifying',
      count: 0,
      defects: 0,
      defectsNotCounted: 0,
      defectsUrgent: 0,
      limit: null,
      state: 'under',
    },
    {
      stage: 'ready',
      count: 2,
      defects: 0,
      defectsNotCounted: 0,
      defectsUrgent: 0,
      limit: 6,
      state: 'under',
    },
    {
      stage: 'in-build',
      count: 5,
      defects: 0,
      defectsNotCounted: 0,
      defectsUrgent: 0,
      limit: 4,
      state: 'over',
    },
    {
      stage: 'in-review',
      count: 1,
      defects: 0,
      defectsNotCounted: 0,
      defectsUrgent: 0,
      limit: null,
      state: 'under',
    },
    {
      stage: 'handover',
      count: 0,
      defects: 0,
      defectsNotCounted: 0,
      defectsUrgent: 0,
      limit: null,
      state: 'under',
    },
    {
      stage: 'in-testing',
      count: 3,
      defects: 0,
      defectsNotCounted: 0,
      defectsUrgent: 0,
      limit: 3,
      state: 'at',
    },
    {
      stage: 'proved',
      count: 2,
      defects: 0,
      defectsNotCounted: 0,
      defectsUrgent: 0,
      limit: null,
      state: 'under',
    },
  ],
  cards: [
    card('OPS-7', 'backlog', { featureKey: null, feature: null, title: 'Look into the old export' }),
    card('QUOTE-2', 'planning', {
      featureKey: 'QUOTE',
      feature: quote,
      title: 'Pay monthly',
      progress: { total: 0, teamDone: 0 },
    }),
    card('CLAIM-1', 'in-build', {
      title: 'Claim with a photo',
      url: 'https://tracker.example/browse/CLAIM-1',
      blockers: [
        { on: 'CLAIM-14', key: 'PLAT-88', title: 'Android signing certificate' },
        { on: 'CLAIM-1', key: null, title: 'Flagged' },
        { on: 'CLAIM-13', key: 'PLAT-90', title: 'Another' },
      ],
      blockerCount: 3,
      tasks: [
        // Past proved: done for the team, so the Team board shows it there.
        boardTask('CLAIM-11', 'released', { title: 'Upload endpoint', repo: 'insurer/claims-service' }),
        boardTask('CLAIM-12', 'in-build', { title: 'Camera screen' }),
        boardTask('CLAIM-13', 'in-build', {
          title: 'Photo store',
          blockers: [{ on: 'CLAIM-13', key: 'PLAT-90', title: 'Another' }],
          blockerCount: 1,
        }),
        boardTask('CLAIM-14', 'in-review', {
          title: 'Android build',
          repo: 'insurer/android-app',
          url: 'https://tracker.example/browse/CLAIM-14',
          blockers: [{ on: 'CLAIM-14', key: 'PLAT-88', title: 'Android signing certificate' }],
          blockerCount: 1,
        }),
      ],
    }),
    card('CLAIM-5', 'in-build', {
      title: 'Save a claim for later',
      staleDays: 5,
      tasks: [
        boardTask('CLAIM-51', 'proved'),
        boardTask('CLAIM-52', 'in-build'),
        boardTask('CLAIM-53', 'ready'),
        boardTask('CLAIM-54', 'backlog'),
      ],
    }),
    card('QUOTE-4', 'in-build', {
      featureKey: 'QUOTE',
      feature: quote,
      title: 'Quote for a second address',
      // More tasks than the server lists.
      tasks: [boardTask('QUOTE-41', 'in-build')],
      tasksMore: 3,
    }),
    card('CLAIM-3', 'in-testing', {
      title: 'Claim status',
      progress: { total: 3, teamDone: 2 },
      tasks: [
        boardTask('CLAIM-31', 'proved'),
        boardTask('CLAIM-32', 'proved'),
        boardTask('CLAIM-33', 'in-testing'),
      ],
    }),
    card('CLAIM-4', 'proved', {
      title: 'Claim receipt',
      progress: { total: 2, teamDone: 2 },
      tasks: [boardTask('CLAIM-41', 'proved'), boardTask('CLAIM-42', 'proved')],
    }),
  ],
  defects: [],
  defectsPastBoard: 0,
  teamsKnown: true,
  problems: [],
});

export function releaseSlice(
  key: string,
  stage: ReleaseSlice['stage'],
  over: Partial<ReleaseSlice> = {},
): ReleaseSlice {
  return {
    key,
    title: `Slice ${key}`,
    stage,
    url: null,
    featureKey: 'CLAIM',
    feature: claim,
    progress: { total: 0, teamDone: 0 },
    updatedAt: '2026-11-22T12:00:00.000Z',
    repos: [],
    blockers: [],
    blockerCount: 0,
    plan: null,
    ...over,
  };
}

export function releaseDefect(
  key: string,
  stage: ReleaseDefect['stage'],
  over: Partial<ReleaseDefect> = {},
): ReleaseDefect {
  return {
    key,
    title: `Defect ${key}`,
    stage,
    url: null,
    priority: 'Medium',
    urgent: false,
    owningTeam: 'claims',
    featureKey: null,
    blockers: [],
    blockerCount: 0,
    updatedAt: '2026-11-22T12:00:00.000Z',
    ...over,
  };
}

const releaseTask = (key: string, stage: Stage, url: string | null = null) => ({
  key,
  title: `Task ${key}`,
  stage,
  url,
});

/** A release board with something in every column and every state the page has words for. */
export const release = (): ReleaseResponse => ({
  slices: [
    releaseSlice('CLAIM-3', 'deployed', {
      title: 'Claim status',
      progress: { total: 1, teamDone: 1 },
      repos: [{ repo: null, tasks: [releaseTask('CLAIM-31', 'deployed')] }],
      plan: { state: 'unreadable' },
    }),
    releaseSlice('QUOTE-5', 'deployed', {
      title: 'Pay monthly',
      featureKey: null,
      feature: null,
      plan: { state: 'not-read' },
    }),
    releaseSlice('CLAIM-4', 'proved', {
      title: 'Claim receipt',
      url: 'https://tracker.example/browse/CLAIM-4',
      progress: { total: 2, teamDone: 2 },
      repos: [
        { repo: 'insurer/claims-service', tasks: [releaseTask('CLAIM-41', 'proved')] },
        {
          repo: 'insurer/ios-app',
          tasks: [releaseTask('CLAIM-42', 'proved', 'https://tracker.example/browse/CLAIM-42')],
        },
      ],
      plan: {
        state: 'kept',
        flag: { name: 'claims.receipt', description: 'Hides the receipt screen' },
        tasks: 2,
        mergeDark: 2,
      },
    }),
    releaseSlice('CLAIM-6', 'proved', {
      progress: { total: 1, teamDone: 1 },
      repos: [{ repo: 'insurer/claims-service', tasks: [releaseTask('CLAIM-61', 'proved')] }],
      blockers: [{ on: 'CLAIM-6', key: 'OPS-3', title: 'Release window' }],
      blockerCount: 2,
      plan: { state: 'kept', flag: null, tasks: 3, mergeDark: 1 },
    }),
    releaseSlice('CLAIM-8', 'proved', { plan: { state: 'none' } }),
    releaseSlice('CLAIM-2', 'released', {
      title: 'Claim by phone',
      updatedAt: '2026-11-20T12:00:00.000Z',
      progress: { total: 1, teamDone: 1 },
      repos: [{ repo: 'insurer/claims-service', tasks: [releaseTask('CLAIM-21', 'released')] }],
    }),
  ],
  defects: [],
  defectCounts: {
    proved: { count: 0, urgent: 0 },
    deployed: { count: 0, urgent: 0 },
  },
  teamsKnown: true,
  released: { withinDays: 14, notListed: 0 },
  comingNext: { inTesting: 1 },
  plans: { read: true, notRead: 1 },
  problems: [],
});

const sliceColumn = (
  stage: Stage,
  count: number,
  over: Partial<BoardColumnsResponse['columns'][number]> = {},
): BoardColumnsResponse['columns'][number] => ({
  stage,
  count,
  defects: 0,
  defectsNotCounted: 0,
  defectsUrgent: 0,
  limit: null,
  state: 'under',
  ...over,
});

/**
 * The slice board: the six columns of the book, slices and defects as cards, the team's slice limit
 * at two with three slices in use, and one slice another team has claimed left off the Committed list.
 */
export const sliceBoardColumns = (): BoardColumnsResponse => ({
  asOf: '2026-11-23T00:00:00.000Z',
  countBy: 'slice',
  staleAfterDays: 3,
  columns: [
    sliceColumn('committed', 1),
    sliceColumn('shaping', 0),
    sliceColumn('specifying', 1),
    sliceColumn('ready', 1, { limit: 2, state: 'under' }),
    sliceColumn('in-build', 3, { defects: 1, defectsUrgent: 1 }),
    sliceColumn('in-testing', 0, { limit: 2 }),
    sliceColumn('proved', 1),
  ],
  cards: [
    card('QUOTE-1', 'committed'),
    card('QUOTE-2', 'specifying'),
    card('CLAIM-3', 'ready', { changes: 'No changes yet' }),
    card('CLAIM-1', 'in-build', {
      changes: '4 changes: 2 merged, 1 waiting for review, 1 being built',
      owningTeam: 'claims',
    }),
    card('CLAIM-2', 'in-build', { changes: '1 change: 1 being built' }),
    card('CLAIM-4', 'proved'),
  ],
  defects: [
    defect('CLAIM-70', 'in-build', { urgent: true, title: 'Payments fail' }),
    defect('CLAIM-71', 'specifying', { title: 'Wrong date' }),
  ],
  defectsPastBoard: 0,
  teamsKnown: true,
  sliceLimit: { limit: 2, used: 3, suggested: false },
  committed: { ranked: true, claimedByOthers: 1 },
  problems: [],
});
