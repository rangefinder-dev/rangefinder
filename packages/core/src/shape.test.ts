import { describe, expect, it } from 'vitest';
import {
  applyFeatureShapeAct,
  applyShapeAct,
  FeatureShapeNoteSchema,
  MAX_EARLIER_SHAPE_LINKS,
  MAX_TIME_BOX_DAYS,
  READY_CONDITION_IDS,
  readyConditions,
  ShapeActSchema,
  type ShapeNote,
  ShapeNoteSchema,
  shapeNoteLines,
  shapeReadyConditions,
  timeBoxStatus,
} from './index.js';

const who = (at: string) => ({ by: 'Ana Lima', at });
const AT = '2026-11-27T09:00:00.000Z';
const act = (note: ShapeNote | null, input: unknown, at = AT) => {
  const done = applyShapeAct(note, 'CLAIM-2', ShapeActSchema.parse(input), who(at));
  if (!done.ok) throw new Error(done.reason);
  return done.note;
};

describe('the shape note of a slice', () => {
  it('holds a link to the design and one to the solution design, each a https address with an optional short label', () => {
    let note = act(null, {
      type: 'set-link',
      what: 'design',
      url: 'https://design.example/claim-photo',
      label: 'Claim photo screens',
    });
    note = act(note, { type: 'set-link', what: 'solution-design', url: 'https://wiki.example/x/solution' });
    expect(ShapeNoteSchema.parse(note)).toEqual({
      version: 1,
      sliceKey: 'CLAIM-2',
      design: {
        url: 'https://design.example/claim-photo',
        label: 'Claim photo screens',
        by: 'Ana Lima',
        at: AT,
      },
      solutionDesign: { url: 'https://wiki.example/x/solution', by: 'Ana Lima', at: AT },
      by: 'Ana Lima',
      at: AT,
    });
  });

  it.each([
    'http://design.example/a',
    'javascript:alert(1)',
    'https://user@design.example/a',
    '/relative',
    'https://design.example/a b',
    `https://design.example/${'a'.repeat(600)}`,
  ])('refuses %s as a link: only an absolute https address, by the same rule as every other link', (url) => {
    expect(ShapeActSchema.safeParse({ type: 'set-link', what: 'design', url }).success).toBe(false);
  });

  it('refuses a label or a name longer than 80 characters, or on more than one line, whole', () => {
    const url = 'https://design.example/a';
    expect(
      ShapeActSchema.safeParse({ type: 'set-link', what: 'design', url, label: 'a'.repeat(81) }).success,
    ).toBe(false);
    expect(ShapeActSchema.safeParse({ type: 'set-link', what: 'design', url, label: 'a\nb' }).success).toBe(
      false,
    );
    expect(
      ShapeActSchema.safeParse({ type: 'set-name', role: 'designer', name: 'a'.repeat(81) }).success,
    ).toBe(false);
    expect(
      ShapeActSchema.safeParse({ type: 'set-name', role: 'designer', name: 'a'.repeat(80) }).success,
    ).toBe(true);
  });

  it('keeps a replaced link, newest first, the last five: who had set it and when, and a sixth lets the oldest go and says so', () => {
    let note: ShapeNote | null = null;
    let dropped = false;
    for (let i = 1; i <= 7; i += 1) {
      const done = applyShapeAct(
        note,
        'CLAIM-2',
        ShapeActSchema.parse({ type: 'set-link', what: 'design', url: `https://design.example/v${i}` }),
        { by: i % 2 ? 'Ana Lima' : 'Ben Okoro', at: `2026-11-2${i}T09:00:00.000Z` },
      );
      if (!done.ok) throw new Error(done.reason);
      note = done.note;
      dropped = done.dropped;
      expect([i, dropped]).toEqual([i, i === 7]);
    }
    expect(note?.design).toMatchObject({ url: 'https://design.example/v7', by: 'Ana Lima' });
    expect(note?.earlier).toHaveLength(MAX_EARLIER_SHAPE_LINKS);
    expect(note?.earlier?.[0]).toEqual({
      what: 'design',
      url: 'https://design.example/v6',
      by: 'Ben Okoro',
      at: '2026-11-26T09:00:00.000Z',
      until: '2026-11-27T09:00:00.000Z',
    });
    expect(note?.earlier?.at(-1)?.url).toBe('https://design.example/v2');
  });

  it('says in a line why no design is needed, in place of a link; the link it replaces is kept as an earlier one', () => {
    let note = act(null, { type: 'set-link', what: 'design', url: 'https://design.example/a' });
    note = act(note, { type: 'none-needed', what: 'design', why: 'No user interface: a nightly job.' });
    expect(note.design).toBeUndefined();
    expect(note.designNotNeeded).toBe('No user interface: a nightly job.');
    expect(note.earlier).toHaveLength(1);
    // And a link set afterwards takes the line away: a slice has the one or the other.
    note = act(note, { type: 'set-link', what: 'design', url: 'https://design.example/b' });
    expect(note.designNotNeeded).toBeUndefined();
    expect(note.earlier).toHaveLength(1);
    note = act(note, { type: 'clear', what: 'design' });
    expect([note.design, note.designNotNeeded]).toEqual([undefined, undefined]);
    expect(note.earlier).toHaveLength(2);
  });

  it('holds the designer and the technical lead as names typed, and a blank name takes one away', () => {
    let note = act(null, { type: 'set-name', role: 'designer', name: '  Dee Okafor ' });
    note = act(note, { type: 'set-name', role: 'technical-lead', name: 'Raj Patel' });
    expect([note.designer, note.technicalLead]).toEqual(['Dee Okafor', 'Raj Patel']);
    note = act(note, { type: 'set-name', role: 'designer', name: '' });
    expect(note.designer).toBeUndefined();
    expect(note.technicalLead).toBe('Raj Patel');
  });

  it('refuses an act that changes nothing, so no note is written for it', () => {
    const note = act(null, { type: 'set-link', what: 'design', url: 'https://design.example/a' });
    expect(
      applyShapeAct(
        note,
        'CLAIM-2',
        ShapeActSchema.parse({ type: 'set-link', what: 'design', url: 'https://design.example/a' }),
        who(AT),
      ).ok,
    ).toBe(false);
    expect(
      applyShapeAct(null, 'CLAIM-2', ShapeActSchema.parse({ type: 'clear', what: 'design' }), who(AT)).ok,
    ).toBe(false);
  });

  it('is read by people on the ticket: one line for each thing it holds, in plain words', () => {
    let note = act(null, {
      type: 'set-link',
      what: 'design',
      url: 'https://design.example/v1',
      label: 'First go',
    });
    note = act(
      note,
      {
        type: 'set-link',
        what: 'design',
        url: 'https://design.example/claim-photo',
        label: 'Claim photo screens',
      },
      '2026-11-28T09:00:00.000Z',
    );
    note = act(note, {
      type: 'none-needed',
      what: 'solution-design',
      why: 'It reuses the upload service as it is.',
    });
    note = act(note, { type: 'set-name', role: 'designer', name: 'Dee Okafor' });
    note = act(note, { type: 'set-name', role: 'technical-lead', name: 'Raj Patel' });
    expect(shapeNoteLines(note)).toEqual({
      summary: 'Shape of CLAIM-2. Kept by Rangefinder: change it there, not here.',
      more: [
        'Design: Claim photo screens https://design.example/claim-photo',
        'Solution design: none needed. It reuses the upload service as it is.',
        'Designer: Dee Okafor',
        'Technical lead: Raj Patel',
        'Earlier links, newest first:',
        '- Design until 2026-11-28: First go https://design.example/v1 (set by Ana Lima on 2026-11-27)',
      ],
    });
  });
});

describe('the shape note of a feature', () => {
  const feature = (note: Parameters<typeof applyFeatureShapeAct>[0], input: unknown, at = AT) => {
    const done = applyFeatureShapeAct(note, 'CLAIM-101', input as never, who(at));
    if (!done.ok) throw new Error(done.reason);
    return done.note;
  };
  it('holds a link to the journey and links to decision records, at most ten, none twice', () => {
    let note = feature(null, {
      type: 'set-journey',
      url: 'https://wiki.example/journey',
      label: 'Claim journey',
    });
    note = feature(note, {
      type: 'add-decision-record',
      url: 'https://wiki.example/adr/7',
      label: 'ADR 7: photos are kept for a year',
    });
    expect(FeatureShapeNoteSchema.parse(note)).toMatchObject({
      version: 1,
      featureKey: 'CLAIM-101',
      journey: { url: 'https://wiki.example/journey', label: 'Claim journey' },
      decisionRecords: [{ url: 'https://wiki.example/adr/7', label: 'ADR 7: photos are kept for a year' }],
    });
    expect(
      applyFeatureShapeAct(
        note,
        'CLAIM-101',
        { type: 'add-decision-record', url: 'https://wiki.example/adr/7' },
        who(AT),
      ).ok,
    ).toBe(false);
    for (let i = 0; i < 9; i += 1)
      note = feature(note, { type: 'add-decision-record', url: `https://wiki.example/adr/1${i}` });
    const eleventh = applyFeatureShapeAct(
      note,
      'CLAIM-101',
      { type: 'add-decision-record', url: 'https://wiki.example/adr/99' },
      who(AT),
    );
    expect(eleventh).toEqual({
      ok: false,
      reason: 'A feature holds at most 10 decision records. Remove one first.',
    });
    note = feature(note, { type: 'remove-decision-record', url: 'https://wiki.example/adr/7' });
    expect(note.decisionRecords).toHaveLength(9);
    expect(note.earlier?.[0]).toMatchObject({ what: 'decision-record', url: 'https://wiki.example/adr/7' });
  });
});

describe('the two ready conditions that come from the shape', () => {
  it('there are eight ready conditions, the last two being that the slice has a design and has a solution design', () => {
    expect(READY_CONDITION_IDS).toEqual([
      'perspectives',
      'examples',
      'out-of-scope',
      'open-questions',
      'scenarios',
      'why',
      'design',
      'solution-design',
    ]);
    expect(readyConditions(null, null).map((c) => [c.id, c.met])).toEqual(
      READY_CONDITION_IDS.map((id) => [id, false]),
    );
  });

  it('has a design: met by a link, or by a line saying why none is needed; not met with neither, and it says what to do', () => {
    expect(shapeReadyConditions(null)).toEqual([
      {
        id: 'design',
        met: false,
        reason:
          'No design is linked, and nothing says why none is needed. Link the design, or say in a line why this slice needs none.',
      },
      {
        id: 'solution-design',
        met: false,
        reason:
          'No solution design is linked, and nothing says why none is needed. Link the solution design, or say in a line why this slice needs none.',
      },
    ]);
    let note = act(null, {
      type: 'set-link',
      what: 'design',
      url: 'https://design.example/claim-photo',
      label: 'Claim photo screens',
    });
    note = act(note, {
      type: 'none-needed',
      what: 'solution-design',
      why: 'It reuses the upload service as it is.',
    });
    expect(shapeReadyConditions(note)).toEqual([
      { id: 'design', met: true, reason: 'A design is linked: Claim photo screens.' },
      {
        id: 'solution-design',
        met: true,
        reason:
          'No solution design is linked. The shape note says why none is needed: "It reuses the upload service as it is."',
      },
    ]);
    // With no label the link is named by its host, which is all that is known of it: nothing is fetched.
    expect(
      shapeReadyConditions(
        act(null, { type: 'set-link', what: 'design', url: 'https://design.example/x' }),
      )[0]?.reason,
    ).toBe('A design is linked: design.example.');
  });

  it('a shape note that could not be read meets neither, and says that', () => {
    expect(shapeReadyConditions('unreadable').map((c) => [c.met, c.reason])).toEqual([
      [
        false,
        'The shape note on this slice could not be read, so it is not known whether a design is linked.',
      ],
      [
        false,
        'The shape note on this slice could not be read, so it is not known whether a solution design is linked.',
      ],
    ]);
  });
});

describe('a spike time box', () => {
  const actor = { by: 'Ana Lima', at: '2026-12-01T09:00:00.000Z' };

  it('is set from the day of the act, keeps that day when the days change, and is taken away', () => {
    const first = applyShapeAct(null, 'CLAIM-15', { type: 'set-time-box', days: 2 }, actor);
    if (!first.ok) throw new Error('refused');
    expect(first.note.timeBox).toMatchObject({ days: 2, startedOn: '2026-12-01' });
    const later = { by: 'Raj Patel', at: '2026-12-02T09:00:00.000Z' };
    const changed = applyShapeAct(first.note, 'CLAIM-15', { type: 'set-time-box', days: 4 }, later);
    if (!changed.ok) throw new Error('refused');
    expect(changed.note.timeBox).toMatchObject({ days: 4, startedOn: '2026-12-01', by: 'Raj Patel' });
    expect(applyShapeAct(changed.note, 'CLAIM-15', { type: 'set-time-box', days: 4 }, later).ok).toBe(false);
    const cleared = applyShapeAct(changed.note, 'CLAIM-15', { type: 'clear-time-box' }, later);
    if (!cleared.ok) throw new Error('refused');
    expect(cleared.note.timeBox).toBeUndefined();
    expect(applyShapeAct(cleared.note, 'CLAIM-15', { type: 'clear-time-box' }, later).ok).toBe(false);
  });

  it('reads elapsed against the box and advises, never more', () => {
    const box = { days: 3, startedOn: '2026-12-01' };
    expect(timeBoxStatus(box, '2026-12-01')).toMatchObject({ elapsedDays: 0, state: 'within' });
    expect(timeBoxStatus(box, '2026-12-01').said).toContain('3 days left');
    expect(timeBoxStatus(box, '2026-12-04')).toMatchObject({ elapsedDays: 3, state: 'last-day' });
    const over = timeBoxStatus(box, '2026-12-05');
    expect(over).toMatchObject({ elapsedDays: 4, state: 'over' });
    expect(over.said).toContain('1 day over the box');
    // A day before it began is never negative.
    expect(timeBoxStatus(box, '2026-11-20').elapsedDays).toBe(0);
  });

  it('the note line says the box, and a box of 0 or over the maximum is not a box', () => {
    const made = applyShapeAct(null, 'CLAIM-15', { type: 'set-time-box', days: 1 }, actor);
    if (!made.ok) throw new Error('refused');
    expect(shapeNoteLines(made.note).more).toContain('Time box: 1 day from 2026-12-01');
    expect(ShapeActSchema.safeParse({ type: 'set-time-box', days: 0 }).success).toBe(false);
    expect(ShapeActSchema.safeParse({ type: 'set-time-box', days: MAX_TIME_BOX_DAYS + 1 }).success).toBe(
      false,
    );
  });
});
