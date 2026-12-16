import { describe, expect, it } from 'vitest';
import { nextAction } from './SliceNext';

describe('what to do next on a slice', () => {
  it('points at the specification while it is being written', () => {
    expect(nextAction('specifying', [])).toEqual({
      title: 'Write the examples and name the tester',
      group: 'specify',
    });
    expect(nextAction('committed', []).group).toBe('order');
  });

  it('points at the plan, then the build, then the proof', () => {
    expect(nextAction('planning', []).group).toBe('plan');
    expect(nextAction('in-build', []).group).toBe('build');
    expect(nextAction('in-testing', []).group).toBe('prove');
  });

  it('leaves nothing to do once closed, and says what is in the way when blocked', () => {
    expect(nextAction('closed', []).group).toBeNull();
    const blocked = nextAction('specifying', [{ key: 'X-1', title: 'Wait', url: null }]);
    expect(blocked.title).toMatch(/^Blocked: one thing is in the way\./);
    expect(blocked.group).toBe('specify');
  });
});
