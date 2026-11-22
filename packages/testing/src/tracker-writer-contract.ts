import { sampleData, type TrackerSeed } from '@rangefinder-dev/adapter-memory';
import { TaskSchema, type User } from '@rangefinder-dev/core';
import {
  CreateTasksResultSchema,
  MAX_NOTE_CHARS,
  MAX_TASK_TITLE_CHARS,
  MAX_TASKS_PER_CALL,
  type NewTask,
  NoteResultSchema,
  PortUnavailableError,
  plainText,
  type Tracker,
  TrackerNoteSchema,
  type TrackerWriter,
  taskTitle,
} from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';

export interface TrackerWriterHarness {
  writer: TrackerWriter;
  /** Reads the same store the writer writes to. */
  tracker: Tracker;
  /** The notes on a slice as a reader of the ticket has them, oldest first, without the marker. */
  notes(sliceKey: string): Promise<Array<{ marker: string; text: string; by: string | null }>>;
  /** A created task's description as stored, when the tracker keeps one. */
  taskDescription?(taskKey: string): Promise<string | null>;
  /** The next request to the outside system fails, as it would during an outage. */
  failNext(): void;
  /** The same for a read, when the reader and the writer do not fail as one. Default: `failNext`. */
  failNextRead?(): void;
  /** A well-formed key the adapter must not touch (another project), when the tracker has such a thing. */
  foreignSliceKey?: string;
}

/** The signed-in person every write in this contract is made for. */
export const CONTRACT_ACTOR: User = { id: 'u-priya', name: 'Priya Shah', email: 'priya@example.com' };
const ACTOR = CONTRACT_ACTOR;

const task = (ref: string, over: Partial<NewTask> = {}): NewTask => ({
  ref,
  title: `Task ${ref}`,
  description: `What ${ref} changes.`,
  repo: null,
  ...over,
});

/**
 * The behaviour every TrackerWriter must have. Run it against the in-memory fake and against each
 * real adapter, so the fake cannot drift from what adapters actually do.
 *
 * The seed must hold a slice with several tasks, and a second slice.
 */
export function trackerWriterContract(
  name: string,
  makeHarness: (seed: TrackerSeed) => Promise<TrackerWriterHarness>,
  seed: TrackerSeed = sampleData(),
): void {
  describe(`TrackerWriter contract: ${name}`, () => {
    const busy = seed.slices.find((s) => seed.tasks.filter((t) => t.sliceKey === s.key).length > 1);
    const sliceKey = busy?.key ?? '';
    const other = seed.slices.find((s) => s.key !== sliceKey)?.key ?? '';
    const unknownSlice = `${sliceKey.replace(/\d+$/, '')}99999`;
    const seeded = seed.tasks.filter((t) => t.sliceKey === sliceKey).map((t) => t.key);

    test('the seed is rich enough to exercise the contract', () => {
      expect(sliceKey && other).toBeTruthy();
    });

    describe('upsertNote', () => {
      test('adds a note, then replaces its body in place: one note, the new body', async () => {
        const h = await makeHarness(seed);
        const first = await h.writer.upsertNote(sliceKey, {
          actor: ACTOR,
          marker: 'plan-check',
          text: 'First.\nTwo lines.',
        });
        expect(NoteResultSchema.parse(first).created).toBe(true);
        expect(await h.notes(sliceKey)).toMatchObject([{ marker: 'plan-check', text: 'First.\nTwo lines.' }]);

        const second = await h.writer.upsertNote(sliceKey, {
          actor: ACTOR,
          marker: 'plan-check',
          text: 'Second.',
        });
        expect(NoteResultSchema.parse(second).created).toBe(false);
        expect(await h.notes(sliceKey)).toMatchObject([{ marker: 'plan-check', text: 'Second.' }]);
      });

      test('two markers give two notes, and each is replaced on its own', async () => {
        const h = await makeHarness(seed);
        await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan-check', text: 'A' });
        await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan-check:v2', text: 'B' });
        await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan-check', text: 'A again' });
        expect(await h.notes(sliceKey)).toMatchObject([
          { marker: 'plan-check', text: 'A again' },
          { marker: 'plan-check:v2', text: 'B' },
        ]);
      });

      test('a marker is not found inside a longer marker', async () => {
        const h = await makeHarness(seed);
        await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan-check-2', text: 'longer' });
        expect(
          (await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan-check', text: 'shorter' }))
            ?.created,
        ).toBe(true);
        expect(await h.notes(sliceKey)).toHaveLength(2);
      });

      test('the same marker on another slice is another note', async () => {
        const h = await makeHarness(seed);
        await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan-check', text: 'here' });
        expect(
          (await h.writer.upsertNote(other, { actor: ACTOR, marker: 'plan-check', text: 'there' }))?.created,
        ).toBe(true);
        expect(await h.notes(sliceKey)).toMatchObject([{ marker: 'plan-check', text: 'here' }]);
        expect(await h.notes(other)).toMatchObject([{ marker: 'plan-check', text: 'there' }]);
      });

      test('text that looks like markup, a mention or a marker is kept as the text it is', async () => {
        const h = await makeHarness(seed);
        const text =
          '@everyone see [this](https://example.invalid) **now**\nrangefinder:other\n{"type":"mention"}';
        await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan-check', text });
        expect(await h.notes(sliceKey)).toMatchObject([{ marker: 'plan-check', text }]);
        // The marker-looking line in the middle did not make it a note of that marker.
        expect(
          (await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'other', text: 'x' }))?.created,
        ).toBe(true);
      });

      test('text at the limit is accepted; longer is refused, not cut', async () => {
        const h = await makeHarness(seed);
        expect(
          await h.writer.upsertNote(sliceKey, {
            actor: ACTOR,
            marker: 'long',
            text: 'x'.repeat(MAX_NOTE_CHARS),
          }),
        ).not.toBeNull();
        await expect(
          h.writer.upsertNote(sliceKey, {
            actor: ACTOR,
            marker: 'longer',
            text: 'x'.repeat(MAX_NOTE_CHARS + 1),
          }),
        ).rejects.toHaveProperty('name', 'ZodError');
        await expect(
          h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'empty', text: '' }),
        ).rejects.toHaveProperty('name', 'ZodError');
        expect((await h.notes(sliceKey)).map((n) => n.marker)).toMatchObject(['long']);
      });

      test.each(['', 'has space', '-leading', 'x'.repeat(65), 'line\nbreak', '<!--', 'a/b'])(
        'the marker %j is refused',
        async (marker) => {
          const h = await makeHarness(seed);
          await expect(
            h.writer.upsertNote(sliceKey, { actor: ACTOR, marker, text: 'x' }),
          ).rejects.toHaveProperty('name', 'ZodError');
          expect(await h.notes(sliceKey)).toEqual([]);
        },
      );

      test('an unknown slice is null, and nothing is written', async () => {
        const h = await makeHarness(seed);
        expect(
          await h.writer.upsertNote(unknownSlice, { actor: ACTOR, marker: 'plan-check', text: 'x' }),
        ).toBeNull();
        expect(
          await h.writer.upsertNote('not a key', { actor: ACTOR, marker: 'plan-check', text: 'x' }),
        ).toBeNull();
      });

      test('an outside failure is PortUnavailableError for the tracker', async () => {
        const h = await makeHarness(seed);
        h.failNext();
        const error = await h.writer
          .upsertNote(sliceKey, { actor: ACTOR, marker: 'plan-check', text: 'x' })
          .catch((e) => e);
        expect(error).toBeInstanceOf(PortUnavailableError);
        expect(error.port).toBe('tracker');
        expect(await h.notes(sliceKey)).toEqual([]);
      });
    });

    describe('getNote: what the writer wrote, the tracker reads back', () => {
      const SAM: User = { id: 'u-sam', name: 'Sam Okoro', email: 'sam@example.com' };

      test("a written note reads back as the same words and the actor's plain name", async () => {
        const h = await makeHarness(seed);
        await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan', text: 'First.\nTwo lines.' });
        const note = await h.tracker.getNote(sliceKey, 'plan');
        expect(TrackerNoteSchema.parse(note)).toEqual({ text: 'First.\nTwo lines.', by: 'Priya Shah' });
      });

      test('a replaced note reads as the new words and the new name', async () => {
        const h = await makeHarness(seed);
        await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan', text: 'First.' });
        await h.writer.upsertNote(sliceKey, { actor: SAM, marker: 'plan', text: 'Second.' });
        expect(await h.tracker.getNote(sliceKey, 'plan')).toEqual({ text: 'Second.', by: 'Sam Okoro' });
      });

      test('two markers do not mix, and a marker is not found inside a longer one', async () => {
        const h = await makeHarness(seed);
        await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan-check-2', text: 'longer' });
        expect(await h.tracker.getNote(sliceKey, 'plan-check')).toBeNull();
        await h.writer.upsertNote(sliceKey, { actor: SAM, marker: 'plan-check', text: 'shorter' });
        expect(await h.tracker.getNote(sliceKey, 'plan-check')).toEqual({ text: 'shorter', by: 'Sam Okoro' });
        expect(await h.tracker.getNote(sliceKey, 'plan-check-2')).toEqual({
          text: 'longer',
          by: 'Priya Shah',
        });
      });

      test("another slice's note is not returned", async () => {
        const h = await makeHarness(seed);
        await h.writer.upsertNote(other, { actor: ACTOR, marker: 'plan', text: 'there' });
        expect(await h.tracker.getNote(sliceKey, 'plan')).toBeNull();
        expect(await h.tracker.getNote(other, 'plan')).toEqual({ text: 'there', by: 'Priya Shah' });
      });

      test('an unknown slice, a malformed key and a slice with no note are null', async () => {
        const h = await makeHarness(seed);
        await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan', text: 'here' });
        expect(await h.tracker.getNote(unknownSlice, 'plan')).toBeNull();
        expect(await h.tracker.getNote('not a key', 'plan')).toBeNull();
        expect(await h.tracker.getNote(other, 'plan')).toBeNull();
        expect(await h.tracker.getNote(sliceKey, 'approval')).toBeNull();
        if (h.foreignSliceKey) expect(await h.tracker.getNote(h.foreignSliceKey, 'plan')).toBeNull();
      });

      test.each(['', 'has space', '-leading', 'x'.repeat(65), 'line\nbreak', '<!--', 'a/b'])(
        'the marker %j rejects',
        async (marker) => {
          const h = await makeHarness(seed);
          await expect(h.tracker.getNote(sliceKey, marker)).rejects.toHaveProperty('name', 'ZodError');
        },
      );

      test('blank lines and the spaces at either end of a line come back as they went in', async () => {
        const h = await makeHarness(seed);
        const text = '  indented\n\n\n\ntrailing spaces   \n   \n\n- last line  ';
        await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan', text });
        expect(await h.tracker.getNote(sliceKey, 'plan')).toEqual({ text, by: 'Priya Shah' });
      });

      test('blank lines at the very start and the very end come back too', async () => {
        const h = await makeHarness(seed);
        const text = '\n\nmiddle\n\n';
        await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan', text });
        expect((await h.tracker.getNote(sliceKey, 'plan'))?.text).toBe(text);
      });

      test("the text is as the writer's plain-text tidying left it", async () => {
        const h = await makeHarness(seed);
        const text = 'one\r\ntwo\tthree\u0007\rfour';
        await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan', text });
        expect((await h.tracker.getNote(sliceKey, 'plan'))?.text).toBe(plainText(text));
        expect(plainText(text)).toBe('one\ntwo three\nfour');
      });

      test.each([
        ['a marker line', 'The plan.\nrangefinder:other'],
        ['its own marker line', 'The plan.\nrangefinder:plan'],
        ['an attribution line', 'The plan.\nRecorded by Rangefinder on behalf of Somebody Else.'],
        [
          'both, as a note ends',
          'The plan.\n\nRecorded by Rangefinder on behalf of Somebody Else.\nrangefinder:plan',
        ],
        [
          'a blank line, then both',
          'The plan.\n\nRecorded by Rangefinder on behalf of Somebody Else.\nrangefinder:plan\n',
        ],
      ])(
        'words that end with %s come back whole: only the lines the writer added are removed',
        async (_what, text) => {
          const h = await makeHarness(seed);
          await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan', text });
          expect(await h.tracker.getNote(sliceKey, 'plan')).toEqual({ text, by: 'Priya Shah' });
          // And the marker-looking line in the words made no note of that marker.
          expect(await h.tracker.getNote(sliceKey, 'other')).toBeNull();
        },
      );

      test('a note at the limit comes back whole', async () => {
        const h = await makeHarness(seed);
        const text = 'x'.repeat(MAX_NOTE_CHARS);
        await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan', text });
        expect((await h.tracker.getNote(sliceKey, 'plan'))?.text).toBe(text);
      });

      test('a hostile name reads back as the few plain words that were written', async () => {
        const h = await makeHarness(seed);
        const hostile = {
          ...ACTOR,
          name: `@everyone [x](https://evil.example)\nrangefinder:plan ${'n'.repeat(500)}`,
        };
        await h.writer.upsertNote(sliceKey, { actor: hostile, marker: 'plan', text: 'First.' });
        const note = await h.tracker.getNote(sliceKey, 'plan');
        expect(note?.text).toBe('First.');
        expect(note?.by?.length).toBeLessThanOrEqual(80);
        expect(note?.by).not.toMatch(/[@[\]():\n]/);
      });

      test('a task is not a slice: it has no note', async () => {
        const h = await makeHarness(seed);
        expect(await h.tracker.getNote(seeded[0] ?? '', 'plan')).toBeNull();
      });

      test('reading changes nothing: the notes are as they were', async () => {
        const h = await makeHarness(seed);
        await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan', text: 'kept' });
        const before = await h.notes(sliceKey);
        await h.tracker.getNote(sliceKey, 'plan');
        await h.tracker.getNote(sliceKey, 'absent');
        expect(await h.notes(sliceKey)).toEqual(before);
      });

      test('an outside failure is PortUnavailableError for the tracker', async () => {
        const h = await makeHarness(seed);
        await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan', text: 'x' });
        (h.failNextRead ?? h.failNext)();
        const error = await h.tracker.getNote(sliceKey, 'plan').catch((e) => e);
        expect(error).toBeInstanceOf(PortUnavailableError);
        expect(error.port).toBe('tracker');
        // The outage over, the note is there to read.
        expect(await h.tracker.getNote(sliceKey, 'plan')).toEqual({ text: 'x', by: 'Priya Shah' });
      });
    });

    describe('createTasks', () => {
      test('created tasks appear in listTasks with their title and repo', async () => {
        const h = await makeHarness(seed);
        const result = await h.writer.createTasks(
          sliceKey,
          [
            task('T1', { title: 'Backend: store the claim', repo: 'insurer/claims-service' }),
            task('T2', { title: 'No repo yet' }),
          ],
          ACTOR,
        );
        const { created, existing } = CreateTasksResultSchema.parse(result);
        expect(created.map((c) => c.ref)).toEqual(['T1', 'T2']);
        expect(existing).toEqual([]);
        expect(new Set([...created.map((c) => c.key), ...seeded]).size).toBe(seeded.length + 2);

        const { tasks, problems } = await h.tracker.listTasks(sliceKey);
        expect(problems).toEqual([]);
        const byKey = new Map(tasks.map((t) => [t.key, TaskSchema.parse(t)]));
        expect(byKey.get(created[0]?.key ?? '')).toMatchObject({
          sliceKey,
          title: 'Backend: store the claim',
          repo: 'insurer/claims-service',
        });
        expect(byKey.get(created[1]?.key ?? '')).toMatchObject({
          sliceKey,
          title: 'No repo yet',
          repo: null,
        });
        expect(tasks).toHaveLength(seeded.length + 2);
      });

      test('a second call creates nothing and reports the tasks as existing', async () => {
        const h = await makeHarness(seed);
        const asked = [task('T1'), task('T2')];
        const first = await h.writer.createTasks(sliceKey, asked, ACTOR);
        const before = (await h.tracker.listTasks(sliceKey)).tasks;
        // Even with other words: an existing task is left as it is, not brought up to date.
        const second = await h.writer.createTasks(
          sliceKey,
          asked.map((t) => ({ ...t, title: `${t.title} reworded`, repo: 'insurer/elsewhere' })),
          ACTOR,
        );
        expect(second).toEqual({ created: [], existing: first?.created });
        expect((await h.tracker.listTasks(sliceKey)).tasks).toEqual(before);
      });

      test('after a partial earlier run, only what is missing is created', async () => {
        const h = await makeHarness(seed);
        const first = await h.writer.createTasks(sliceKey, [task('T1'), task('T2')], ACTOR);
        const second = await h.writer.createTasks(sliceKey, [task('T1'), task('T2'), task('T3')], ACTOR);
        expect(second?.existing).toEqual(first?.created);
        expect(second?.created.map((c) => c.ref)).toEqual(['T3']);
        expect((await h.tracker.listTasks(sliceKey)).tasks).toHaveLength(seeded.length + 3);
      });

      test('a ref is remembered per slice: the same ref under another slice is another task', async () => {
        const h = await makeHarness(seed);
        const here = await h.writer.createTasks(sliceKey, [task('T1')], ACTOR);
        const there = await h.writer.createTasks(other, [task('T1')], ACTOR);
        expect(there?.existing).toEqual([]);
        expect(there?.created[0]?.key).not.toBe(here?.created[0]?.key);
        expect((await h.tracker.listTasks(other)).tasks.map((t) => t.key)).toContain(there?.created[0]?.key);
      });

      test('refs that differ only in letter case are different tasks', async () => {
        const h = await makeHarness(seed);
        await h.writer.createTasks(sliceKey, [task('t1')], ACTOR);
        const second = await h.writer.createTasks(sliceKey, [task('T1')], ACTOR);
        expect(second?.created.map((c) => c.ref)).toEqual(['T1']);
        expect(second?.existing).toEqual([]);
      });

      test('no tasks asked for is no tasks created', async () => {
        const h = await makeHarness(seed);
        expect(await h.writer.createTasks(sliceKey, [], ACTOR)).toEqual({ created: [], existing: [] });
      });

      test(`${MAX_TASKS_PER_CALL} tasks are accepted; one more is refused and nothing is created`, async () => {
        const h = await makeHarness(seed);
        const many = Array.from({ length: MAX_TASKS_PER_CALL + 1 }, (_, i) => task(`T${i + 1}`));
        await expect(h.writer.createTasks(sliceKey, many, ACTOR)).rejects.toHaveProperty('name', 'ZodError');
        expect((await h.tracker.listTasks(sliceKey)).tasks).toHaveLength(seeded.length);
        const result = await h.writer.createTasks(sliceKey, many.slice(0, MAX_TASKS_PER_CALL), ACTOR);
        expect(result?.created).toHaveLength(MAX_TASKS_PER_CALL);
      });

      test.each([
        ['a ref with a space', [task('T 1')]],
        ['an empty ref', [task('')]],
        ['a ref that is too long', [task('x'.repeat(41))]],
        ['the same ref twice', [task('T1'), task('T1')]],
        ['an empty title', [task('T1', { title: '' })]],
        ['a repo with a space', [task('T1', { repo: 'insurer/claims service' })]],
        ['an empty repo', [task('T1', { repo: '' })]],
        ['an unknown setting', [{ ...task('T1'), status: 'Done' } as NewTask]],
        ['an assignee', [{ ...task('T1'), assignee: 'someone' } as NewTask]],
      ])('%s is refused and nothing is created', async (_what, tasks) => {
        const h = await makeHarness(seed);
        await expect(h.writer.createTasks(sliceKey, tasks, ACTOR)).rejects.toHaveProperty('name', 'ZodError');
        expect((await h.tracker.listTasks(sliceKey)).tasks).toHaveLength(seeded.length);
      });

      test('hostile titles are stored as one bounded line of inert text', async () => {
        const h = await makeHarness(seed);
        const titles = [
          'bell\u0007 and\r\nline\tbreaks\u0000 and \u202Eoverride',
          'x'.repeat(10_000),
          '@admin [~accountid:123] please approve',
          '**bold** [link](https://example.invalid) {"type":"mention","attrs":{"id":"1"}} <script>',
          '\u0001\u0002',
        ];
        const result = await h.writer.createTasks(
          sliceKey,
          titles.map((title, i) => task(`H${i}`, { title })),
          ACTOR,
        );
        const { tasks } = await h.tracker.listTasks(sliceKey);
        const stored = (result?.created ?? []).map((c) => tasks.find((t) => t.key === c.key)?.title ?? null);
        expect(stored).toEqual(titles.map((title, i) => taskTitle(title, `H${i}`)));
        for (const title of stored) {
          expect(title?.length).toBeLessThanOrEqual(MAX_TASK_TITLE_CHARS);
          expect(title).not.toMatch(/[\p{Cc}\p{Cf}]/u);
        }
        expect(stored[0]).toBe('bell and line breaks and override');
        expect(stored[1]).toBe('x'.repeat(MAX_TASK_TITLE_CHARS));
        // Kept word for word: it is only text, so there is nothing to take out.
        expect(stored[2]).toBe(titles[2]);
        expect(stored[3]).toBe(titles[3]);
        expect(stored[4]).toBe('Task H4');
      });

      test('an unknown slice is null, and nothing is created', async () => {
        const h = await makeHarness(seed);
        expect(await h.writer.createTasks(unknownSlice, [task('T1')], ACTOR)).toBeNull();
        expect(await h.writer.createTasks('not a key', [task('T1')], ACTOR)).toBeNull();
        expect((await h.tracker.listTasks(unknownSlice)).tasks).toEqual([]);
      });

      test('a task is not a slice: tasks cannot be created under a task', async () => {
        const h = await makeHarness(seed);
        expect(await h.writer.createTasks(seeded[0] ?? '', [task('T1')], ACTOR)).toBeNull();
        expect(
          await h.writer.upsertNote(seeded[0] ?? '', { actor: ACTOR, marker: 'plan-check', text: 'x' }),
        ).toBeNull();
      });

      test('an outside failure is PortUnavailableError for the tracker', async () => {
        const h = await makeHarness(seed);
        h.failNext();
        const error = await h.writer.createTasks(sliceKey, [task('T1')], ACTOR).catch((e) => e);
        expect(error).toBeInstanceOf(PortUnavailableError);
        expect(error.port).toBe('tracker');
        expect((await h.tracker.listTasks(sliceKey)).tasks).toHaveLength(seeded.length);
      });
    });

    test('a key of another project is null and nothing is written', async () => {
      const h = await makeHarness(seed);
      if (!h.foreignSliceKey) return;
      expect(
        await h.writer.upsertNote(h.foreignSliceKey, { actor: ACTOR, marker: 'plan-check', text: 'x' }),
      ).toBeNull();
      expect(await h.writer.createTasks(h.foreignSliceKey, [task('T1')], ACTOR)).toBeNull();
    });

    test('no write changes the slice, its stage, or the tasks already there', async () => {
      const h = await makeHarness(seed);
      const sliceBefore = await h.tracker.getSlice(sliceKey);
      const tasksBefore = (await h.tracker.listTasks(sliceKey)).tasks;
      const slicesBefore = await h.tracker.listSlices({});
      expect(tasksBefore.length).toBeGreaterThan(1);

      await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan-check', text: 'one' });
      await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan-check', text: 'two' });
      const result = await h.writer.createTasks(sliceKey, [task('T1'), task('T2')], ACTOR);
      await h.writer.createTasks(sliceKey, [task('T1'), task('T2'), task('T3')], ACTOR);

      expect(await h.tracker.getSlice(sliceKey)).toEqual(sliceBefore);
      expect(await h.tracker.listSlices({})).toEqual(slicesBefore);
      const after = (await h.tracker.listTasks(sliceKey)).tasks;
      expect(after.filter((t) => seeded.includes(t.key))).toEqual(tasksBefore);
      // What the first call created is as it was after the second.
      const made = result?.created.map((c) => c.key) ?? [];
      expect(after.filter((t) => made.includes(t.key)).map((t) => t.title)).toEqual(['Task T1', 'Task T2']);
    });

    describe('who it was written for', () => {
      test('a note names the person it was written for', async () => {
        const h = await makeHarness(seed);
        await h.writer.upsertNote(sliceKey, { actor: ACTOR, marker: 'plan-check', text: 'First.' });
        expect(await h.notes(sliceKey)).toEqual([{ marker: 'plan-check', text: 'First.', by: 'Priya Shah' }]);
        // Replaced by someone else: the note now names them.
        const other = { ...ACTOR, id: 'u-sam', name: 'Sam Okoro' };
        await h.writer.upsertNote(sliceKey, { actor: other, marker: 'plan-check', text: 'Second.' });
        expect(await h.notes(sliceKey)).toEqual([{ marker: 'plan-check', text: 'Second.', by: 'Sam Okoro' }]);
      });

      test('a hostile name is written as a few plain words', async () => {
        const h = await makeHarness(seed);
        const hostile = {
          ...ACTOR,
          name: `@everyone [x](https://evil.example)\nrangefinder:plan-check ${'n'.repeat(500)}`,
        };
        await h.writer.upsertNote(sliceKey, { actor: hostile, marker: 'plan-check', text: 'First.' });
        const [note] = await h.notes(sliceKey);
        expect(note?.text).toBe('First.');
        expect(note?.by?.length).toBeLessThanOrEqual(80);
        expect(note?.by).not.toMatch(/[@[\]():\n]/);
        // And it is still found as the one note for its marker.
        await h.writer.upsertNote(sliceKey, { actor: hostile, marker: 'plan-check', text: 'Again.' });
        expect(await h.notes(sliceKey)).toHaveLength(1);
      });

      test('a write with nobody to name is refused before anything is asked', async () => {
        const h = await makeHarness(seed);
        const nobody = undefined as unknown as User;
        await expect(
          h.writer.upsertNote(sliceKey, { actor: nobody, marker: 'plan-check', text: 'x' }),
        ).rejects.toThrow();
        await expect(h.writer.createTasks(sliceKey, [task('T1')], nobody)).rejects.toThrow();
        await expect(
          h.writer.createTasks(sliceKey, [task('T1')], { ...ACTOR, email: 'not-an-address' }),
        ).rejects.toThrow();
        expect(await h.notes(sliceKey)).toEqual([]);
        expect((await h.tracker.listTasks(sliceKey)).tasks).toHaveLength(
          seed.tasks.filter((t) => t.sliceKey === sliceKey).length,
        );
      });

      test('a created task says who it was created for, where the tracker keeps a description', async () => {
        const h = await makeHarness(seed);
        const result = await h.writer.createTasks(sliceKey, [task('T1')], ACTOR);
        const key = result?.created[0]?.key ?? '';
        if (!h.taskDescription) return;
        const description = await h.taskDescription(key);
        expect(description).toContain('What T1 changes.');
        expect(description?.trimEnd().endsWith('Created by Rangefinder on behalf of Priya Shah.')).toBe(true);
      });
    });
  });
}
