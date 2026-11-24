import { describe, expect, it } from 'vitest';
import { limitAdvice, MOVE_PHRASES, moveAllowed, moveTargets, STAGES } from './index.js';

describe('moveAllowed', () => {
  it('lets a card move between columns of the Team board', () => {
    expect(moveAllowed('ready', 'in-build')).toBe(true);
    expect(moveAllowed('in-testing', 'in-review')).toBe(true);
    expect(moveAllowed('committed', 'ready')).toBe(true);
    expect(moveAllowed('in-build', 'backlog')).toBe(true);
  });

  it('lets a card move between the upstream stages before delivery, and between released and closed', () => {
    expect(moveAllowed('proposed', 'committed')).toBe(true);
    expect(moveAllowed('backlog', 'being-sliced')).toBe(true);
    expect(moveAllowed('released', 'closed')).toBe(true);
    expect(moveAllowed('closed', 'released')).toBe(true);
  });

  it('lets a card move between the columns of the Release board', () => {
    expect(moveAllowed('ready-for-release', 'in-release-testing')).toBe(true);
    expect(moveAllowed('in-release-testing', 'released')).toBe(true);
    expect(moveAllowed('released', 'ready-for-release')).toBe(true);
  });

  it('refuses a move no one board has both columns for', () => {
    expect(moveAllowed('in-build', 'released')).toBe(false);
    expect(moveAllowed('proposed', 'in-release-testing')).toBe(false);
    expect(moveAllowed('in-build', 'closed')).toBe(false);
    expect(moveAllowed('in-build', 'proposed')).toBe(false);
    expect(moveAllowed('closed', 'ready')).toBe(false);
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
      'ready',
      'in-review',
      'handover',
      'in-testing',
      'ready-for-release',
    ]);
  });

  it('gives the upstream board no way into delivery or out of it', () => {
    expect(moveTargets('upstream', 'proposed')).toEqual(['being-sliced', 'committed']);
    expect(moveTargets('upstream', 'in-build')).toEqual([]);
    expect(moveTargets('upstream', 'released')).toEqual(['closed']);
  });

  it('gives the Release board its three columns', () => {
    expect(moveTargets('release', 'ready-for-release')).toEqual(['in-release-testing', 'released']);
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
    expect(moveAllowed('ready-for-release', 'in-release-testing', 'task')).toBe(false);
    expect(moveAllowed('released', 'closed', 'task')).toBe(false);
    expect(moveTargets('upstream', 'backlog', 'task')).toEqual([]);
    expect(moveTargets('release', 'ready-for-release', 'task')).toEqual([]);
  });

  it('a defect moves on the Team board, and between the two Release columns that hold defects', () => {
    expect(moveAllowed('ready', 'in-build', 'defect')).toBe(true);
    expect(moveAllowed('ready-for-release', 'in-release-testing', 'defect')).toBe(true);
    expect(moveAllowed('in-release-testing', 'ready-for-release', 'defect')).toBe(true);
    expect(moveAllowed('in-release-testing', 'released', 'defect')).toBe(false);
    expect(moveAllowed('proposed', 'committed', 'defect')).toBe(false);
    expect(moveAllowed('released', 'closed', 'defect')).toBe(false);
    expect(moveTargets('release', 'ready-for-release', 'defect')).toEqual(['in-release-testing']);
    expect(moveTargets('upstream', 'released', 'defect')).toEqual([]);
  });

  it('a slice moves as before, and that is what is meant when no kind is said', () => {
    expect(moveAllowed('proposed', 'committed', 'slice')).toBe(true);
    expect(moveAllowed('in-release-testing', 'released', 'slice')).toBe(true);
    expect(moveAllowed('released', 'closed')).toBe(true);
    expect(moveAllowed('ready', 'in-build', 'epic' as never)).toBe(false);
  });
});
