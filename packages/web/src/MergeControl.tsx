import { type MergePreview, MergePreviewSchema, MergeResponseSchema } from '@rangefinder-dev/core/model';
import { useContext, useEffect, useId, useRef, useState } from 'react';
import { forgetAfterWrite } from './cache';
import { LinkedText } from './LinkedText';
import { GithubSignInContext } from './moves';

/**
 * Merging a pull request as yourself (docs/pr-actions.md). Shown only when an admin turned it on and you
 * have connected your own GitHub account. One click opens what will merge; a second, on "Merge now",
 * merges it with your own account. Rangefinder never merges anything by itself, and GitHub's own
 * rules still apply. The words that come back are the server's fixed ones; nothing of GitHub's is shown.
 */

const METHOD = {
  merge: 'a merge commit',
  squash: 'one squashed commit',
  rebase: 'a rebase',
} as const;

const shortSha = (sha: string): string => sha.slice(0, 7);

function checksLine(checks: MergePreview['checks']): string {
  if (!checks.known) return 'The code host did not say how the checks stand.';
  const parts = [`${checks.passed} passed`, `${checks.failed} failed`, `${checks.pending} pending`];
  return `Checks on the latest commit: ${parts.join(', ')}.`;
}

/** The server's own fixed words for a refusal. Nothing that was sent is ever in them. */
function wordsOf(answer: unknown): string {
  const said = (answer as { message?: unknown } | undefined)?.message;
  return typeof said === 'string' && said.length <= 400 ? said : 'That did not work: nothing was merged.';
}

export function MergeControl({
  address,
  done,
  onMerged,
}: {
  address: string;
  /** What a merge just made said, held by the page so that reading the page again does not lose it. */
  done: string[] | null;
  onMerged: (said: string[]) => void;
}) {
  const signInSetUp = useContext(GithubSignInContext);
  const base = `/api/pr-merge/${address}`;
  const headingId = useId();
  const confirmHeading = useRef<HTMLHeadingElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!signInSetUp || done) return;
    let current = true;
    fetch(base, { headers: { accept: 'application/json' } })
      .then(async (response) => {
        const body: unknown = await response.json().catch(() => undefined);
        if (!current || !response.ok) return;
        const parsed = MergePreviewSchema.safeParse(body);
        // Anything this page does not understand shows no control: there is nothing here to guess at.
        if (parsed.success) setPreview(parsed.data);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [base, signInSetUp, done]);

  useEffect(() => {
    if (confirming) confirmHeading.current?.focus();
  }, [confirming]);

  if (done) {
    return (
      <section className="panel" aria-labelledby={headingId}>
        <h2 id={headingId}>Merge</h2>
        <ul role="status">
          {done.map((line) => (
            <li key={line}>
              <LinkedText text={line} />
            </li>
          ))}
        </ul>
      </section>
    );
  }
  if (!preview?.enabled || !preview.connected || !preview.pullRequest) return null;
  const pr = preview.pullRequest;

  const merge = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    let response: Response;
    try {
      response = await fetch(base, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        // The head commit that was shown: if there has been a push since, nothing is merged.
        body: JSON.stringify({ headSha: pr.headSha }),
      });
    } catch {
      setBusy(false);
      setError('Rangefinder could not be reached. Nothing was merged.');
      return;
    }
    const answer: unknown = await response.json().catch(() => undefined);
    forgetAfterWrite();
    setBusy(false);
    const parsed = response.ok ? MergeResponseSchema.safeParse(answer) : null;
    if (parsed?.success) {
      setConfirming(false);
      onMerged([parsed.data.message, ...parsed.data.notices]);
      return;
    }
    setError(
      response.ok ? 'The server answered in a way this page does not understand: reload.' : wordsOf(answer),
    );
  };

  return (
    <section className="panel" aria-labelledby={headingId}>
      <h2 id={headingId}>Merge</h2>
      {!confirming && (
        <>
          <p className="muted">
            Merges this pull request with your own GitHub account, when you ask. Rangefinder never merges by
            itself, and GitHub's own rules still apply.
          </p>
          {preview.cannotNow && <p className="notice">{preview.cannotNow}</p>}
          <p>
            <button
              type="button"
              className="button"
              ref={openButton}
              aria-disabled={preview.cannotNow !== null}
              onClick={() => preview.cannotNow === null && setConfirming(true)}
            >
              Merge this pull request
            </button>
          </p>
        </>
      )}
      {confirming && (
        <section aria-label="Confirm the merge">
          <h3 tabIndex={-1} ref={confirmHeading}>
            This will merge
          </h3>
          <ul>
            <li>
              Pull request: {pr.repo} #{pr.number}, {pr.title}
            </li>
            <li>
              Into the branch <code>{pr.baseRef}</code>, as {METHOD[preview.method]}, at commit{' '}
              <code>{shortSha(pr.headSha)}</code>.
            </li>
            <li>{checksLine(preview.checks)}</li>
          </ul>
          {preview.gates.length > 0 && (
            <>
              <p>What the review and its gates say (advice: they do not stop a merge):</p>
              <ul>
                {preview.gates.map((line) => (
                  <li key={line}>
                    <LinkedText text={line} />
                  </li>
                ))}
              </ul>
            </>
          )}
          <p className="muted">
            It is done with your own GitHub account, and the gate log of the slice records it. If the pull
            request has changed since you opened this page, or GitHub's rules say it cannot be merged yet,
            nothing is merged.
          </p>
          {error !== null && (
            <p className="notice notice-error" role="alert">
              {error}
            </p>
          )}
          <p>
            <button type="button" className="button" aria-disabled={busy} onClick={() => void merge()}>
              {busy ? 'Merging' : 'Merge now'}
            </button>{' '}
            <button
              type="button"
              className="button"
              onClick={() => {
                setConfirming(false);
                setError(null);
                setTimeout(() => openButton.current?.focus(), 0);
              }}
            >
              Cancel
            </button>
          </p>
        </section>
      )}
    </section>
  );
}
