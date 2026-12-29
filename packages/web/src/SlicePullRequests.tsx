import type { SlicePullRequest } from '@rangefinder-dev/core/model';
import { useCallback } from 'react';
import { Link } from 'react-router';
import { api } from './api';
import { ErrorHelp, errorMessage, TableRegion, useLoad } from './load';
import { useModules } from './modules';
import { reviewLabel, reviewTotalsLine } from './review-label';

/** The state in words. A draft is still open, but "open" would suggest it is ready to look at. */
function stateLabel(pullRequest: SlicePullRequest): string {
  if (pullRequest.state === 'merged') return 'Merged';
  if (pullRequest.state === 'closed') return 'Closed without merging';
  return pullRequest.draft ? 'Draft' : 'Open';
}

/**
 * The pull requests that mention the slice or its tasks. It loads apart from the slice, so that
 * source control being down never hides what the tracker knows.
 */
export function SlicePullRequests({ sliceKey }: { sliceKey: string }) {
  const load = useCallback(() => api.getSlicePullRequests(sliceKey), [sliceKey]);
  const { state, retry } = useLoad(load);
  // The review screen exists only where the module is on; elsewhere there is nothing to link to.
  const reviews = useModules()?.review === true;

  // Nothing is shown until the answer is in, so the section does not flash up on a deployment that
  // has no source control configured: there, there is nothing to show and nothing wrong.
  if (state.status === 'loading') return null;
  if (state.status === 'loaded' && !state.data.configured) return null;

  return (
    <section>
      <h2>Pull requests</h2>
      {state.status === 'failed' && (
        <p className="muted">
          {errorMessage(state.error)} <ErrorHelp error={state.error} />{' '}
          <button type="button" className="button" onClick={retry}>
            Retry
          </button>
        </p>
      )}
      {state.status === 'loaded' && (
        <>
          {state.data.notes.length > 0 && (
            <ul className="muted">
              {state.data.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          )}
          {state.data.pullRequests.length === 0 ? (
            <p className="muted">No pull request mentions this slice or its tasks yet</p>
          ) : (
            <>
              {/* Plain text, no colour: it reports where the reviews stand, and people decide. */}
              {reviews && state.data.reviewTotals && <p>{reviewTotalsLine(state.data.reviewTotals)}</p>}
              <TableRegion label="Pull requests">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">Pull request</th>
                      <th scope="col">Title</th>
                      <th scope="col">State</th>
                      <th scope="col">Mentions</th>
                      {reviews && <th scope="col">Review</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {state.data.pullRequests.map((pullRequest) => {
                      const name = `${pullRequest.repo} #${pullRequest.number}`;
                      return (
                        <tr key={name}>
                          <td className="key">
                            {pullRequest.url === null ? (
                              name
                            ) : (
                              <a href={pullRequest.url} rel="noreferrer">
                                {name}
                              </a>
                            )}
                          </td>
                          <td>{pullRequest.title}</td>
                          <td>{stateLabel(pullRequest)}</td>
                          <td className="key">{pullRequest.mentions.join(', ')}</td>
                          {reviews && (
                            <td className="nowrap">
                              <Link
                                to={`/reviews/${pullRequest.repo.split('/').map(encodeURIComponent).join('/')}/${pullRequest.number}`}
                                // The words on show come first, so the link is found by what it says.
                                aria-label={
                                  pullRequest.review
                                    ? `${reviewLabel(pullRequest.review)}: review of ${name}`
                                    : `Review ${name}`
                                }
                              >
                                {pullRequest.review ? reviewLabel(pullRequest.review) : 'Review'}
                              </Link>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TableRegion>
            </>
          )}
        </>
      )}
    </section>
  );
}
