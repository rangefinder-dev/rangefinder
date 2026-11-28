import { useId, useState } from 'react';

/**
 * "Copy a prompt for this": a prompt for a step Rangefinder makes no model call for, as text a
 * person copies into their own agent. Copy-only: pressing the button copies, and nothing is
 * asked of the server. Where the clipboard is not to be had, the text is shown to select by hand.
 */
export function CopyPrompt({ what, text }: { what: string; text: string }) {
  const id = useId();
  const [said, setSaid] = useState<'copied' | 'failed' | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setSaid('copied');
    } catch {
      setSaid('failed');
    }
  };
  return (
    <div className="copy-prompt">
      <p className="muted">
        A prompt to copy into your own agent. Rangefinder calls no model for this, and whoever uses what comes
        back answers for it.
      </p>
      <p>
        <button type="button" className="button" onClick={() => void copy()}>
          Copy a prompt for this: {what}
        </button>{' '}
        <span role="status">
          {said === 'copied' && 'Copied. Paste it into your own agent, and change it to fit.'}
          {said === 'failed' && 'It could not be copied: select the text below and copy it by hand.'}
        </span>
      </p>
      {said === 'failed' && (
        <>
          <label htmlFor={id} className="visually-hidden">
            The prompt for {what}
          </label>
          <textarea id={id} readOnly rows={10} value={text} className="move-gates-words" />
        </>
      )}
    </div>
  );
}
