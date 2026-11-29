import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { HANDOFF_MARKER, type HandoffLine, MAX_HANDOFF_LINES, type User } from '@rangefinder-dev/core';
import { NoteOfAnotherError, NoteUnreadableError, readStructuredNote } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { appendHandoff, readHandoff } from './handoff-notes.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const actor: User = { id: 'u', name: 'Ana Lima', email: 'ana@example.com' };
const line = (over: Partial<HandoffLine> = {}): HandoffLine => ({
  at: '2026-11-29T09:05:00.000Z',
  key: 'CLAIM-12',
  event: 'started',
  mode: 'run',
  preset: 'claude-code',
  branch: 'rf/CLAIM-12-see-claim',
  ...over,
});
const setup = (): Deps => compose(loadConfig(DEMO), {});
const raw = async (deps: Deps, key = 'CLAIM-20') =>
  (await deps.tracker.getNote(key, HANDOFF_MARKER))?.text ?? null;

test('nothing is recorded until a person hands something off', async () => {
  const deps = setup();
  expect((await readHandoff(deps.tracker, 'CLAIM-20')).state).toBe('none');
});

test('a line is added at the end and the note reads as words for whoever opens the ticket, and as data for Rangefinder', async () => {
  const deps = setup();
  const record = await appendHandoff(deps, 'CLAIM-20', line(), actor);
  expect(record?.lines).toHaveLength(1);
  const text = (await raw(deps)) ?? '';
  expect(text).toContain('Kept by Rangefinder. It reads the next line, so please leave it as it is.');
  expect(text).toContain(
    '2026-11-29 09:05 UTC: CLAIM-12 handed to an agent (claude-code, run) on branch rf/CLAIM-12-see-claim.',
  );
  expect(readStructuredNote(text)).toMatchObject({ version: 1, sliceKey: 'CLAIM-20' });
  // No name of a person is in what the note says.
  expect(text).not.toContain('Ana Lima');
});

test('later lines append; the earlier ones are never rewritten', async () => {
  const deps = setup();
  await appendHandoff(deps, 'CLAIM-20', line(), actor);
  const first = readStructuredNote((await raw(deps)) ?? '') as { lines: unknown[] };
  await appendHandoff(
    deps,
    'CLAIM-20',
    line({ event: 'finished', commits: 2, at: '2026-11-29T09:30:00.000Z' }),
    actor,
  );
  const held = await readHandoff(deps.tracker, 'CLAIM-20');
  expect(held.state).toBe('read');
  if (held.state !== 'read') return;
  expect(held.record.lines.map((one) => one.event)).toEqual(['started', 'finished']);
  expect(held.record.lines[0]).toEqual(first.lines[0]);
});

test('a note typed over, or of a newer version, is never written over: nothing is added and the note is as it was', async () => {
  const deps = setup();
  await deps.trackerWriter?.upsertNote('CLAIM-20', {
    marker: HANDOFF_MARKER,
    text: 'Somebody typed here.',
    actor,
  });
  await expect(appendHandoff(deps, 'CLAIM-20', line(), actor)).rejects.toBeInstanceOf(NoteUnreadableError);
  expect(await raw(deps)).toBe('Somebody typed here.');
  const newer = 'From the future.\n{"version":2,"sliceKey":"CLAIM-20","lines":[],"extra":true}';
  await deps.trackerWriter?.upsertNote('CLAIM-20', { marker: HANDOFF_MARKER, text: newer, actor });
  await expect(appendHandoff(deps, 'CLAIM-20', line(), actor)).rejects.toBeInstanceOf(NoteUnreadableError);
  expect(await raw(deps)).toBe(newer);
  expect((await readHandoff(deps.tracker, 'CLAIM-20')).state).toBe('unreadable');
});

test('a whole note that names another slice is somebody else’s record: not counted, not written over', async () => {
  const deps = setup();
  const text = `Copied.\n${JSON.stringify({ version: 1, sliceKey: 'CLAIM-99', lines: [line()] })}`;
  await deps.trackerWriter?.upsertNote('CLAIM-20', { marker: HANDOFF_MARKER, text, actor });
  const held = await readHandoff(deps.tracker, 'CLAIM-20');
  expect(held).toMatchObject({ state: 'unreadable', ofAnother: 'CLAIM-99' });
  await expect(appendHandoff(deps, 'CLAIM-20', line(), actor)).rejects.toBeInstanceOf(NoteOfAnotherError);
  expect(await raw(deps)).toBe(text);
});

test('past the bound the oldest lines go and are counted, and the note stays whole', async () => {
  const deps = setup();
  for (let n = 0; n < MAX_HANDOFF_LINES + 3; n += 1) {
    await appendHandoff(
      deps,
      'CLAIM-20',
      line({ at: new Date(Date.UTC(2026, 10, 29, 9, n)).toISOString() }),
      actor,
    );
  }
  const held = await readHandoff(deps.tracker, 'CLAIM-20');
  expect(held.state).toBe('read');
  if (held.state !== 'read') return;
  expect(held.record.lines).toHaveLength(MAX_HANDOFF_LINES);
  expect(held.record.dropped).toBe(3);
  expect(held.record.lines.at(-1)?.at).toBe(
    new Date(Date.UTC(2026, 10, 29, 9, MAX_HANDOFF_LINES + 2)).toISOString(),
  );
});

test('whole gate comments are kept in the data even when the words for the ticket cut them, and a full note gives up its oldest lines to fit', async () => {
  const deps = setup();
  const comment = 'x'.repeat(990);
  for (let n = 0; n < 35; n += 1) {
    await appendHandoff(
      deps,
      'CLAIM-20',
      line({
        at: new Date(Date.UTC(2026, 10, 29, 9, n)).toISOString(),
        gate: { id: 'handoff-unready', comment },
      }),
      actor,
    );
  }
  const held = await readHandoff(deps.tracker, 'CLAIM-20');
  expect(held.state).toBe('read');
  if (held.state !== 'read') return;
  // The newest is whole; the note fits in one comment, so some of the oldest were let go and counted.
  expect(held.record.lines.at(-1)?.gate?.comment).toBe(comment);
  expect(held.record.lines.length + (held.record.dropped ?? 0)).toBe(35);
  expect(held.record.dropped ?? 0).toBeGreaterThan(0);
});
