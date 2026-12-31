import { SpecifyTermsResponseSchema } from '@rangefinder-dev/core';
import {
  agentContextReviewPrompt,
  checkTheWordsPrompt,
  standingGuidancePrompt,
} from '@rangefinder-dev/core/model';
import { useEffect, useState } from 'react';
import type { z } from 'zod';
import { CopyPrompt } from './CopyPrompt';
import { sendJobs } from './SliceJobs';

type Terms = z.infer<typeof SpecifyTermsResponseSchema>;
const MODEL_KIND_WORDS = {
  'more-than-one-sense': 'Used in more than one sense',
  'more-than-one-name': 'More than one name',
  'not-on-the-list': 'Not on the list',
} as const;

/**
 * Checking the words of a slice against the program's business terms (the book's example prompt 25):
 * what the rules found, a model's reading only where an admin allowed it, and the prompt to copy for
 * the person's own agent, which can read the code. A report: nothing is renamed or kept.
 */
function SliceWords({ sliceKey }: { sliceKey: string }) {
  const base = `/api/slices/${encodeURIComponent(sliceKey)}/specify/terms-check`;
  const [terms, setTerms] = useState<Terms | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    void sendJobs(base, SpecifyTermsResponseSchema).then((sent) => {
      if (current && sent.ok) setTerms(sent.data);
    });
    return () => {
      current = false;
    };
  }, [base]);
  const askModel = async () => {
    setBusy(true);
    setProblem(null);
    const sent = await sendJobs(base, SpecifyTermsResponseSchema, {});
    if (sent.ok) setTerms(sent.data);
    else setProblem(sent.reason);
    setBusy(false);
  };
  return (
    <div>
      {terms !== null && terms.terms.length === 0 && (
        <p className="muted">
          No list of business terms is set (specify.terms in the config file), so the rules have nothing to
          check the words against.
        </p>
      )}
      {terms !== null && terms.terms.length > 0 && (
        <>
          <p>
            {terms.findings.length === 0
              ? `The words of this slice use the ${terms.terms.length} business ${terms.terms.length === 1 ? 'term' : 'terms'} as listed: no other name for one was found.`
              : `${terms.findings.length} ${terms.findings.length === 1 ? 'thing' : 'things'} to look at in the words, by the program's list of business terms:`}
          </p>
          {terms.findings.length > 0 && (
            <ul>
              {terms.findings.map((f) => (
                <li key={f.words}>{f.words}</li>
              ))}
            </ul>
          )}
          <p className="muted">
            This is a report. Nothing is renamed: the product owner decides which word stands.
          </p>
        </>
      )}
      {terms?.modelAllowed === true && terms.model === null && (
        <p>
          <button type="button" className="button" disabled={busy} onClick={() => void askModel()}>
            Ask the agent to read the words too
          </button>
        </p>
      )}
      {problem && <p role="alert">{problem}</p>}
      {terms?.model && (
        <>
          <p>From a model ({terms.model.draftedBy}). Advice only: people decide.</p>
          {terms.model.findings.length === 0 ? (
            <p>It found nothing under the three questions.</p>
          ) : (
            <ul>
              {terms.model.findings.map((f) => (
                <li key={`${f.kind}-${f.quote}`}>
                  {MODEL_KIND_WORDS[f.kind]}: {f.quote} ({f.note})
                </li>
              ))}
            </ul>
          )}
          {terms.model.notices.map((n) => (
            <p key={n} className="muted">
              {n}
            </p>
          ))}
        </>
      )}
      <CopyPrompt
        what="checking the words of this slice"
        text={checkTheWordsPrompt({ slice: sliceKey, ...(terms ? { terms: terms.terms } : {}) })}
      />
    </div>
  );
}

/**
 * Prompts for the person's own agent, to copy: check the words of a slice, review what an agent is
 * given for it, and start a standing guidance file. No model is called by the copy prompts, and
 * nothing is sent; the check of the words also shows what the rules find.
 */
export function SlicePrompts({ sliceKey }: { sliceKey: string }) {
  return (
    <details>
      <summary>Prompts to copy for your own agent</summary>
      <SliceWords sliceKey={sliceKey} />
      <CopyPrompt
        what="reviewing what an agent is given for this slice"
        text={agentContextReviewPrompt({ slice: sliceKey })}
      />
      <CopyPrompt what="a standing guidance file for a repository" text={standingGuidancePrompt()} />
    </details>
  );
}
