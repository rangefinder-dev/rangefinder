import { describe, expect, it } from 'vitest';
import {
  GROUP_MEMBER_OUTCOMES,
  GROUP_MOVE_CAP,
  GroupMemberSchema,
  groupMemberPart,
  limitAdvice,
  MAX_GROUPED_FROM,
  MOVE_PHRASES,
  MOVE_REFUSALS,
  MoveRefusedResponseSchema,
  MoveResponseSchema,
  moveAllowed,
  moveTargets,
  STAGES,
} from './index.js';

describe('a slice moved to an old name', () => {
  it('is allowed to the stage that name reads as, and a task keeps its own', () => {
    // A client written for the earlier stages posts Ready, In review or Handover for a slice.
    expect(moveAllowed('in-build', 'ready', 'slice')).toBe(true);
    expect(moveAllowed('planning', 'in-review', 'slice')).toBe(true);
    expect(moveAllowed('in-build', 'handover', 'slice')).toBe(true);
    expect(moveTargets('team', 'in-build', 'slice')).not.toContain('ready');
    // Already there by the new name: not a move.
    expect(moveAllowed('planning', 'ready', 'slice')).toBe(false);
    expect(moveAllowed('in-build', 'in-review', 'slice')).toBe(false);
    // A task and a defect have the columns they had.
    expect(moveAllowed('in-build', 'in-review', 'task')).toBe(true);
    expect(moveAllowed('in-build', 'ready', 'defect')).toBe(true);
  });
});

describe('moveAllowed', () => {
  it('lets a card move between columns of the Team board', () => {
    expect(moveAllowed('planning', 'in-build')).toBe(true);
    expect(moveAllowed('in-testing', 'in-build')).toBe(true);
    expect(moveAllowed('committed', 'specifying')).toBe(true);
    expect(moveAllowed('specifying', 'planning')).toBe(true);
    expect(moveAllowed('in-build', 'backlog')).toBe(true);
  });

  it("offers a slice no Ready, In review or Handover column: they are a task's and a defect's", () => {
    for (const gone of ['ready', 'in-review', 'handover'] as const) {
      expect(moveTargets('team', 'planning', 'slice')).not.toContain(gone);
      expect(moveAllowed('in-build', gone, 'task')).toBe(true);
      expect(moveAllowed('in-build', gone, 'defect')).toBe(true);
    }
  });

  it('lets a card move between the upstream stages before delivery, and between released and closed', () => {
    expect(moveAllowed('proposed', 'committed')).toBe(true);
    expect(moveAllowed('backlog', 'being-sliced')).toBe(true);
    expect(moveAllowed('being-sliced', 'sliced')).toBe(true);
    expect(moveAllowed('sliced', 'committed')).toBe(true);
    // The Team board's Backlog column holds sliced work too, as it holds every stage before ready.
    expect(moveAllowed('sliced', 'planning')).toBe(true);
    expect(moveAllowed('released', 'closed')).toBe(true);
    expect(moveAllowed('closed', 'released')).toBe(true);
  });

  it('lets a card move between the columns of the Release board', () => {
    expect(moveAllowed('proved', 'deployed')).toBe(true);
    expect(moveAllowed('deployed', 'released')).toBe(true);
    expect(moveAllowed('released', 'proved')).toBe(true);
  });

  it('refuses a move no one board has both columns for', () => {
    expect(moveAllowed('in-build', 'released')).toBe(false);
    expect(moveAllowed('proposed', 'deployed')).toBe(false);
    expect(moveAllowed('in-build', 'closed')).toBe(false);
    expect(moveAllowed('in-build', 'proposed')).toBe(false);
    expect(moveAllowed('closed', 'planning')).toBe(false);
  });

  it('refuses a move to where the card already is', () => {
    for (const stage of STAGES) expect(moveAllowed(stage, stage)).toBe(false);
  });

  it('refuses anything that is not a stage', () => {
    expect(moveAllowed('ready', 'done' as never)).toBe(false);
    expect(moveAllowed('__proto__' as never, 'ready')).toBe(false);
  });
});

describe('moveTargets', () => {
  it('lists the Team board columns a card could go to, never its own', () => {
    expect(moveTargets('team', 'in-build')).toEqual([
      'backlog',
      'shaping',
      'specifying',
      'planning',
      'in-testing',
      'proved',
    ]);
    expect(moveTargets('team', 'in-build', 'task')).toEqual([
      'backlog',
      'ready',
      'in-review',
      'handover',
      'in-testing',
      'proved',
    ]);
  });

  it('gives the upstream board no way into delivery or out of it', () => {
    expect(moveTargets('upstream', 'proposed')).toEqual(['being-sliced', 'sliced', 'committed']);
    expect(moveTargets('upstream', 'sliced')).toEqual(['proposed', 'being-sliced', 'committed']);
    expect(moveTargets('upstream', 'in-build')).toEqual([]);
    expect(moveTargets('upstream', 'released')).toEqual(['closed']);
  });

  it('gives the Release board its three columns', () => {
    expect(moveTargets('release', 'proved')).toEqual(['deployed', 'released']);
    expect(moveTargets('release', 'in-build')).toEqual([]);
  });
});

describe('limitAdvice', () => {
  it('says what a move would take a limited column to, when that is past its limit', () => {
    expect(limitAdvice({ name: 'In build', count: 3, limit: 3 })).toBe('This takes In build to 4 of 3.');
  });
  it('says nothing under the limit, or where there is none', () => {
    expect(limitAdvice({ name: 'In build', count: 1, limit: 3 })).toBeNull();
    expect(limitAdvice({ name: 'In build', count: 9, limit: null })).toBeNull();
  });
});

describe('MOVE_PHRASES', () => {
  it('has one plain line for every refusal, with nothing of Jira in it', () => {
    for (const phrase of Object.values(MOVE_PHRASES)) {
      expect(phrase).toMatch(/^[A-Z][^\n]{10,300}\.$/);
      expect(phrase).not.toContain('—');
    }
  });
});

describe('a move is tied to the kind of issue', () => {
  it('a task moves only between the Team board stages tasks have', () => {
    expect(moveAllowed('in-build', 'in-review', 'task')).toBe(true);
    expect(moveAllowed('backlog', 'ready', 'task')).toBe(true);
    expect(moveAllowed('proposed', 'committed', 'task')).toBe(false);
    expect(moveAllowed('proved', 'deployed', 'task')).toBe(false);
    expect(moveAllowed('released', 'closed', 'task')).toBe(false);
    expect(moveTargets('upstream', 'backlog', 'task')).toEqual([]);
    expect(moveTargets('release', 'proved', 'task')).toEqual([]);
  });

  it('a defect moves on the Team board, and between the two Release columns that hold defects', () => {
    expect(moveAllowed('ready', 'in-build', 'defect')).toBe(true);
    expect(moveAllowed('proved', 'deployed', 'defect')).toBe(true);
    expect(moveAllowed('deployed', 'proved', 'defect')).toBe(true);
    expect(moveAllowed('deployed', 'released', 'defect')).toBe(false);
    expect(moveAllowed('proposed', 'committed', 'defect')).toBe(false);
    expect(moveAllowed('released', 'closed', 'defect')).toBe(false);
    expect(moveTargets('release', 'proved', 'defect')).toEqual(['deployed']);
    expect(moveTargets('upstream', 'released', 'defect')).toEqual([]);
  });

  it('a slice moves as before, and that is what is meant when no kind is said', () => {
    expect(moveAllowed('proposed', 'committed', 'slice')).toBe(true);
    expect(moveAllowed('deployed', 'released', 'slice')).toBe(true);
    expect(moveAllowed('released', 'closed')).toBe(true);
    expect(moveAllowed('ready', 'in-build', 'epic' as never)).toBe(false);
  });
});

describe('a grouped slice', () => {
  it('is moved from at most twelve stories, and never more than a slice is shown from', () => {
    expect(GROUP_MOVE_CAP).toBe(12);
    expect(GROUP_MOVE_CAP).toBeLessThanOrEqual(MAX_GROUPED_FROM);
  });

  it('limit advice can count more than one card arriving', () => {
    expect(limitAdvice({ name: 'In build', count: 2, limit: 3 }, 3)).toBe('This takes In build to 5 of 3.');
    expect(limitAdvice({ name: 'In build', count: 2, limit: 3 }, 1)).toBeNull();
    expect(limitAdvice({ name: 'In build', count: 9, limit: 3 }, 0)).toBeNull();
  });

  it('a refusal carries each ticket with its reason, and a confirmation the plan it was shown', () => {
    const refused = MoveRefusedResponseSchema.parse({
      error: 'group_refused',
      message: MOVE_PHRASES.group_refused,
      members: [
        { key: 'CLAIM-1', platform: 'ios', from: 'ready', to: 'in-build', outcome: 'will_move' },
        {
          key: 'CLAIM-2',
          platform: 'android',
          from: 'ready',
          to: 'in-build',
          outcome: 'refused',
          reason: 'no_such_move',
          said: MOVE_PHRASES.no_such_move,
        },
      ],
    });
    expect(refused.members.map((member) => member.outcome)).toEqual(['will_move', 'refused']);
    expect(refused.members[0]).toMatchObject({ reason: null, said: null, choices: [], labels: null });
    expect(refused.plan).toBeNull();
    // What the answer was before there were groups still reads, with no members.
    expect(MoveRefusedResponseSchema.parse({ error: 'no_such_move', message: 'x' }).members).toEqual([]);
    expect(MoveResponseSchema.parse({ now: null }).members).toEqual([]);
  });

  it('never lists more tickets than the cap', () => {
    const member = { key: 'CLAIM-1', platform: null, from: null, to: 'ready', outcome: 'not_attempted' };
    const many = Array.from({ length: GROUP_MOVE_CAP + 1 }, () => member);
    expect(
      MoveRefusedResponseSchema.safeParse({ error: 'move_partial', message: 'x', members: many }).success,
    ).toBe(false);
  });

  it('has a word and a phrase for each new way a grouped move is not made', () => {
    for (const code of [
      'confirm_group',
      'group_refused',
      'group_too_large',
      'grouping_unavailable',
      'move_the_slice',
    ] as const) {
      expect(MOVE_REFUSALS).toContain(code);
      expect(MOVE_PHRASES[code]).toMatch(/^[A-Z]/);
    }
  });
});

describe('which stories of a slice a move is for', () => {
  it('forward: only the stories behind the stage move; one at it or beyond it is left as it is', () => {
    expect(groupMemberPart('ready', 'ready', 'in-testing')).toBe('will_move');
    expect(groupMemberPart('ready', 'in-build', 'in-testing')).toBe('will_move');
    expect(groupMemberPart('ready', 'in-testing', 'in-testing')).toBe('already');
    expect(groupMemberPart('ready', 'proved', 'in-testing')).toBe('left');
    expect(groupMemberPart('ready', 'released', 'in-testing')).toBe('left');
  });

  it('backward: only the stories ahead of the stage move; one at it or behind it is left', () => {
    expect(groupMemberPart('in-testing', 'in-testing', 'in-build')).toBe('will_move');
    expect(groupMemberPart('in-testing', 'proved', 'in-build')).toBe('will_move');
    expect(groupMemberPart('in-testing', 'in-build', 'in-build')).toBe('already');
    // Cannot be behind the slice, which stands where its least advanced story does; said all the same.
    expect(groupMemberPart('in-testing', 'ready', 'in-build')).toBe('left');
  });

  it('a story that would move, but is where no board moves a slice from to there, is skipped', () => {
    expect(groupMemberPart('in-testing', 'released', 'in-build')).toBe('skipped');
    expect(groupMemberPart('in-testing', 'closed', 'ready')).toBe('skipped');
  });

  it('a move to where the slice already stands moves nothing', () => {
    expect(groupMemberPart('in-build', 'in-build', 'in-build')).toBe('already');
    expect(groupMemberPart('in-build', 'in-testing', 'in-build')).toBe('left');
  });

  it('the new outcomes and reasons have their words', () => {
    expect(GROUP_MEMBER_OUTCOMES).toEqual(expect.arrayContaining(['left', 'skipped']));
    for (const code of [
      'nothing_to_move',
      'slice_busy',
      'grouping_busy',
      'jira_busy',
      'changed_meanwhile',
    ] as const) {
      expect(MOVE_PHRASES[code]).toMatch(/^[A-Z]/);
    }
    expect(MOVE_PHRASES.jira_busy).toMatch(/try again shortly/);
    expect(MOVE_PHRASES.grouping_busy).toMatch(/try again shortly/);
    expect(MOVE_PHRASES.slice_busy).toMatch(/is being moved/);
    expect(MOVE_PHRASES.nothing_to_move).toMatch(/already there or is left as it is/);
  });

  it('a ticket carries its title and its status in Jira, as bounded text', () => {
    const member = { key: 'CLAIM-1', platform: 'ios', from: 'ready', to: 'in-build', outcome: 'will_move' };
    expect(GroupMemberSchema.parse(member)).toMatchObject({ title: null, status: null });
    expect(GroupMemberSchema.parse({ ...member, title: 'T', status: 'Ready for Dev' }).status).toBe(
      'Ready for Dev',
    );
    expect(GroupMemberSchema.safeParse({ ...member, title: 'x'.repeat(301) }).success).toBe(false);
  });

  it('limit advice says "at least" when not everything arriving could be counted', () => {
    expect(limitAdvice({ name: 'In build', count: 3, limit: 4 }, 2, true)).toBe(
      'This takes In build to at least 5 of 4.',
    );
    expect(limitAdvice({ name: 'In build', count: 1, limit: 4 }, 2, true)).toBeNull();
  });

  it('a feature moves between Proposed and Selected, either way, and nowhere else', () => {
    expect(moveTargets('upstream', 'proposed', 'feature')).toEqual(['being-sliced']);
    expect(moveTargets('upstream', 'being-sliced', 'feature')).toEqual(['proposed']);
    expect(moveAllowed('proposed', 'being-sliced', 'feature')).toBe(true);
    expect(moveAllowed('being-sliced', 'proposed', 'feature')).toBe(true);
    // Sliced is where its slices are, not the feature: and no feature goes into delivery.
    expect(moveAllowed('being-sliced', 'sliced', 'feature')).toBe(false);
    expect(moveAllowed('proposed', 'in-build', 'feature')).toBe(false);
    expect(moveTargets('team', 'proposed', 'feature')).toEqual([]);
    expect(moveTargets('release', 'proved', 'feature')).toEqual([]);
  });
});
