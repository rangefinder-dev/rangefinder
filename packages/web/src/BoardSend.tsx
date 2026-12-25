import { useId, useState } from 'react';
import { z } from 'zod';
import { explainRefusal, noteRequest } from './note-api';

/**
 * Posting the walk-the-board summary to the team's chat, through the notifier the config file
 * names. The page shows the exact words first; nothing is posted until the person confirms, and the
 * post says who sent it. Where there is no notifier, nothing is shown at all.
 */

const PreviewSchema = z.object({
  available: z.boolean(),
  via: z.string().nullable(),
  text: z.string().nullable(),
  digest: z.string().nullable(),
});
const SentSchema = z.object({ sent: z.literal(true) });

const SAID: Record<string, string> = {
  board_changed:
    'The board changed since you looked. Nothing was posted: look at the new words and try again.',
  sent_just_now: 'The summary was posted a moment ago. Nothing was posted again.',
  notifier_unavailable: 'The chat could not be reached. Nothing was posted.',
  read_only: 'Your role may look and not change anything, so you cannot post.',
};

type Shown =
  | { step: 'idle' }
  | { step: 'looking' }
  | { step: 'confirm'; text: string; digest: string; via: string | null }
  | { step: 'posting' }
  | { step: 'done' };

export function BoardSend({ teamQuery }: { teamQuery: string }) {
  const [shown, setShown] = useState<Shown>({ step: 'idle' });
  const [problem, setProblem] = useState('');
  // Whether there is anything to offer is known only after the server has been asked once.
  const [offered, setOffered] = useState<boolean | null>(null);
  const textId = useId();
  const path = `/api/board/send${teamQuery}`;

  const look = async () => {
    setProblem('');
    setShown({ step: 'looking' });
    try {
      const got = await noteRequest(path, PreviewSchema);
      if (!got.available || got.text === null || got.digest === null) {
        setOffered(false);
        setShown({ step: 'idle' });
        return;
      }
      setOffered(true);
      setShown({ step: 'confirm', text: got.text, digest: got.digest, via: got.via });
    } catch (error) {
      setProblem(explainRefusal(error, SAID));
      setShown({ step: 'idle' });
    }
  };
  const post = async (digest: string) => {
    setProblem('');
    setShown({ step: 'posting' });
    try {
      await noteRequest(path, SentSchema, { digest });
      setShown({ step: 'done' });
    } catch (error) {
      setProblem(explainRefusal(error, SAID));
      setShown({ step: 'idle' });
    }
  };

  if (offered === false) {
    return (
      <p className="muted" role="status">
        No chat is configured to post the summary to: see the notifier setting in docs/board.md.
      </p>
    );
  }
  return (
    <section className="panel" aria-label="Post the summary to the team's chat">
      {shown.step === 'confirm' ? (
        <>
          <p>
            This exact text will be posted to the team's chat{shown.via ? ` (${shown.via})` : ''}, as sent by
            you:
          </p>
          <textarea id={textId} readOnly rows={12} value={shown.text} aria-label="What will be posted" />
          <p>
            <button type="button" className="button" onClick={() => void post(shown.digest)}>
              Post it
            </button>{' '}
            <button type="button" className="button" onClick={() => setShown({ step: 'idle' })}>
              Cancel
            </button>
          </p>
        </>
      ) : (
        <p>
          <button
            type="button"
            className="button"
            aria-disabled={shown.step === 'looking' || shown.step === 'posting'}
            onClick={() => {
              if (shown.step === 'idle' || shown.step === 'done') void look();
            }}
          >
            Post to the team's chat
          </button>{' '}
          <span className="muted">You see the words first, and nothing is posted until you say so.</span>
        </p>
      )}
      <div role="status">
        {shown.step === 'done' && <p>Posted. It said that you sent it.</p>}
        {problem && <p className="field-error">{problem}</p>}
      </div>
    </section>
  );
}
