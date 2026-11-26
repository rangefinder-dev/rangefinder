import { describe, expect, it } from 'vitest';
import {
  answerFor,
  type FoundNote,
  gatherSliceNotes,
  MAX_EXTRA_STORIES,
  noteCounts,
  parseStoriesLine,
  recordedFor,
  storiesLine,
  writeTarget,
} from './index.js';

const line = (under: string, members: string[]) => ({ under, members });
let seq = 0;
const note = (on: string, marker: string, over: Partial<FoundNote> = {}): FoundNote => ({
  on,
  marker,
  id: String(++seq),
  text: `${marker} on ${on}`,
  by: 'Ana Lima',
  at: seq,
  recorded: null,
  ...over,
});
const world =
  (notes: FoundNote[], gone: string[] = []) =>
  async (story: string) =>
    gone.includes(story) ? ('gone' as const) : notes.filter((one) => one.on === story);

describe('the line a note carries of its slice’s stories', () => {
  it('reads back what was written, and nothing that is not exactly that', () => {
    const written = storiesLine(line('CLAIM-12', ['CLAIM-12', 'CLAIM-13']));
    expect(written).toBe('rangefinder-stories: {"under":"CLAIM-12","members":["CLAIM-12","CLAIM-13"]}');
    expect(parseStoriesLine(written)).toEqual(line('CLAIM-12', ['CLAIM-12', 'CLAIM-13']));
    for (const bad of [
      'rangefinder-stories: {}',
      'rangefinder-stories: {"under":"CLAIM-12","members":[]}',
      'rangefinder-stories: {"under":"not a key","members":["CLAIM-12"]}',
      'rangefinder-stories: {"under":"CLAIM-12","members":["CLAIM-12"],"more":1}',
      ' rangefinder-stories: {"under":"CLAIM-12","members":["CLAIM-12"]}',
      `rangefinder-stories: {"under":"CLAIM-12","members":[${Array.from({ length: 101 }, (_, i) => `"CLAIM-${i}"`)}]}`,
      'rangefinder-stories: [',
    ]) {
      expect(parseStoriesLine(bad), bad).toBeNull();
    }
  });
});

describe('whether a note was made for the slice', () => {
  const C = ['CLAIM-12', 'CLAIM-13'];
  const counts = (on: string, recorded: FoundNote['recorded'], named: string | null = null, current = C) =>
    noteCounts({ on, recorded, named }, current);

  it('written under the slice’s key with its stories: counts, on the lead or in place on another story', () => {
    expect(counts('CLAIM-12', line('CLAIM-12', C))).toBe(true);
    expect(counts('CLAIM-13', line('CLAIM-12', C))).toBe(true);
  });

  it('written under another key: counts when its stories include a current story other than the one it is on', () => {
    // CLAIM-12 has left; its note names CLAIM-13, which is still here.
    expect(
      counts('CLAIM-12', line('CLAIM-12', ['CLAIM-12', 'CLAIM-13']), null, ['CLAIM-13', 'CLAIM-14']),
    ).toBe(true);
    // A story with a lower number leads now.
    expect(counts('CLAIM-12', line('CLAIM-12', C), null, ['CLAIM-4', 'CLAIM-12', 'CLAIM-13'])).toBe(true);
  });

  it('made when its story was a slice of its own: never counts for the slice the story is now part of', () => {
    expect(
      counts('CLAIM-30', line('CLAIM-30', ['CLAIM-30']), 'CLAIM-30', ['CLAIM-12', 'CLAIM-13', 'CLAIM-30']),
    ).toBe(false);
    // Not even when the retitled story has the lowest number and so leads.
    expect(counts('CLAIM-3', line('CLAIM-3', ['CLAIM-3']), 'CLAIM-3', ['CLAIM-3', 'CLAIM-12'])).toBe(false);
    // Nor a note of another slice altogether that shares no story with this one.
    expect(counts('CLAIM-12', line('CLAIM-40', ['CLAIM-40', 'CLAIM-41']))).toBe(false);
    expect(counts('CLAIM-12', line('CLAIM-12', ['CLAIM-12', 'CLAIM-41']))).toBe(false);
  });

  it('a slice that has only lost stories keeps its notes: every current story is among the note’s', () => {
    expect(counts('CLAIM-12', line('CLAIM-12', ['CLAIM-12', 'CLAIM-13']), null, ['CLAIM-12'])).toBe(true);
    expect(counts('CLAIM-12', line('CLAIM-12', ['CLAIM-12']), null, ['CLAIM-12'])).toBe(true);
  });

  it('a note of the older kind, with no stories: only on a current story, naming that story or the lead; one that names no key, only on the lead', () => {
    expect(counts('CLAIM-12', null, 'CLAIM-12')).toBe(true);
    expect(counts('CLAIM-13', null, 'CLAIM-13')).toBe(true);
    expect(counts('CLAIM-13', null, 'CLAIM-12')).toBe(true);
    expect(counts('CLAIM-12', null, 'CLAIM-13')).toBe(false);
    expect(counts('CLAIM-12', null, 'CLAIM-99')).toBe(false);
    expect(counts('CLAIM-99', null, 'CLAIM-12')).toBe(false);
    expect(counts('CLAIM-12', null, null)).toBe(true);
    expect(counts('CLAIM-13', null, null)).toBe(false);
  });
});

describe('gathering the notes of a slice', () => {
  it('reads the current stories, and a story a counted note names that is no longer one of them', async () => {
    const notes = [
      note('CLAIM-13', 'plan', { recorded: line('CLAIM-12', ['CLAIM-12', 'CLAIM-13', 'CLAIM-14']) }),
      note('CLAIM-12', 'flag', { recorded: line('CLAIM-12', ['CLAIM-12', 'CLAIM-13']) }),
      note('CLAIM-99', 'flag'),
    ];
    const asked: string[] = [];
    const gathered = await gatherSliceNotes(['CLAIM-13', 'CLAIM-14'], async (story) => {
      asked.push(story);
      return world(notes)(story);
    });
    expect(asked).toEqual(['CLAIM-13', 'CLAIM-14', 'CLAIM-12']);
    expect(gathered.extra).toEqual(['CLAIM-12']);
    expect(gathered.over).toBe(false);
    expect(answerFor(gathered, 'flag')?.stories).toMatchObject({ on: 'CLAIM-12', left: ['CLAIM-12'] });
  });

  it('follows names no further than two steps and five stories, and says when there were more', async () => {
    const chain = [
      note('CLAIM-10', 'plan', { recorded: line('CLAIM-9', ['CLAIM-9', 'CLAIM-10', 'CLAIM-11']) }),
      note('CLAIM-9', 'plan', { recorded: line('CLAIM-8', ['CLAIM-8', 'CLAIM-9', 'CLAIM-10']) }),
      note('CLAIM-8', 'plan', { recorded: line('CLAIM-7', ['CLAIM-7', 'CLAIM-8', 'CLAIM-10']) }),
    ];
    const far = await gatherSliceNotes(['CLAIM-10', 'CLAIM-11'], world(chain));
    expect(far.extra).toEqual(['CLAIM-9', 'CLAIM-8']);
    expect(far.over).toBe(true);

    const many = Array.from({ length: 8 }, (_, i) => `CLAIM-${20 + i}`);
    const wide = await gatherSliceNotes(
      ['CLAIM-10'],
      world([note('CLAIM-10', 'plan', { recorded: line('CLAIM-10', ['CLAIM-10', ...many]) })]),
    );
    expect(wide.extra).toHaveLength(MAX_EXTRA_STORIES);
    expect(wide.over).toBe(true);
  });

  it('a note that does not count names nobody: a story is never read on the word of a note that is not the slice’s', async () => {
    const asked: string[] = [];
    await gatherSliceNotes(['CLAIM-12', 'CLAIM-13'], async (story) => {
      asked.push(story);
      return world([note('CLAIM-12', 'plan', { recorded: line('CLAIM-40', ['CLAIM-40', 'CLAIM-41']) })])(
        story,
      );
    });
    expect(asked).toEqual(['CLAIM-12', 'CLAIM-13']);
  });

  it('a story that has gone holds nothing', async () => {
    const gathered = await gatherSliceNotes(
      ['CLAIM-12', 'CLAIM-13'],
      world([note('CLAIM-12', 'plan')], ['CLAIM-13']),
    );
    expect(answerFor(gathered, 'plan')?.text).toBe('plan on CLAIM-12');
  });
});

describe('what a slice kept while it was shown from fewer stories', () => {
  const both = { under: 'CLAIM-12', members: ['CLAIM-12', 'CLAIM-13'], first: ['CLAIM-12', 'CLAIM-13'] };
  const alone = { under: 'CLAIM-13', members: ['CLAIM-13'], first: ['CLAIM-13'] };

  it('counts once the stories are together again: an earlier note said, when it was made, that the story was the slice\u2019s', async () => {
    const notes = [
      note('CLAIM-12', 'flag', { recorded: both, made: 100, at: 100 }),
      note('CLAIM-13', 'plan', { recorded: alone, made: 200, at: 200 }),
    ];
    const gathered = await gatherSliceNotes(['CLAIM-12', 'CLAIM-13'], world(notes));
    expect(answerFor(gathered, 'plan')?.stories?.on).toBe('CLAIM-13');
  });

  it('does not count for a story put into the slice later, even after the slice\u2019s notes come to name it', async () => {
    const own = { under: 'CLAIM-30', members: ['CLAIM-30'], first: ['CLAIM-30'] };
    const C = ['CLAIM-12', 'CLAIM-13', 'CLAIM-30'];
    const notes = [
      // Made before CLAIM-30's, and rewritten since with CLAIM-30 among its stories: what it said first is what counts.
      note('CLAIM-12', 'flag', {
        recorded: { under: 'CLAIM-12', members: C, first: ['CLAIM-12', 'CLAIM-13'] },
        made: 100,
        at: 900,
      }),
      note('CLAIM-30', 'plan', { recorded: own, made: 200, at: 200 }),
      // Made after it: says nothing of what the story was before.
      note('CLAIM-12', 'gate-log', {
        recorded: { under: 'CLAIM-12', members: C, first: C },
        made: 300,
        at: 300,
      }),
    ];
    const gathered = await gatherSliceNotes(C, world(notes));
    expect(answerFor(gathered, 'plan')).toBeNull();
    // Nor with no time to go by.
    const timeless = await gatherSliceNotes(
      ['CLAIM-12', 'CLAIM-13'],
      world([
        note('CLAIM-12', 'flag', { recorded: both, made: 0 }),
        note('CLAIM-13', 'plan', { recorded: alone, made: 0 }),
      ]),
    );
    expect(answerFor(timeless, 'plan')).toBeNull();
  });
});

describe('the answer for one kind of note', () => {
  const C = ['CLAIM-12', 'CLAIM-13'];
  const both = line('CLAIM-12', C);

  it('the one written last, with every other counted one and where it is, newest first', async () => {
    const notes = [
      note('CLAIM-12', 'plan', { recorded: both, at: 10, text: 'old' }),
      note('CLAIM-13', 'plan', { recorded: both, at: 20, text: 'new', by: 'Sam Okoro' }),
    ];
    const answer = answerFor(await gatherSliceNotes(C, world(notes)), 'plan');
    expect(answer).toMatchObject({ text: 'new', by: 'Sam Okoro' });
    expect(answer?.stories).toEqual({
      on: 'CLAIM-13',
      members: C,
      also: ['CLAIM-12'],
      at: new Date(20).toISOString(),
      others: [{ on: 'CLAIM-12', text: 'old', by: 'Ana Lima', at: new Date(10).toISOString() }],
      recorded: both,
    });
  });

  it('written at the same moment, or with no time, the earlier story’s: never by the order of reading', async () => {
    const notes = [
      note('CLAIM-13', 'plan', { recorded: both, at: 0 }),
      note('CLAIM-12', 'plan', { recorded: both, at: 0 }),
    ];
    expect(answerFor(await gatherSliceNotes(C, world(notes)), 'plan')?.stories?.on).toBe('CLAIM-12');
  });

  it('a note that does not count is never the answer and never among the others: it is named apart', async () => {
    const notes = [
      note('CLAIM-13', 'plan', { recorded: line('CLAIM-13', ['CLAIM-13']), at: 99, text: 'its own' }),
      note('CLAIM-12', 'plan', { recorded: both, at: 10, text: 'the slice’s' }),
    ];
    const answer = answerFor(await gatherSliceNotes(C, world(notes)), 'plan');
    expect(answer?.text).toBe('the slice’s');
    expect(answer?.stories?.also).toEqual([]);
    expect(answer?.stories?.notCounted).toEqual(['CLAIM-13']);
    // With no note that counts there is no answer, and the one that does not is still named.
    const none = await gatherSliceNotes(C, world([notes[0] as FoundNote]));
    expect(answerFor(none, 'plan')).toBeNull();
    expect(none.notes.filter((one) => !one.counted).map((one) => one.on)).toEqual(['CLAIM-13']);
  });
});

describe('recordedFor', () => {
  it('holds for the key asked about, and for any key when the tracker says the note counts for the slice', () => {
    expect(recordedFor({}, 'CLAIM-1', 'CLAIM-1')).toBe(true);
    expect(recordedFor({}, 'CLAIM-1', 'CLAIM-2')).toBe(false);
    expect(
      recordedFor({ stories: { on: 'CLAIM-13', members: ['CLAIM-13'], also: [] } }, 'CLAIM-13', 'CLAIM-12'),
    ).toBe(true);
    expect(recordedFor(null, 'CLAIM-1', 'CLAIM-1')).toBe(false);
  });
});

describe('where a note is written', () => {
  const C = ['CLAIM-12', 'CLAIM-13'];
  const both = { under: 'CLAIM-12', members: C, first: C };
  const own = (story: string) => ({ under: story, members: [story], first: [story] });
  const gather = (notes: FoundNote[], current = C) => gatherSliceNotes(current, world(notes));
  const refused = (work: () => unknown) => {
    try {
      work();
    } catch (error) {
      return error as { code?: string; reason?: string };
    }
    throw new Error('was not refused');
  };

  it('with no note of the kind anywhere, a new one on the story the slice is shown under', async () => {
    expect(writeTarget(await gather([]), 'plan')).toEqual({ on: 'CLAIM-12', replace: null, first: C });
  });

  it('one thing at a time: in place of the newest, where it is; an older one on another story is left alone', async () => {
    const g = await gather([
      note('CLAIM-12', 'plan', { recorded: both, at: 10, id: 'old' }),
      note('CLAIM-13', 'plan', { recorded: both, at: 20, id: 'new' }),
    ]);
    expect(writeTarget(g, 'plan')).toMatchObject({ on: 'CLAIM-13', replace: 'new' });
  });

  it('a union: on the story the slice is shown under, in place of the counted note there', async () => {
    const g = await gather([
      note('CLAIM-12', 'gate-log', { recorded: both, at: 10, id: 'lead' }),
      note('CLAIM-13', 'gate-log', { recorded: both, at: 20, id: 'other' }),
    ]);
    expect(writeTarget(g, 'gate-log', { union: true })).toMatchObject({ on: 'CLAIM-12', replace: 'lead' });
    expect(writeTarget(await gather([g.notes[1] as FoundNote]), 'gate-log', { union: true })).toMatchObject({
      on: 'CLAIM-12',
      replace: null,
    });
  });

  it('a note that is not the slice’s is never written over: the refusal names the story and the key', async () => {
    const mine = note('CLAIM-12', 'plan', { recorded: own('CLAIM-12'), text: '{"sliceKey":"CLAIM-12"}' });
    const g = await gather([mine], ['CLAIM-12', 'CLAIM-13']);
    for (const how of [{}, { union: true }]) {
      const error = refused(() => writeTarget(g, 'plan', how));
      expect(error.code).toBe('note_in_the_way');
      expect(error.reason).toMatch(/CLAIM-12 already holds .*it names CLAIM-12/);
    }
  });

  it('the newest on a story that has left: a new note on the lead when it holds none, never over an older one there', async () => {
    const left = note('CLAIM-9', 'plan', {
      recorded: { under: 'CLAIM-9', members: ['CLAIM-9', ...C] },
      at: 50,
    });
    const names = note('CLAIM-13', 'flag', {
      recorded: { under: 'CLAIM-9', members: ['CLAIM-9', ...C] },
      at: 5,
    });
    expect(writeTarget(await gather([left, names]), 'plan')).toMatchObject({ on: 'CLAIM-12', replace: null });
    const older = note('CLAIM-12', 'plan', { recorded: both, at: 10 });
    const g = await gather([left, names, older]);
    const error = refused(() => writeTarget(g, 'plan'));
    expect(error.code).toBe('not_the_newest');
    expect(error.reason).toMatch(/CLAIM-12 holds an older note.*CLAIM-9/);
  });

  it('a person’s choice: the note on that story, written again where it is; even one that did not count', async () => {
    const g = await gather([
      note('CLAIM-12', 'plan', { recorded: both, at: 10, id: 'old' }),
      note('CLAIM-13', 'plan', { recorded: own('CLAIM-13'), at: 20, id: 'own' }),
    ]);
    expect(writeTarget(g, 'plan', { choose: 'CLAIM-12' })).toMatchObject({ on: 'CLAIM-12', replace: 'old' });
    expect(writeTarget(g, 'plan', { choose: 'CLAIM-13' })).toMatchObject({ on: 'CLAIM-13', replace: 'own' });
    expect(refused(() => writeTarget(g, 'flag', { choose: 'CLAIM-13' })).code).toBe('no_such_note');
  });

  it('what a note said when it was first made is carried when it is replaced', async () => {
    const g = await gather(
      [note('CLAIM-12', 'plan', { recorded: { ...both, first: ['CLAIM-12'] }, id: 'a' })],
      ['CLAIM-12'],
    );
    expect(writeTarget(g, 'plan').first).toEqual(['CLAIM-12']);
  });
});
