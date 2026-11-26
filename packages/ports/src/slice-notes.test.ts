import { describe, expect, it } from 'vitest';
import { PortUnavailableError } from './errors.js';
import {
  answerFor,
  copiedInto,
  type FoundNote,
  gatherSliceNotes,
  lineOfWrite,
  MAX_EXTRA_STORIES,
  notesApart,
  POINTER_MARKER,
  parseStoriesLine,
  pointersWanted,
  storiesLine,
  writeTarget,
} from './index.js';

const T = 'status polling';
const line = (members: string[], title = T, under = members[0] as string) => ({ title, under, members });
let seq = 0;
const note = (on: string, marker: string, over: Partial<FoundNote> = {}): FoundNote => ({
  on,
  marker,
  id: String(++seq),
  text: `${marker} on ${on}`,
  by: 'Ana Lima',
  at: seq,
  recorded: line(['CLAIM-12', 'CLAIM-13']),
  ...over,
});
const world =
  (notes: FoundNote[], gone: string[] = []) =>
  async (story: string) =>
    gone.includes(story) ? ('gone' as const) : notes.filter((one) => one.on === story);
const C = ['CLAIM-12', 'CLAIM-13'];
const gather = (notes: FoundNote[], current = C, title = T) => gatherSliceNotes(title, current, world(notes));

describe('the line a note carries of its slice', () => {
  it('names the title the slice is known by, the key it was shown under and its stories, and reads back exactly', () => {
    const written = storiesLine({ title: T, under: 'CLAIM-12', members: C });
    expect(written).toBe(
      'rangefinder-stories: {"title":"status polling","under":"CLAIM-12","members":["CLAIM-12","CLAIM-13"]}',
    );
    expect(parseStoriesLine(written)).toEqual({ title: T, under: 'CLAIM-12', members: C });
    const part = storiesLine({ title: T, under: 'CLAIM-12', members: C, part: 'abc' });
    expect(parseStoriesLine(part)).toEqual({ title: T, under: 'CLAIM-12', members: C, part: 'abc' });
    for (const bad of [
      'rangefinder-stories: {}',
      'rangefinder-stories: {"under":"CLAIM-12","members":["CLAIM-12"]}',
      'rangefinder-stories: {"title":"","under":"CLAIM-12","members":["CLAIM-12"]}',
      'rangefinder-stories: {"title":"t","under":"CLAIM-12","members":[]}',
      'rangefinder-stories: {"title":"t","under":"not a key","members":["CLAIM-12"]}',
      'rangefinder-stories: {"title":"t","under":"CLAIM-12","members":["CLAIM-12"],"more":1}',
      ' rangefinder-stories: {"title":"t","under":"CLAIM-12","members":["CLAIM-12"]}',
      `rangefinder-stories: {"title":"${'t'.repeat(600)}","under":"CLAIM-12","members":["CLAIM-12"]}`,
      'rangefinder-stories: [',
    ]) {
      expect(parseStoriesLine(bad), bad).toBeNull();
    }
  });
});

describe('a note counts for a slice if and only if it records the slice’s title', () => {
  const counted = async (notes: FoundNote[], current = C, title = T) =>
    (await gather(notes, current, title)).notes.filter((one) => one.counted).map((one) => one.text);

  it('whatever its stories were then, wherever it is, and whenever it was written', async () => {
    expect(
      await counted([
        note('CLAIM-12', 'plan', { text: 'lead', recorded: line(['CLAIM-12', 'CLAIM-13']) }),
        note('CLAIM-13', 'plan', { text: 'alone then', recorded: line(['CLAIM-13']) }),
        note('CLAIM-13', 'flag', { text: 'other members', recorded: line(['CLAIM-4', 'CLAIM-99']) }),
      ]),
    ).toEqual(['lead', 'alone then', 'other members']);
  });

  it('a note made under another title never counts: not on a member, not on the lead, not with the same stories, not newer', async () => {
    expect(
      await counted([
        note('CLAIM-12', 'plan', { recorded: line(C, 'export claims'), at: 999 }),
        note('CLAIM-13', 'flag', { recorded: line(['CLAIM-13'], 'export claims') }),
        note('CLAIM-13', 'gate-log', { recorded: line(C, 'Status Polling') }),
      ]),
    ).toEqual([]);
  });

  it('a note with no line counts on a story that is alone in its slice, and never on a story of several', async () => {
    const keyed = note('CLAIM-12', 'flag', { recorded: null, text: 'x\n{"sliceKey":"CLAIM-12"}' });
    const keyless = note('CLAIM-12', 'gate-log', { recorded: null, text: 'a line' });
    const foreign = note('CLAIM-12', 'plan', { recorded: null, text: '{"sliceKey":"CLAIM-99"}' });
    expect(await counted([keyed, keyless, foreign], ['CLAIM-12'])).toEqual([keyed.text, keyless.text]);
    expect(await counted([keyed, keyless, foreign], C)).toEqual([]);
  });
});

describe('gathering', () => {
  it('follows the stories that counted notes and pointers name, though they are no longer the slice’s, and counts their notes by title', async () => {
    const notes = [
      note('CLAIM-13', POINTER_MARKER, { recorded: line(['CLAIM-12', 'CLAIM-13']) }),
      note('CLAIM-12', 'flag', { recorded: line(['CLAIM-12', 'CLAIM-13']) }),
      note('CLAIM-12', 'plan', { recorded: line(['CLAIM-12'], 'another title') }),
    ];
    const asked: string[] = [];
    const g = await gatherSliceNotes(T, ['CLAIM-13', 'CLAIM-14'], async (story) => {
      asked.push(story);
      return world(notes)(story);
    });
    expect(asked).toEqual(['CLAIM-13', 'CLAIM-14', 'CLAIM-12']);
    expect(g.extra).toEqual(['CLAIM-12']);
    expect(answerFor(g, 'flag')?.stories).toMatchObject({ on: 'CLAIM-12', left: ['CLAIM-12'] });
    expect(answerFor(g, 'plan')).toBeNull();
    // A pointer is never a record: no reader is answered with it as a note of a kind.
    expect(notesApart(g).left).toEqual(['CLAIM-12']);
  });

  it('a note that does not count names nobody', async () => {
    const asked: string[] = [];
    await gatherSliceNotes(T, C, async (story) => {
      asked.push(story);
      return world([note('CLAIM-12', 'plan', { recorded: line(['CLAIM-40', 'CLAIM-41'], 'other') })])(story);
    });
    expect(asked).toEqual(C);
  });

  it('no further than two steps and five stories, and says when there were more', async () => {
    const chain = [
      note('CLAIM-10', 'plan', { recorded: line(['CLAIM-9', 'CLAIM-10']) }),
      note('CLAIM-9', 'plan', { recorded: line(['CLAIM-8', 'CLAIM-9']) }),
      note('CLAIM-8', 'plan', { recorded: line(['CLAIM-7', 'CLAIM-8']) }),
    ];
    const far = await gather(chain, ['CLAIM-10']);
    expect(far.extra).toEqual(['CLAIM-9', 'CLAIM-8']);
    expect(far.over).toBe(true);
    const many = Array.from({ length: 8 }, (_, i) => `CLAIM-${20 + i}`);
    const wide = await gather(
      [note('CLAIM-10', 'plan', { recorded: line(['CLAIM-10', ...many]) })],
      ['CLAIM-10'],
    );
    expect(wide.extra).toHaveLength(MAX_EXTRA_STORIES);
    expect(wide.over).toBe(true);
  });

  it('two notes of one kind on one story, under two titles, are two notes: each counts only for its own', async () => {
    const mine = note('CLAIM-12', 'plan', { text: 'this slice’s' });
    const theirs = note('CLAIM-12', 'plan', {
      text: 'made under another title',
      recorded: line(C, 'export claims'),
    });
    const g = await gather([theirs, mine]);
    expect(answerFor(g, 'plan')?.text).toBe('this slice’s');
    expect(notesApart(g).notCounted).toEqual([
      expect.objectContaining({ on: 'CLAIM-12', marker: 'plan', title: 'export claims', id: theirs.id }),
    ]);
  });
});

describe('the answer for one kind', () => {
  it('the one written last, with every other counted one, its story and its id, newest first; a tie goes to the earlier story', async () => {
    const older = note('CLAIM-12', 'plan', { at: 10, text: 'old' });
    const newer = note('CLAIM-13', 'plan', { at: 20, text: 'new', by: 'Sam Okoro' });
    const answer = answerFor(await gather([older, newer]), 'plan');
    expect(answer).toMatchObject({ text: 'new', by: 'Sam Okoro' });
    expect(answer?.stories).toMatchObject({
      on: 'CLAIM-13',
      id: newer.id,
      members: C,
      also: ['CLAIM-12'],
      others: [{ on: 'CLAIM-12', id: older.id, text: 'old', by: 'Ana Lima', at: new Date(10).toISOString() }],
    });
    const tie = await gather([note('CLAIM-13', 'plan', { at: 0 }), note('CLAIM-12', 'plan', { at: 0 })]);
    expect(answerFor(tie, 'plan')?.stories?.on).toBe('CLAIM-12');
  });
});

describe('where a note is written', () => {
  const refused = (work: () => unknown) => {
    try {
      work();
    } catch (error) {
      return error as { code?: string; reason?: string };
    }
    throw new Error('was not refused');
  };

  it('with none of the kind, a new one on the story the slice is shown under', async () => {
    expect(writeTarget(await gather([]), 'plan')).toEqual({ on: 'CLAIM-12', replace: null });
  });

  it('one thing at a time: in place of the newest counted one, where it is', async () => {
    const g = await gather([
      note('CLAIM-12', 'plan', { at: 10, id: 'old' }),
      note('CLAIM-13', 'plan', { at: 20, id: 'new' }),
    ]);
    expect(writeTarget(g, 'plan')).toEqual({ on: 'CLAIM-13', replace: 'new' });
  });

  it('a list: on the story the slice is shown under, in place of its own counted note there', async () => {
    const lead = note('CLAIM-12', 'gate-log', { at: 10, id: 'lead' });
    const other = note('CLAIM-13', 'gate-log', { at: 20, id: 'other' });
    expect(writeTarget(await gather([lead, other]), 'gate-log', { union: true })).toEqual({
      on: 'CLAIM-12',
      replace: 'lead',
    });
    expect(writeTarget(await gather([other]), 'gate-log', { union: true })).toEqual({
      on: 'CLAIM-12',
      replace: null,
    });
    // A note there that the kind could not read is spared: the list gets a note of its own beside it.
    expect(writeTarget(await gather([lead, other]), 'gate-log', { union: true, spare: ['lead'] })).toEqual({
      on: 'CLAIM-12',
      replace: null,
    });
  });

  it('a note made under another title is never in the way and never written over: the slice’s goes beside it', async () => {
    const theirs = note('CLAIM-12', 'plan', { id: 'theirs', recorded: line(['CLAIM-12'], 'export claims') });
    const old = note('CLAIM-12', 'flag', { id: 'legacy', recorded: null });
    const g = await gather([theirs, old]);
    expect(writeTarget(g, 'plan')).toEqual({ on: 'CLAIM-12', replace: null });
    expect(writeTarget(g, 'flag', { union: true })).toEqual({ on: 'CLAIM-12', replace: null });
  });

  it('a part of a kind (an approval, by the plan it is of) is replaced only by the same part, and is made beside what it belongs to', async () => {
    const one = note('CLAIM-13', 'plan-approval', { id: 'a1', recorded: { ...line(C), part: 'hash-one' } });
    const g = await gather([one]);
    expect(writeTarget(g, 'plan-approval', { part: 'hash-one' })).toEqual({ on: 'CLAIM-13', replace: 'a1' });
    expect(writeTarget(g, 'plan-approval', { part: 'hash-two', beside: 'CLAIM-13' })).toEqual({
      on: 'CLAIM-13',
      replace: null,
    });
    expect(writeTarget(g, 'plan-approval', { part: 'hash-two' })).toEqual({ on: 'CLAIM-12', replace: null });
  });

  it('the newest on a story that has left: a new note on the lead when it holds none of its own, never over an older one there', async () => {
    const pointer = note('CLAIM-13', POINTER_MARKER, { recorded: line(['CLAIM-9', ...C]) });
    const left = note('CLAIM-9', 'plan', { at: 50 });
    expect(writeTarget(await gather([pointer, left]), 'plan')).toEqual({ on: 'CLAIM-12', replace: null });
    const g = await gather([pointer, left, note('CLAIM-12', 'plan', { at: 10 })]);
    const error = refused(() => writeTarget(g, 'plan'));
    expect(error.code).toBe('not_the_newest');
    expect(error.reason).toMatch(/CLAIM-12 holds an older note.*CLAIM-9/);
  });

  it('a person’s choice names exactly one note of the slice’s own on one of its stories', async () => {
    const theirs = note('CLAIM-13', 'plan', { id: 'own', recorded: line(['CLAIM-13'], 'export claims') });
    const g = await gather([note('CLAIM-12', 'plan', { id: 'old' }), theirs]);
    expect(writeTarget(g, 'plan', { replace: { on: 'CLAIM-12', id: 'old' } })).toEqual({
      on: 'CLAIM-12',
      replace: 'old',
    });
    // One that records another title is never written again in place: that would re-home it.
    expect(refused(() => writeTarget(g, 'plan', { replace: { on: 'CLAIM-13', id: 'own' } })).code).toBe(
      'changed_since_read',
    );
    expect(refused(() => writeTarget(g, 'plan', { replace: { on: 'CLAIM-13', id: 'nope' } })).code).toBe(
      'no_such_note',
    );
    expect(refused(() => writeTarget(g, 'flag', { replace: { on: 'CLAIM-13', id: 'own' } })).code).toBe(
      'no_such_note',
    );
    expect(refused(() => writeTarget(g, 'plan', { replace: { on: 'CLAIM-99', id: 'own' } })).code).toBe(
      'no_such_note',
    );
  });
});

describe('pointers', () => {
  it('every other story of a slice of several is to hold one naming every story known; one that already does is left alone', async () => {
    const g = await gather([note('CLAIM-12', 'plan')], ['CLAIM-12', 'CLAIM-13', 'CLAIM-14']);
    expect(pointersWanted(g, 'CLAIM-12')).toEqual([
      { on: 'CLAIM-13', replace: null, members: ['CLAIM-12', 'CLAIM-13', 'CLAIM-14'] },
      { on: 'CLAIM-14', replace: null, members: ['CLAIM-12', 'CLAIM-13', 'CLAIM-14'] },
    ]);
    const held = note('CLAIM-13', POINTER_MARKER, {
      id: 'p',
      recorded: line(['CLAIM-12', 'CLAIM-13', 'CLAIM-14']),
    });
    const again = await gather([held], ['CLAIM-12', 'CLAIM-13', 'CLAIM-14']);
    expect(pointersWanted(again, 'CLAIM-12').map((one) => one.on)).toEqual(['CLAIM-14']);
  });

  it('a pointer is written again only when the stories it names have grown, and keeps naming a story that has left', async () => {
    const held = note('CLAIM-13', POINTER_MARKER, { id: 'p', recorded: line(['CLAIM-12', 'CLAIM-13']) });
    const g = await gather([held], ['CLAIM-13', 'CLAIM-14']);
    expect(g.extra).toEqual(['CLAIM-12']);
    expect(pointersWanted(g, 'CLAIM-14')).toEqual([
      { on: 'CLAIM-13', replace: 'p', members: ['CLAIM-13', 'CLAIM-14', 'CLAIM-12'] },
    ]);
  });

  it('a slice of one story needs none', async () => {
    expect(pointersWanted(await gather([], ['CLAIM-12']), 'CLAIM-12')).toEqual([]);
  });
});

describe('third pass: copies, several notes of a kind on one story, and notes from before grouping', () => {
  it('the line can say when the record was made, who took it up, and which notes it was copied from', () => {
    const full = {
      title: T,
      under: 'CLAIM-12',
      members: C,
      at: 1_700_000_000_000,
      taken: { by: 'Ana Lima', on: '2026-11-26' },
      of: ['CLAIM-12#10001', 'CLAIM-13#10002'],
    };
    expect(parseStoriesLine(storiesLine(full))).toEqual(full);
    for (const bad of [
      { ...full, at: -1 },
      { ...full, at: 'yesterday' },
      { ...full, taken: { by: 'Ana' } },
      { ...full, taken: { by: 'Ana', on: 'not a day' } },
      { ...full, of: ['no id'] },
      { ...full, of: Array.from({ length: 101 }, (_, i) => `CLAIM-1#${i}`) },
    ]) {
      expect(parseStoriesLine(`rangefinder-stories: ${JSON.stringify(bad)}`), JSON.stringify(bad)).toBeNull();
    }
  });

  it('every note of a kind and title on one story is kept, not only the oldest: the newest is the answer and the other is given', async () => {
    const gathered = await gather([
      note('CLAIM-12', 'flag', { id: 'damaged', text: 'typed over', at: 1 }),
      note('CLAIM-12', 'flag', { id: 'good', text: 'good', at: 2 }),
    ]);
    expect(gathered.notes.map((one) => one.id)).toEqual(['damaged', 'good']);
    const answer = answerFor(gathered, 'flag');
    expect(answer?.text).toBe('good');
    expect(answer?.stories?.others?.map((one) => [one.on, one.id])).toEqual([['CLAIM-12', 'damaged']]);
    // A write that spares the damaged one replaces the good one, and with only the damaged one makes a new note.
    expect(writeTarget(gathered, 'flag', { union: true, spare: ['damaged'] })).toEqual({
      on: 'CLAIM-12',
      replace: 'good',
    });
    const only = await gather([note('CLAIM-12', 'flag', { id: 'damaged' })]);
    for (const how of [{ union: true }, {}]) {
      expect(writeTarget(only, 'flag', { ...how, spare: ['damaged'] })).toEqual({
        on: 'CLAIM-12',
        replace: null,
      });
    }
  });

  it('a record’s own time, where its line says one, orders it: a copy written today of a plan made long ago is not the newest', async () => {
    const gathered = await gather([
      note('CLAIM-12', 'plan', { id: 'own', text: 'made by the slice', at: 500 }),
      note('CLAIM-13', 'plan', {
        id: 'copy',
        text: 'copied today',
        at: 9_000,
        recorded: { ...line(C), at: 100 },
      }),
    ]);
    expect(answerFor(gathered, 'plan')?.text).toBe('made by the slice');
    expect(answerFor(gathered, 'plan')?.stories?.others?.[0]).toMatchObject({ id: 'copy' });
  });

  it('a note from before grouping on a story alone counts until the slice has a note of its kind under its title; a story with no platform keeps its own', async () => {
    const old = note('CLAIM-13', 'plan', { id: 'old', recorded: null });
    const alone = await gather([old], ['CLAIM-13']);
    expect(answerFor(alone, 'plan')?.text).toBe('plan on CLAIM-13');
    // Another kind under the title, or a pointer, changes nothing for the plan.
    const since = await gather(
      [
        old,
        note('CLAIM-13', 'flag', { recorded: line(['CLAIM-13']) }),
        note('CLAIM-13', POINTER_MARKER, { recorded: line(C) }),
      ],
      ['CLAIM-13'],
    );
    expect(answerFor(since, 'plan')?.text).toBe('plan on CLAIM-13');
    const planned = await gather(
      [old, note('CLAIM-13', 'plan', { id: 'new', recorded: line(['CLAIM-13']) })],
      ['CLAIM-13'],
    );
    expect(answerFor(planned, 'plan')?.stories?.id).toBe('new');
    expect(notesApart(planned).notCounted.map((one) => [one.id, one.title])).toEqual([['old', null]]);
    // A story whose title names no platform is its ticket: its old notes stay its own beside new ones.
    const plain = await gather(
      [old, note('CLAIM-13', 'plan', { id: 'new', at: 0, recorded: line(['CLAIM-13'], '=CLAIM-13') })],
      ['CLAIM-13'],
      '=CLAIM-13',
    );
    expect(answerFor(plain, 'plan')?.stories?.others?.map((one) => one.id) ?? []).toContain('new');
  });

  it('a note that is not counted is said to be taken up once a counted note says it was copied from it', async () => {
    const other = { ...line(C), title: 'status poling' };
    const gathered = await gather([
      note('CLAIM-12', 'plan', { id: 'a', recorded: other }),
      note('CLAIM-13', 'flag', { id: 'b', recorded: other }),
      note('CLAIM-12', 'plan', { id: 'c', recorded: { ...line(C), of: ['CLAIM-12#a'] } }),
    ]);
    expect(notesApart(gathered).notCounted.map((one) => [one.id, one.taken])).toEqual([
      ['a', true],
      ['b', false],
    ]);
  });

  it('what a note was copied from is carried when it is written again', async () => {
    const gathered = await gather([
      note('CLAIM-12', 'gate-log', { id: 'log', recorded: { ...line(C), of: ['CLAIM-13#9'] } }),
    ]);
    expect(copiedInto(gathered, 'log')).toEqual(['CLAIM-13#9']);
    expect(copiedInto(gathered, null)).toEqual([]);
  });
});

describe('third pass: a story the notes name that cannot be read', () => {
  const pointer = note('CLAIM-13', POINTER_MARKER, { recorded: line(['CLAIM-12', 'CLAIM-13']) });
  it('one that is not there is said to be gone, and nothing else changes', async () => {
    const gathered = await gatherSliceNotes(T, ['CLAIM-13'], world([pointer], ['CLAIM-12']));
    expect(gathered.gone).toEqual(['CLAIM-12']);
    expect(gathered.unreadable).toEqual([]);
    expect(notesApart(gathered)).toMatchObject({ gone: ['CLAIM-12'], unreadable: [] });
    expect(writeTarget(gathered, 'gate-log', { union: true })).toEqual({ on: 'CLAIM-13', replace: null });
  });

  it('one the tracker fails on is said to be unreadable: the rest is read, and a list is not written while it is so', async () => {
    const own = note('CLAIM-13', 'gate-log', { id: 'own' });
    const load = async (story: string) => {
      if (story === 'CLAIM-12') throw new PortUnavailableError('tracker');
      return [pointer, own];
    };
    const gathered = await gatherSliceNotes(T, ['CLAIM-13'], load);
    expect(gathered.unreadable).toEqual(['CLAIM-12']);
    expect(answerFor(gathered, 'gate-log')?.text).toBe('gate-log on CLAIM-13');
    expect(() => writeTarget(gathered, 'gate-log', { union: true })).toThrow(
      /CLAIM-12 is named as part of this slice and could not be read/,
    );
    // One thing at a time is still written: nothing of it is on a story that could not be read, as far as is known.
    expect(writeTarget(gathered, 'plan', {})).toEqual({ on: 'CLAIM-13', replace: null });
    // One of the slice's own stories failing is not passed over.
    await expect(gatherSliceNotes(T, ['CLAIM-12', 'CLAIM-13'], load)).rejects.toBeInstanceOf(
      PortUnavailableError,
    );
  });
});

describe('fourth pass', () => {
  it('a note is written again in place only when it counts for the slice at the moment of writing: one that records another title is refused, as changed', async () => {
    const other = note('CLAIM-12', 'plan', { id: 'p', recorded: { ...line(C), title: 'status poling' } });
    const gathered = await gather([other]);
    expect(() => writeTarget(gathered, 'plan', { replace: { on: 'CLAIM-12', id: 'p' } })).toThrow(
      /What this was made from is no longer what the slice holds/,
    );
    const own = await gather([note('CLAIM-12', 'plan', { id: 'p' })]);
    expect(writeTarget(own, 'plan', { replace: { on: 'CLAIM-12', id: 'p' } })).toEqual({
      on: 'CLAIM-12',
      replace: 'p',
    });
  });

  it('a note from before grouping counts, kind by kind, until the slice has a note of that kind under its title; no other kind affects it', async () => {
    const old = (marker: string, id: string) =>
      note('CLAIM-13', marker, { id, recorded: null, text: `old ${marker}` });
    const titled = (marker: string) => note('CLAIM-13', marker, { recorded: line(['CLAIM-13']) });
    const legacy = [old('plan', 'p'), old('plan-approval', 'a'), old('gate-log', 'g')];
    const kinds = async (notes: FoundNote[]) => {
      const gathered = await gather(notes, ['CLAIM-13']);
      return Object.fromEntries(
        ['plan', 'plan-approval', 'gate-log'].map((marker) => [
          marker,
          answerFor(gathered, marker)?.text ?? null,
        ]),
      );
    };
    const all = { plan: 'old plan', 'plan-approval': 'old plan-approval', 'gate-log': 'old gate-log' };
    expect(await kinds(legacy)).toEqual(all);
    // A flag step, a pointer: nothing to do with a plan, an approval or the log.
    expect(await kinds([...legacy, titled('flag'), titled(POINTER_MARKER)])).toEqual(all);
    // An approval under the title: the old approval is no longer counted; the old plan still is.
    expect(await kinds([...legacy, titled('plan-approval')])).toMatchObject({
      plan: 'old plan',
      'gate-log': 'old gate-log',
    });
    // A plan under the title: the old plan is an offer, and its approval goes with it.
    expect(await kinds([...legacy, titled('plan')])).toEqual({
      plan: 'plan on CLAIM-13',
      'plan-approval': null,
      'gate-log': 'old gate-log',
    });
  });

  it('a first write of a kind under the title leaves the note from before grouping as it is: a new note goes beside it and says it carries it', async () => {
    const old = note('CLAIM-13', 'gate-log', { id: 'g', recorded: null });
    const gathered = await gather([old], ['CLAIM-13']);
    expect(writeTarget(gathered, 'gate-log', { union: true })).toEqual({ on: 'CLAIM-13', replace: null });
    expect(writeTarget(gathered, 'plan', {})).toEqual({ on: 'CLAIM-13', replace: null });
    expect(
      lineOfWrite(
        gathered,
        null,
        { under: 'CLAIM-13', union: true, marker: 'gate-log' },
        { name: 'Ana', today: '2026-11-26' },
      ).of,
    ).toEqual(['CLAIM-13#g']);
    // A story with no platform is its ticket: its own note is replaced where it is, as always.
    const plain = await gather([old], ['CLAIM-13'], '=CLAIM-13');
    expect(writeTarget(plain, 'gate-log', { union: true })).toEqual({ on: 'CLAIM-13', replace: 'g' });
  });
});
