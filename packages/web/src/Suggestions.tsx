import {
  type FeatureSlicingResponse,
  FeatureSlicingResponseSchema,
  MAX_OFFER_PASTE,
  normaliseSuggestionName,
  type SliceCandidatesResponse,
  SliceCandidatesResponseSchema,
} from '@rangefinder-dev/core/model';
import { useRef, useState } from 'react';
import { explainRefusal, noteRequest } from './note-api';
import { FormField } from './ui/FormField';
import { Panel } from './ui/Panel';

type Suggestion = SliceCandidatesResponse['candidates'][number];

const SAID: Record<string, string> = {
  writes_off: 'Writing to the tracker is switched off here, so a dismissal cannot be kept.',
  note_unreadable:
    'The note that keeps dismissed suggestions could not be read, so nothing was written over it.',
  gather_not_configured:
    'No agent is configured, so nothing can be drafted here. Set "agent" in the config file.',
};

/**
 * Suggested slices, drafted by a model when a person asks, beside the feature's real slices and
 * never among them. They are text: nothing is created by asking. A person may use one as the
 * start of a real slice (where authoring is on), or dismiss it. A dismissal is kept on the
 * feature's own ticket where writing is on, by a normalised name, so it holds on every device;
 * where writing is off it hides the suggestion for this page view only, and says so.
 */
export function Suggestions({
  path,
  given,
  data,
  authoring,
  onWritten,
  onUse,
}: {
  path: string;
  /** How many real slices the model will be given. */
  given: number;
  data: FeatureSlicingResponse;
  authoring: boolean;
  onWritten: (page: FeatureSlicingResponse) => void;
  onUse: (suggestion: { title: string; outcome: string }) => void;
}) {
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [answer, setAnswer] = useState<SliceCandidatesResponse | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [showDismissed, setShowDismissed] = useState(false);
  // Dismissed on this page only, where nothing can be kept.
  const [here, setHere] = useState<ReadonlySet<string>>(new Set());
  const writing = useRef(false);

  const kept = new Set(data.dismissed);
  const isHidden = (one: Suggestion): boolean => {
    const name = normaliseSuggestionName(one.title);
    return kept.has(name) || here.has(name);
  };

  const ask = async () => {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      setAnswer(
        await noteRequest(
          `${path}/slice-candidates`,
          SliceCandidatesResponseSchema,
          description.trim() === '' ? {} : { description },
        ),
      );
    } catch (error) {
      setFailure(explainRefusal(error, SAID));
    } finally {
      setBusy(false);
    }
  };

  const copy = async (one: Suggestion) => {
    const text = [one.title, one.outcome, ...(one.why ? [one.why] : [])].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopied(one.id);
    } catch {
      setCopied(null);
      setFailure('That could not be copied here: select the words and copy them.');
    }
  };

  /** Dismiss, or bring back: kept on the feature where writing is on, else for this page view. */
  const change = async (one: Suggestion, act: 'dismiss' | 'restore') => {
    const name = normaliseSuggestionName(one.title);
    if (!data.canWrite) {
      setHere((now) => {
        const next = new Set(now);
        if (act === 'dismiss') next.add(name);
        else next.delete(name);
        return next;
      });
      return;
    }
    if (writing.current) return;
    writing.current = true;
    setFailure(null);
    try {
      onWritten(
        await noteRequest(`${path}/dismissed-suggestions`, FeatureSlicingResponseSchema, {
          [act]: [one.title],
        }),
      );
    } catch (error) {
      setFailure(explainRefusal(error, SAID));
    } finally {
      writing.current = false;
    }
  };

  const hidden = answer ? answer.candidates.filter(isHidden) : [];
  const shown = answer ? answer.candidates.filter((one) => !isHidden(one) || showDismissed) : [];
  const words = (n: number) => (n === 1 ? 'suggestion' : 'suggestions');

  return (
    <Panel title="Suggested slices">
      <p className="suggestion-label">
        <span className="badge">Suggestions, not tickets</span>
      </p>
      <p className="muted">
        Ask the agent to suggest slices this feature does not have yet. It is given this feature's title, the
        titles and intents of its {given} {given === 1 ? 'slice' : 'slices'}, and what you paste below.
        Nothing is created by asking.
      </p>
      <FormField label="What is known about the feature, pasted (optional)">
        <textarea
          rows={3}
          maxLength={MAX_OFFER_PASTE}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
        />
      </FormField>
      <p>
        <button type="button" className="button" aria-disabled={busy} onClick={ask}>
          Suggest candidate slices
        </button>
        {busy && (
          <span className="muted" role="status">
            {' '}
            Asking the agent
          </span>
        )}
      </p>
      {failure && (
        <p role="alert" className="notice notice-error">
          {failure}
        </p>
      )}
      {answer && (
        <>
          <p className="muted">
            Drafted by {answer.draftedBy} from this feature’s title, its {answer.given.slices}{' '}
            {answer.given.slices === 1 ? 'slice' : 'slices'} and what you pasted. Rangefinder creates nothing:
            {authoring
              ? ' use a suggestion as a slice, or copy it into the tracker, if you want it.'
              : ' copy a candidate into the tracker if you want it.'}
          </p>
          {answer.notices.map((notice) => (
            <p key={notice} className="notice">
              {notice}
            </p>
          ))}
          {!data.canWrite && (
            <p className="muted">
              Dismissing hides a suggestion only for this page view: writing to the tracker is switched off,
              so it is not kept.
            </p>
          )}
          {hidden.length > 0 && (
            <p className="suggestion-hidden">
              <span>
                {hidden.length} {words(hidden.length)} {hidden.length === 1 ? 'is' : 'are'} hidden because{' '}
                {hidden.length === 1 ? 'it was' : 'they were'} dismissed.
              </span>{' '}
              <button
                type="button"
                className="button"
                aria-pressed={showDismissed}
                onClick={() => setShowDismissed((now) => !now)}
              >
                {showDismissed ? 'Hide dismissed' : 'Show dismissed'}
              </button>
            </p>
          )}
          {answer.candidates.length === 0 ? (
            <p>The agent suggested no slice that the feature does not already have.</p>
          ) : shown.length === 0 ? (
            <p>Every suggestion was dismissed.</p>
          ) : (
            <ul className="suggestion-list" aria-label="Suggested slices">
              {shown.map((one) => {
                const dismissed = isHidden(one);
                return (
                  <li key={one.id} className={dismissed ? 'suggestion suggestion-dismissed' : 'suggestion'}>
                    {/* A model's words: text, and nothing else. */}
                    <strong>{one.title}</strong>
                    <span>{one.outcome}</span>
                    {one.why && <span className="muted">{one.why}</span>}
                    {dismissed && <span className="muted">Dismissed.</span>}
                    <span className="suggestion-actions">
                      {dismissed ? (
                        <button
                          type="button"
                          className="button"
                          aria-label={`Restore: ${one.title}`}
                          onClick={() => change(one, 'restore')}
                        >
                          Restore
                        </button>
                      ) : (
                        <>
                          {authoring && (
                            <button
                              type="button"
                              className="button"
                              aria-label={`Use as a slice: ${one.title}`}
                              onClick={() => onUse({ title: one.title, outcome: one.outcome })}
                            >
                              Use as a slice
                            </button>
                          )}
                          <button
                            type="button"
                            className="button"
                            aria-label={`Copy: ${one.title}`}
                            onClick={() => copy(one)}
                          >
                            Copy
                          </button>
                          <button
                            type="button"
                            className="button"
                            aria-label={`Dismiss: ${one.title}`}
                            onClick={() => change(one, 'dismiss')}
                          >
                            Dismiss
                          </button>
                        </>
                      )}
                      {copied === one.id && (
                        <span className="muted" role="status">
                          Copied
                        </span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </Panel>
  );
}
