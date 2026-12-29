import { useCallback } from 'react';
import { api } from './api';
import { useLoad } from './load';
import { useNoteSigningEnabled } from './note-signing-enabled';

/** What each state says. The same words as docs/signed-notes.md. */
const WORDS = {
  signed: 'Written by Rangefinder',
  edited: 'Edited since Rangefinder wrote it',
  'before-signing': 'Written before signing was on',
  'key-unheld': 'Signed with a key that is no longer held',
} as const;

/** What a person is told a state means for how far to trust the note. */
const MEANING = {
  signed: 'The note is as Rangefinder wrote it.',
  edited: 'Its words are not the ones Rangefinder signed. Read it as what a person has since written.',
  'before-signing': 'Written when signing was off, so nothing says whether it has been edited.',
  'key-unheld': 'Signed with a key this deployment no longer holds, so it cannot be checked.',
} as const;

/**
 * Whether Rangefinder's own notes on the slice's ticket are as it wrote them. It is advice only: the notes
 * are shown and used whatever it says, and it loads apart from the slice, so a failure here leaves only
 * its own message. Nothing is drawn while signing is off, so a deployment that never turned it on
 * sees no change.
 */
export function SliceNoteSigning({ sliceKey, version = 0 }: { sliceKey: string; version?: number }) {
  // Nothing is asked of the server while signing is off: the page costs what it always did.
  return useNoteSigningEnabled() ? <Signing sliceKey={sliceKey} version={version} /> : null;
}

function Signing({ sliceKey, version }: { sliceKey: string; version: number }) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new version is a reason to read again
  const load = useCallback(() => api.getNoteSigning(sliceKey), [sliceKey, version]);
  const { state } = useLoad(load);

  if (state.status === 'loading') return null;
  // Advice only: when it cannot be read the page says so in one line and carries on, with no button of its own.
  if (state.status === 'failed') {
    return (
      <p className="muted">It could not be checked whether Rangefinder&rsquo;s notes have been edited.</p>
    );
  }
  if (!state.data.enabled) return null;
  const { notes, personal } = state.data;

  return (
    <section>
      <h2>Who wrote the notes</h2>
      <p className="muted">
        Notes are signed. This says whether each of Rangefinder&rsquo;s notes on this ticket is as it was
        written. It is advice: every note is still shown and used.
      </p>
      {notes.length === 0 ? (
        <p className="muted">Rangefinder has written no notes on this ticket.</p>
      ) : (
        <ul>
          {notes.map((note) => (
            <li key={note.marker + (note.at ?? '')}>
              <code>{note.marker}</code>: <strong>{WORDS[note.state]}</strong>. {MEANING[note.state]}
            </li>
          ))}
        </ul>
      )}
      {personal > 0 && (
        <p className="muted">
          {personal === 1 ? '1 gate comment was' : `${personal} gate comments were`} written by a person with
          their own connection. They are the person&rsquo;s own and are never signed.
        </p>
      )}
    </section>
  );
}
