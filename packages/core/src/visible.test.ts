import { describe, expect, it } from 'vitest';
import {
  applyShapeAct,
  applySpecOperation,
  commentCounts,
  hasVisibleCharacter,
  PositionWhyRequestSchema,
  ShapeActSchema,
  SpecOperationSchema,
  startSpecification,
  visibleOrBlank,
} from './index.js';

/** Each draws nothing: the Hangul filler, the Braille blank, the combining grapheme joiner, and others. */
const UNSEEN = [
  '\u3164',
  '\u2800',
  '\u034f',
  '\u115f',
  '\uffa0',
  '\u200b',
  '\u00a0',
  ' \t',
  '\ufe0f',
  '\u0301',
];
const BLANK = `  ${UNSEEN.join('')} `;

describe('whether a reason a person gives can be seen', () => {
  it('needs one visible character: blank and default-ignorable code points are not one', () => {
    for (const unseen of UNSEEN) expect(hasVisibleCharacter(unseen), JSON.stringify(unseen)).toBe(false);
    expect(hasVisibleCharacter(BLANK)).toBe(false);
    expect(hasVisibleCharacter('')).toBe(false);
    expect(hasVisibleCharacter(null)).toBe(false);
    expect(hasVisibleCharacter(`${BLANK}.`)).toBe(true);
    expect(hasVisibleCharacter('é')).toBe(true);
    expect(hasVisibleCharacter('e\u0301')).toBe(true);
  });

  it('gives the text trimmed, or nothing when none of it can be seen', () => {
    expect(visibleOrBlank(' a reason ')).toBe('a reason');
    expect(visibleOrBlank(BLANK)).toBe('');
    expect(visibleOrBlank(undefined)).toBe('');
  });
});

describe('every place a reason is required goes by the one function', () => {
  it('a gate comment', () => {
    expect(commentCounts(BLANK)).toBe(false);
    expect(commentCounts('\u3164\u2800\u034f')).toBe(false);
    expect(commentCounts('ok')).toBe(true);
  });

  it('the line that says why no design, or no solution design, is needed', () => {
    for (const what of ['design', 'solution-design']) {
      for (const why of ['\u3164', '\u2800', '\u034f', '\u3164 \u2800']) {
        expect(
          ShapeActSchema.safeParse({ type: 'none-needed', what, why }).success,
          JSON.stringify(why),
        ).toBe(false);
      }
      const said = ShapeActSchema.parse({ type: 'none-needed', what, why: 'A nightly job.' });
      expect(applyShapeAct(null, 'CLAIM-2', said, { by: 'Ana', at: '2026-11-27T09:00:00.000Z' }).ok).toBe(
        true,
      );
    }
  });

  it('the why of a position', () => {
    for (const why of ['\u3164', '\u2800', '\u034f']) {
      expect(PositionWhyRequestSchema.safeParse({ why }).success).toBe(false);
    }
    expect(PositionWhyRequestSchema.safeParse({ why: 'The regulator asked for it.' }).success).toBe(true);
  });

  const started = startSpecification({ key: 'CLAIM-1', examples: [] });
  if (!started.ok) throw new Error(started.reason);
  const by = { actor: 'Ana Lima', now: new Date(Date.UTC(2026, 10, 27, 9)) };
  const apply = (spec: typeof started.spec, op: unknown) => {
    const done = applySpecOperation(spec, SpecOperationSchema.parse(op), by);
    if (!done.ok) throw new Error(done.reason);
    return done.spec;
  };
  const example = { type: 'add-example', title: 'One', given: 'a claim', when: 'x', then: 'y' };

  it('the why of a specification line: one that cannot be seen is no why', () => {
    let spec = apply(started.spec, { ...example, why: '\u3164\u2800' });
    spec = apply(spec, { type: 'add-out-of-scope', text: 'Automatic approval', why: '\u034f' });
    expect(spec.examples.every((e) => !('why' in e))).toBe(true);
    expect(spec.outOfScope.every((o) => !('why' in o))).toBe(true);
    const id = spec.examples.at(-1)?.id;
    spec = apply(spec, { type: 'set-why', on: 'example', id, why: 'A fine.' });
    expect(spec.examples.at(-1)?.why).toBe('A fine.');
    // Written over with what cannot be seen: taken away, never kept as an unseen why.
    spec = apply(spec, { type: 'set-why', on: 'example', id, why: '\u2800' });
    expect('why' in (spec.examples.at(-1) ?? {})).toBe(false);
    spec = apply(spec, { ...example, title: 'Two', when: 'z', why: 'Kept.' });
    const two = spec.examples.at(-1);
    spec = apply(spec, {
      ...example,
      type: 'edit-example',
      id: two?.id,
      title: 'Two',
      when: 'z',
      why: '\u3164',
    });
    expect('why' in (spec.examples.at(-1) ?? {})).toBe(false);
  });

  it('the reason of a decision, where one is given: one that cannot be seen is none', () => {
    const spec = apply(started.spec, {
      type: 'add-decision',
      what: 'Photos only',
      why: '\u3164 \u2800\u034f',
    });
    expect(spec.decisions.at(-1)?.why).toBe('');
  });
});
