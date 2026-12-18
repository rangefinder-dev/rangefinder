import { describe, expect, it } from 'vitest';
import { nextAction } from './SliceNext';

describe('what to do next on a slice', () => {
  it('points at the specification while it is being written', () => {
    expect(nextAction('specifying', [])).toEqual({
      title: 'Write the examples: none are agreed yet',
      group: 'specify',
    });
    expect(nextAction('committed', []).group).toBe('order');
  });

  it('points at the plan, then the build, then the proof', () => {
    expect(nextAction('planning', []).group).toBe('plan');
    expect(nextAction('in-build', [], { intent: true, examples: 1, tasks: 2, started: 0 }).group).toBe(
      'build',
    );
    expect(nextAction('in-testing', []).group).toBe('prove');
  });

  it('leaves nothing to do once closed, and says what is in the way when blocked', () => {
    expect(nextAction('closed', []).group).toBeNull();
    const blocked = nextAction('specifying', [{ key: 'X-1', title: 'Wait', url: null }]);
    expect(blocked.title).toMatch(/^Blocked: one thing is in the way\./);
    expect(blocked.group).toBe('specify');
  });

  it('reads what the slice already holds', () => {
    const none = { intent: false, examples: 0, tasks: 0, started: 0 };
    expect(nextAction('proposed', [], none).title).toMatch(/no intent yet/);
    expect(nextAction('proposed', [], { ...none, intent: true }).title).toMatch(/in and out/);
    expect(nextAction('shaping', []).title).toMatch(/^Draw the screens and the solution design/);
    expect(nextAction('specifying', [], { ...none, examples: 2 }).title).toMatch(/^2 examples are agreed/);
    expect(nextAction('planning', [], { ...none, tasks: 3 })).toMatchObject({ group: 'build' });
    expect(nextAction('in-build', [], { ...none, tasks: 3, started: 1 }).title).toMatch(
      /^1 of 3 tasks started/,
    );
    expect(nextAction('in-build', [], none).group).toBe('plan');
  });
});
