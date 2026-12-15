import {
  MAX_OFFER_PASTE,
  type RequestOverlapResponse,
  RequestOverlapResponseSchema,
  type RequestSummaryResponse,
  RequestSummaryResponseSchema,
} from '@rangefinder-dev/core/model';
import { useState } from 'react';
import { usePageTitle } from './load';
import { useModules } from './modules';
import { explainRefusal, noteRequest } from './note-api';
import { FormField } from './ui/FormField';
import { PageHeader } from './ui/PageHeader';
import { Panel } from './ui/Panel';

/*
 * A new request, before anyone commits to it: pasted, then summarised on one page in the book's
 * shape (who asked, the outcome wanted, what is known, what is not) and held against the titles
 * of what exists. A model drafts; a person reads each line and copies what they want. Nothing is
 * kept and nothing is created.
 */

const SAID: Record<string, string> = {
  gather_not_configured:
    'No agent is configured, so nothing can be drafted here. Set "agent" in the config file.',
  bad_request: 'Paste the request first: some text, at most 60,000 characters.',
};

/** One copy of some words to the clipboard, saying when it could not be done. */
function CopyButton({ text, label, name }: { text: string; label: string; name?: string }) {
  const [said, setSaid] = useState<string | null>(null);
  return (
    <>
      <button
        type="button"
        className="button"
        aria-label={name ?? label}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setSaid('Copied');
          } catch {
            setSaid('Could not be copied here: select the words and copy them.');
          }
        }}
      >
        {label}
      </button>
      {said && (
        <span className="muted" role="status">
          {' '}
          {said}
        </span>
      )}
    </>
  );
}

/** The summary as plain text, for copying whole. */
export function summaryText(summary: RequestSummaryResponse['summary']): string {
  const list = (lines: string[]) =>
    lines.length ? lines.map((line) => `- ${line}`) : ['- (nothing listed)'];
  return [
    `Who asked: ${summary.whoAsked ?? '(the request does not say)'}`,
    `The outcome wanted: ${summary.outcome ?? '(the request does not say)'}`,
    'What is known:',
    ...list(summary.known),
    'What is not known:',
    ...list(summary.notKnown),
  ].join('\n');
}

function Lines({ lines }: { lines: string[] }) {
  if (lines.length === 0) return <p className="muted">Nothing listed.</p>;
  return (
    <ul className="spec-list">
      {lines.map((line) => (
        <li key={line}>
          {/* A model's words: text, and nothing else. */}
          <span>{line}</span> <CopyButton text={line} label="Copy" name={`Copy: ${line}`} />
        </li>
      ))}
    </ul>
  );
}

function Part({ value }: { value: string | null }) {
  if (value === null) return <p className="muted">The request does not say.</p>;
  return (
    <p>
      <span>{value}</span> <CopyButton text={value} label="Copy" name={`Copy: ${value}`} />
    </p>
  );
}

export function RequestPage() {
  usePageTitle('A new request');
  const on = useModules()?.specify === true;
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [summary, setSummary] = useState<RequestSummaryResponse | null>(null);
  const [overlap, setOverlap] = useState<RequestOverlapResponse | null>(null);
  const empty = text.trim() === '';

  const ask = async (what: 'summary' | 'overlap') => {
    if (busy || empty) return;
    setBusy(true);
    setFailure(null);
    try {
      if (what === 'summary') {
        setSummary(await noteRequest('/api/requests/summary', RequestSummaryResponseSchema, { text }));
      } else {
        setOverlap(await noteRequest('/api/requests/overlap', RequestOverlapResponseSchema, { text }));
      }
    } catch (error) {
      setFailure(explainRefusal(error, SAID));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="page">
      <PageHeader title="A new request" />
      {!on ? (
        <p className="notice">
          Drafting from a request is part of Specify, which is switched off here (modules.specify).
        </p>
      ) : (
        <>
          <p className="muted">
            Paste a request to have it summarised on one page, or held against what already exists. Only the
            text you paste, and for overlap the titles of the features and slices there are, is sent to the
            agent. What comes back is a draft for you to read and copy: nothing is kept, and Rangefinder
            creates nothing.
          </p>
          <Panel>
            <FormField label="The request, pasted">
              <textarea
                rows={8}
                maxLength={MAX_OFFER_PASTE}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            </FormField>
            <p className="controls">
              <button
                type="button"
                className="button"
                aria-disabled={busy || empty}
                onClick={() => ask('summary')}
              >
                Summarise on one page
              </button>{' '}
              <button
                type="button"
                className="button"
                aria-disabled={busy || empty}
                onClick={() => ask('overlap')}
              >
                Look for overlap
              </button>
              {busy && (
                <span className="muted" role="status">
                  Asking the agent
                </span>
              )}
            </p>
          </Panel>
          {failure && (
            <p role="alert" className="notice notice-error">
              {failure}
            </p>
          )}
          {summary && (
            <Panel title="Summary">
              <p className="muted">Drafted by {summary.draftedBy}. Nothing is kept: copy what you want.</p>
              {summary.notices.map((notice) => (
                <p key={notice} className="notice">
                  {notice}
                </p>
              ))}
              <h3>Who asked</h3>
              <Part value={summary.summary.whoAsked} />
              <h3>The outcome wanted</h3>
              <Part value={summary.summary.outcome} />
              <h3>What is known</h3>
              <Lines lines={summary.summary.known} />
              <h3>What is not known</h3>
              <Lines lines={summary.summary.notKnown} />
              <p>
                <CopyButton text={summaryText(summary.summary)} label="Copy the whole summary" />
              </p>
            </Panel>
          )}
          {overlap && (
            <Panel title="Overlap">
              <p className="muted">
                The agent was given the titles of {overlap.given.features}{' '}
                {overlap.given.features === 1 ? 'feature' : 'features'} and {overlap.given.slices}{' '}
                {overlap.given.slices === 1 ? 'slice' : 'slices'}, and nothing else of them. This is advice:
                it has not read what they hold.
              </p>
              {overlap.notices.map((notice) => (
                <p key={notice} className="notice">
                  {notice}
                </p>
              ))}
              {overlap.overlaps.length === 0 ? (
                <p>The agent found no overlap with the titles it was given.</p>
              ) : (
                <ul className="spec-list">
                  {overlap.overlaps.map((one) => (
                    <li key={one.id}>
                      <span>
                        {one.kind === 'feature' ? 'Feature' : 'Slice'}: {one.title}
                      </span>
                      <br />
                      <span className="muted">{one.why}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          )}
        </>
      )}
    </section>
  );
}
