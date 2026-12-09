import { sampleData } from '@rangefinder-dev/adapter-memory';
import type { Blocker, Slice, Stage, Task } from '@rangefinder-dev/core';
import { describe, expect, it } from 'vitest';
import {
  BoardSummarySchema,
  findStatusMismatches,
  renderBoardSummary,
  summariseBoard as summariseBoardOf,
} from './index.js';

/**
 * These tests are about the task view, which is now `board.countBy: task` and no longer the default:
 * it is said here, once, so that each case below reads as it always did.
 */
const summariseBoard = (input: Parameters<typeof summariseBoardOf>[0]) =>
  summariseBoardOf({
    ...input,
    // The limits the book suggested before the slice limit, set by the team: honoured as they were.
    config: { countBy: 'task', limits: { ready: 6, 'in-build': 4, 'in-testing': 3 }, ...input.config },
  });

const NOW = new Date('2026-11-22T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();

function slice(key: string, stage: Stage, blockers: Blocker[] = [], over: Partial<Slice> = {}): Slice {
  return {
    key,
    title: `Slice ${key}`,
    featureKey: null,
    stage,
    intent: '',
    examples: [],
    owningTeam: 'claims',
    updatedAt: ago(60 * 60 * 1000),
    blockers,
    ...over,
  };
}
function task(key: string, sliceKey: string, stage: Stage, blockers: Blocker[] = []): Task {
  return { key, sliceKey, title: `Task ${key}`, stage, repo: 'insurer/claims-service', blockers };
}
const by = (key: string | null, title = `Blocker ${key}`): Blocker => ({ key, title });
const HOSTILE =
  '@channel <!here> <https://evil.example/x|click me> [free money](https://evil.example) `code`\n# Heading‮' +
  'x'.repeat(5000);

describe('blocked', () => {
  it('lists a slice with a blocker of its own, and says what is in the way', () => {
    const summary = summariseBoard({
      slices: [slice('S-1', 'in-build', [by('PLAT-88', 'Signing certificate')]), slice('S-2', 'in-build')],
      tasks: [],
      now: NOW,
    });
    expect(summary.blocked).toEqual([
      {
        key: 'S-1',
        title: 'Slice S-1',
        stage: 'in-build',
        blockers: [{ on: 'S-1', key: 'PLAT-88', title: 'Signing certificate' }],
        blockersMore: 0,
      },
    ]);
    expect(summary.blockedMore).toBe(0);
  });

  it('lists a slice blocked only through one of its tasks, naming the task', () => {
    const summary = summariseBoard({
      slices: [slice('S-1', 'in-build')],
      tasks: [task('T-1', 'S-1', 'in-build', [by(null, 'Flagged in Jira')]), task('T-2', 'S-1', 'ready')],
      now: NOW,
    });
    expect(summary.blocked).toHaveLength(1);
    expect(summary.blocked[0]?.blockers).toEqual([{ on: 'T-1', key: null, title: 'Flagged in Jira' }]);
  });

  it("puts the slice's own blockers first, then its tasks' from the right of the board", () => {
    const summary = summariseBoard({
      slices: [slice('S-1', 'in-build', [by('A-1'), by('A-2')])],
      tasks: [
        task('T-3', 'S-1', 'ready', [by('C-1')]),
        task('T-2', 'S-1', 'in-testing', [by('B-1')]),
        task('T-1', 'S-1', 'ready', [by('D-1')]),
      ],
      now: NOW,
    });
    expect(summary.blocked[0]?.blockers.map((b) => `${b.on}:${b.key}`)).toEqual([
      'S-1:A-1',
      'S-1:A-2',
      'T-2:B-1',
      'T-1:D-1',
      'T-3:C-1',
    ]);
  });

  it('leaves out released slices, and blocked tasks of slices that are not on the board', () => {
    const summary = summariseBoard({
      slices: [
        slice('S-1', 'released', [by('A-1')]),
        slice('S-2', 'released'),
        slice('S-3', 'proved', [by('A-3')]),
        slice('S-4', 'backlog', [by('A-4')]),
      ],
      tasks: [task('T-1', 'S-2', 'in-build', [by('B-1')]), task('T-2', 'S-99', 'in-build', [by('B-2')])],
      now: NOW,
    });
    expect(summary.blocked.map((b) => b.key)).toEqual(['S-3', 'S-4']);
  });

  it('orders by the most advanced stage first, then by key, whatever order it was given', () => {
    const slices = [
      slice('S-2', 'ready', [by('A-1')]),
      slice('S-4', 'in-testing', [by('A-1')]),
      slice('S-1', 'ready', [by('A-1')]),
      slice('S-3', 'in-build', [by('A-1')]),
    ];
    const summary = summariseBoard({ slices, tasks: [], now: NOW });
    expect(summary.blocked.map((b) => b.key)).toEqual(['S-4', 'S-3', 'S-1', 'S-2']);
    expect(summariseBoard({ slices: [...slices].reverse(), tasks: [], now: NOW }).blocked).toEqual(
      summary.blocked,
    );
  });

  it('shows at most 10 slices and counts the rest', () => {
    const slices = Array.from({ length: 37 }, (_, i) => slice(`S-${100 + i}`, 'in-build', [by('A-1')]));
    const summary = summariseBoard({ slices, tasks: [], now: NOW });
    expect(summary.blocked).toHaveLength(10);
    expect(summary.blockedMore).toBe(27);
    expect(summary.blocked[0]?.key).toBe('S-100');
  });

  it('shows at most 10 blockers of one slice and counts the rest, even given 500', () => {
    const many = Array.from({ length: 500 }, (_, i) => by(`A-${i}`));
    // More than the model allows: a caller that skipped the schema must not make the summary huge.
    const summary = summariseBoard({
      slices: [slice('S-1', 'in-build', many)],
      tasks: Array.from({ length: 50 }, (_, i) => task(`T-${i}`, 'S-1', 'in-build', many)),
      now: NOW,
    });
    expect(summary.blocked[0]?.blockers).toHaveLength(10);
    expect(summary.blocked[0]?.blockersMore).toBe(51 * 500 - 10);
    BoardSummarySchema.parse(summary);
    const text = renderBoardSummary(summary, { format: 'text' });
    expect(text.length).toBeLessThan(1000);
  });

  it('treats work that came without a list of blockers as not blocked', () => {
    const { blockers: _none, ...bare } = slice('S-1', 'in-build');
    const { blockers: _nor, ...bareTask } = task('T-1', 'S-1', 'in-build');
    const summary = summariseBoard({ slices: [bare as Slice], tasks: [bareTask as Task], now: NOW });
    expect(summary.blocked).toEqual([]);
    expect(renderBoardSummary(summary, { format: 'text' })).not.toContain('Blocked');
  });

  it('never names a person or a team', () => {
    const summary = summariseBoard({
      slices: [slice('S-1', 'in-build', [by('A-1')])],
      tasks: [task('T-1', 'S-1', 'in-build', [by('A-2')])],
      now: NOW,
    });
    expect(Object.keys(summary.blocked[0] ?? {}).sort()).toEqual(
      ['blockers', 'blockersMore', 'key', 'stage', 'title'].sort(),
    );
    expect(Object.keys(summary.blocked[0]?.blockers[0] ?? {}).sort()).toEqual(['key', 'on', 'title']);
    expect(JSON.stringify(summary)).not.toContain('claims"');
  });
});

describe('status disagrees with the evidence', () => {
  const pr = (number: number, repo = 'insurer/claims-service') => ({ repo, number });

  it('finds a task whose pull requests are all merged while it is still before handover', () => {
    const tasks = [
      task('CLAIM-12', 'CLAIM-1', 'in-build'),
      task('CLAIM-13', 'CLAIM-1', 'in-review'),
      task('CLAIM-14', 'CLAIM-1', 'handover'),
      task('CLAIM-15', 'CLAIM-1', 'in-build'),
    ];
    const merged = new Map([
      ['CLAIM-12', [pr(41)]],
      ['CLAIM-13', [pr(42), pr(7, 'insurer/ios-app')]],
      ['CLAIM-14', [pr(43)]],
      ['CLAIM-99', [pr(44)]],
    ]);
    expect(findStatusMismatches({ tasks, merged })).toEqual([
      {
        taskKey: 'CLAIM-13',
        sliceKey: 'CLAIM-1',
        title: 'Task CLAIM-13',
        stage: 'in-review',
        pullRequests: [pr(42), pr(7, 'insurer/ios-app')],
      },
      {
        taskKey: 'CLAIM-12',
        sliceKey: 'CLAIM-1',
        title: 'Task CLAIM-12',
        stage: 'in-build',
        pullRequests: [pr(41)],
      },
    ]);
  });

  it.each([
    ['backlog', true],
    ['ready', true],
    ['in-build', true],
    ['in-review', true],
    ['handover', false],
    ['in-testing', false],
    ['proved', false],
    ['released', false],
  ] as const)('a merged task in %s: mismatch %s', (stage, expected) => {
    const found = findStatusMismatches({
      tasks: [task('T-1', 'S-1', stage)],
      merged: new Map([['T-1', [pr(1)]]]),
    });
    expect(found.length === 1).toBe(expected);
  });

  it('needs at least one pull request, and passes over ones it cannot read', () => {
    const tasks = [
      task('T-1', 'S-1', 'in-build'),
      task('T-2', 'S-1', 'in-build'),
      task('T-3', 'S-1', 'in-build'),
    ];
    const merged = new Map<string, Array<{ repo: string; number: number }>>([
      ['T-1', []],
      ['T-2', [pr(0), pr(-1), pr(1.5), pr(Number.NaN), pr(3, ''), null as never, pr(9)]],
      ['T-3', 'not a list' as never],
    ]);
    expect(findStatusMismatches({ tasks, merged })).toEqual([
      { taskKey: 'T-2', sliceKey: 'S-1', title: 'Task T-2', stage: 'in-build', pullRequests: [pr(9)] },
    ]);
  });

  it('is bounded to 20 tasks and 5 pull requests each, and lists a repeated task once', () => {
    const tasks = Array.from({ length: 300 }, (_, i) => task(`T-${1000 + i}`, 'S-1', 'in-build'));
    const merged = new Map(tasks.map((t) => [t.key, Array.from({ length: 400 }, (_, n) => pr(n + 1))]));
    const found = findStatusMismatches({ tasks: [...tasks, ...tasks], merged });
    expect(found).toHaveLength(20);
    expect(found.map((m) => m.taskKey)).toEqual(tasks.slice(0, 20).map((t) => t.key));
    for (const each of found) expect(each.pullRequests).toHaveLength(5);
  });

  it('is in the summary only when it was looked for', () => {
    const tasks = [task('CLAIM-12', 'CLAIM-1', 'in-build')];
    const input = { slices: [slice('CLAIM-1', 'in-build')], tasks, now: NOW };
    const notLooked = summariseBoard(input);
    expect('statusDisagrees' in notLooked).toBe(false);
    expect(renderBoardSummary(notLooked, { format: 'text' })).not.toContain('disagrees');

    const lookedAndClear = summariseBoard({ ...input, mismatches: [] });
    expect(lookedAndClear.statusDisagrees).toEqual([]);
    expect(renderBoardSummary(lookedAndClear, { format: 'text' })).not.toContain('disagrees');

    const mismatches = findStatusMismatches({ tasks, merged: new Map([['CLAIM-12', [pr(41)]]]) });
    const found = summariseBoard({ ...input, mismatches });
    expect(found.statusDisagrees).toEqual(mismatches);
    expect(BoardSummarySchema.parse(found)).toEqual(found);
    expect(BoardSummarySchema.parse(notLooked)).toEqual(notLooked);
  });

  it('takes at most 20 mismatches, and refuses ones that are not in the right shape', () => {
    const one = {
      taskKey: 'T-1',
      sliceKey: 'S-1',
      title: 't',
      stage: 'in-build' as const,
      pullRequests: [pr(1)],
    };
    const summary = summariseBoard({ slices: [], tasks: [], now: NOW, mismatches: Array(300).fill(one) });
    expect(summary.statusDisagrees).toHaveLength(20);
    expect(() =>
      summariseBoard({ slices: [], tasks: [], now: NOW, mismatches: [{ ...one, stage: 'done' as never }] }),
    ).toThrow();
  });
});

describe('a summary from before these sections', () => {
  it('still fits the schema, with nothing blocked', () => {
    const { blocked: _b, blockedMore: _m, ...old } = summariseBoard({ slices: [], tasks: [], now: NOW });
    const parsed = BoardSummarySchema.parse(old);
    expect(parsed.blocked).toEqual([]);
    expect(parsed.blockedMore).toBe(0);
    expect(parsed.statusDisagrees).toBeUndefined();
  });
});

describe('headline with blockers', () => {
  const blockedSlice = () => slice('CLAIM-4', 'in-testing', [by('PLAT-88')]);

  it('a column over its limit still comes first', () => {
    const summary = summariseBoard({
      slices: [blockedSlice()],
      tasks: Array.from({ length: 5 }, (_, i) => task(`T-${i}`, 'S-0', 'in-build')),
      now: NOW,
    });
    expect(summary.headline).toMatch(/^In build is over its limit/);
  });

  it('blocked comes before stuck, the most advanced blocked slice first', () => {
    const summary = summariseBoard({
      slices: [
        slice('CLAIM-7', 'in-build', [], { updatedAt: ago(9 * DAY) }),
        slice('CLAIM-5', 'ready', [by('A-1')]),
        blockedSlice(),
      ],
      tasks: [],
      now: NOW,
    });
    expect(summary.headline).toBe(
      'CLAIM-4 (in testing) is blocked by PLAT-88: clear what is in its way before starting anything new.',
    );
  });

  it('counts the other blockers, and manages without a ticket to name', () => {
    const several = summariseBoard({
      slices: [slice('CLAIM-4', 'in-build', [by(null, 'Flagged in Jira'), by('PLAT-1'), by('PLAT-2')])],
      tasks: [],
      now: NOW,
    });
    expect(several.headline).toBe(
      'CLAIM-4 (in build) is blocked by PLAT-1 and 2 more: clear what is in its way before starting anything new.',
    );
    const flagged = summariseBoard({
      slices: [slice('CLAIM-4', 'in-build')],
      tasks: [task('CLAIM-41', 'CLAIM-4', 'in-build', [by(null, HOSTILE)])],
      now: NOW,
    });
    expect(flagged.headline).toBe(
      'CLAIM-4 (in build) is blocked: find out what is in its way before starting anything new.',
    );
  });

  it('a hostile blocker key is made safe, and titles never reach the headline', () => {
    const summary = summariseBoard({
      slices: [
        slice('CLAIM-4', 'in-build', [{ key: `<!here> @channel ${'k'.repeat(5000)}`, title: HOSTILE }]),
      ],
      tasks: [],
      now: NOW,
    });
    expect(summary.headline).not.toMatch(/[@<>\n]/);
    expect(summary.headline).not.toContain('free money');
    expect(summary.headline.length).toBeLessThan(200);
  });

  it('with nothing else to say, a status that disagrees with its evidence is the headline', () => {
    const tasks = [task('CLAIM-12', 'CLAIM-1', 'in-build')];
    const mismatches = findStatusMismatches({
      tasks,
      merged: new Map([['CLAIM-12', [{ repo: 'insurer/claims-service', number: 41 }]]]),
    });
    const quiet = summariseBoard({ slices: [slice('CLAIM-1', 'in-build')], tasks, now: NOW, mismatches });
    expect(quiet.headline).toBe(
      'CLAIM-12 is in build, but its pull request is merged: check where it really is.',
    );
    const busy = summariseBoard({ slices: [slice('CLAIM-1', 'in-testing')], tasks, now: NOW, mismatches });
    expect(busy.headline).toMatch(/^Finish CLAIM-1 first/);
  });
});

describe('rendering blockers and mismatches', () => {
  const board = () => {
    const tasks = [
      task('CLAIM-12', 'CLAIM-1', 'in-build'),
      task('CLAIM-13', 'CLAIM-1', 'in-review'),
      task('CLAIM-14', 'CLAIM-1', 'in-build', [by('PLAT-88', 'Android signing certificate')]),
    ];
    const merged = new Map([
      ['CLAIM-12', [{ repo: 'insurer/claims-service', number: 41 }]],
      [
        'CLAIM-13',
        [
          { repo: 'insurer/ios-app', number: 7 },
          { repo: 'insurer/ios-app', number: 8 },
          { repo: 'insurer/ios-app', number: 9 },
        ],
      ],
    ]);
    return summariseBoard({
      slices: [
        slice('CLAIM-1', 'in-build', [], { title: 'Claim for one item' }),
        slice(
          'CLAIM-2',
          'ready',
          [by('OPS-7', 'Old export'), by(null, 'Flagged in Jira'), by('OPS-8', 'x')],
          {
            title: 'See the status of a claim',
          },
        ),
      ],
      tasks,
      now: NOW,
      mismatches: findStatusMismatches({ tasks, merged }),
    });
  };

  it('text: a Blocked section after the limits, and the evidence section last', () => {
    expect(renderBoardSummary(board(), { format: 'text' })).toBe(
      [
        'CLAIM-1 (in build) is blocked by PLAT-88: clear what is in its way before starting anything new.',
        '',
        'Blocked:',
        '- CLAIM-1 Claim for one item (in build): its task CLAIM-14 is blocked by PLAT-88 Android signing certificate',
        '- CLAIM-2 See the status of a claim (planning): blocked by OPS-7 Old export; Flagged in Jira; and 1 more',
        '',
        'Worth a look:',
        '- CLAIM-1 (In build): 1 change waiting for review; its ticket was last updated today, which is not when review was asked for. Who picks it up?',
        '',
        'Status disagrees with the evidence:',
        '- CLAIM-13 is in review, but its pull requests insurer/ios-app #7, insurer/ios-app #8 and 1 more are merged',
        '- CLAIM-12 is in build, but its pull request insurer/claims-service #41 is merged',
      ].join('\n'),
    );
  });

  it('markdown: the same lines under bold headings', () => {
    const markdown = renderBoardSummary(board(), { format: 'markdown' });
    expect(markdown).toContain('\n\n**Blocked**\n- CLAIM-1 Claim for one item (in build): its task CLAIM-14');
    expect(markdown).toContain(
      '\n\n**Status disagrees with the evidence**\n- CLAIM-13 is in review, but its pull requests',
    );
    expect(markdown).not.toContain('|');
  });

  it('caps each section and says how many more there are', () => {
    const slices = Array.from({ length: 37 }, (_, i) => slice(`S-${100 + i}`, 'in-build', [by('A-1')]));
    const tasks = Array.from({ length: 30 }, (_, i) => task(`T-${100 + i}`, 'S-100', 'ready'));
    const merged = new Map(tasks.map((t) => [t.key, [{ repo: 'o/r', number: 1 }]]));
    const summary = summariseBoard({
      slices,
      tasks,
      now: NOW,
      mismatches: findStatusMismatches({ tasks, merged }),
    });
    const lines = renderBoardSummary(summary, { format: 'text' }).split('\n');
    const blockedAt = lines.indexOf('Blocked:');
    expect(lines.slice(blockedAt + 1, blockedAt + 7).map((l) => l.slice(0, 7))).toEqual([
      '- S-100',
      '- S-101',
      '- S-102',
      '- S-103',
      '- S-104',
      '- and 3',
    ]);
    expect(lines[blockedAt + 6]).toBe('- and 32 more');
    const evidenceAt = lines.indexOf('Status disagrees with the evidence:');
    expect(lines[evidenceAt + 6]).toBe('- and 15 more');
    expect(lines).toHaveLength(evidenceAt + 7);
  });

  it('renders hostile titles, keys and repo names harmlessly and briefly', () => {
    const tasks = [task('T-1', 'BAD-1', 'in-build', [{ key: HOSTILE, title: HOSTILE }])];
    tasks.push({ ...task(`T-2 ${HOSTILE}`, 'BAD-1', 'in-build'), title: HOSTILE });
    const summary = summariseBoard({
      slices: [slice('BAD-1', 'in-build', [by('A-1', HOSTILE), by(null, HOSTILE)], { title: HOSTILE })],
      tasks,
      now: NOW,
      mismatches: findStatusMismatches({
        tasks,
        merged: new Map([[`T-2 ${HOSTILE}`, [{ repo: HOSTILE.slice(0, 150), number: 1 }]]]),
      }),
    });
    expect(summary.statusDisagrees).toHaveLength(1);
    for (const format of ['text', 'markdown'] as const) {
      const message = renderBoardSummary(summary, { format });
      const lines = message.split('\n');
      expect(lines).toHaveLength(7);
      for (const each of lines) expect(each.length).toBeLessThanOrEqual(240);
      expect(message).not.toMatch(/[@<>[\]`|]/);
      expect(message).not.toContain('://');
      expect(message).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f‮]/);
      expect(message).toContain('(at)channel');
    }
  });
});

describe('the sample board', () => {
  it('has a blocked slice of its own and one blocked through a task', () => {
    const { slices, tasks } = sampleData();
    const summary = summariseBoard({ slices, tasks, now: NOW });
    expect(summary.blocked.map((b) => [b.key, b.blockers.map((x) => `${x.on}<-${x.key}`)])).toEqual([
      ['QUOTE-4', ['QUOTE-4<-LEGAL-4']],
      ['CLAIM-5', ['CLAIM-10<-TEST-12']],
      ['CLAIM-1', ['CLAIM-14<-PLAT-88']],
      ['CLAIM-2', ['CLAIM-2<-OPS-7']],
    ]);
    // The blocked slice nearest to done is the one named.
    expect(summary.headline).toMatch(/^QUOTE-4 \(proved\) is blocked by LEGAL-4/);
  });
});
