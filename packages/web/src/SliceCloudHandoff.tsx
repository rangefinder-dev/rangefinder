import { type CloudHandoffView, CloudHandoffViewSchema, handoffLineWords } from '@rangefinder-dev/core/model';
import { useCallback, useEffect, useState } from 'react';
import { forgetAfterWrite } from './cache';
import { useCloudHandoffEnabled } from './cloud-handoff-enabled';
import { noteRequest, Refused } from './note-api';
import type { HandoffTask } from './SliceHandoff';

/**
 * "Hand to the cloud": the pack is sent to cloud-agents, which runs it, pushes the branch and
 * opens a draft pull request. Rangefinder does none of those. What cloud-agents says is shown as
 * it stands, and the proof its runner captured is labelled as captured, never as verified: it
 * counts for nothing in the ready conditions.
 */

const base = (sliceKey: string) => `/api/slices/${encodeURIComponent(sliceKey)}/cloud-handoff`;

export function SliceCloudHandoff({
  sliceKey,
  tasks,
  onRecorded,
}: {
  sliceKey: string;
  tasks: readonly HandoffTask[];
  onRecorded?: (() => void) | undefined;
}) {
  const on = useCloudHandoffEnabled();
  const [task, setTask] = useState('');
  const [view, setView] = useState<CloudHandoffView | null>(null);
  const [comment, setComment] = useState('');
  const [another, setAnother] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const suffix = task === '' ? '' : `?task=${encodeURIComponent(task)}`;

  useEffect(() => {
    if (!on) return;
    let live = true;
    setView(null);
    noteRequest(`${base(sliceKey)}${suffix}`, CloudHandoffViewSchema)
      .then((answer) => {
        if (live) setView(answer);
      })
      .catch(() => {
        // A page that can show the slice must not fail for this: nothing is offered.
        if (live) setView(null);
      });
    return () => {
      live = false;
    };
  }, [sliceKey, suffix, on]);

  const act = useCallback(
    async (target: string, body: Record<string, unknown>) => {
      setBusy(true);
      setFailure(null);
      try {
        setView(await noteRequest(target, CloudHandoffViewSchema, body));
        setComment('');
        setAnother(false);
        forgetAfterWrite();
        onRecorded?.();
      } catch (error) {
        setFailure(
          error instanceof Refused && error.reason
            ? error.reason
            : 'That could not be done just now. Nothing was sent that the ticket does not say.',
        );
      }
      setBusy(false);
    },
    [onRecorded],
  );

  if (!on || view === null || !view.enabled) return null;
  const gate = view.gates[0];
  const needsComment = gate !== undefined && comment.trim() === '';
  const needsTick = view.startAnotherNeeded && !another;
  const run = view.run;
  const taskBody = task === '' ? {} : { task };

  return (
    <section aria-label="Hand to the cloud">
      <h2>Hand to the cloud</h2>
      <p className="muted">
        Rangefinder sends the pack to cloud-agents, which runs it, pushes the branch and opens a draft pull
        request. Rangefinder never pushes, opens a pull request, moves a ticket or merges.
      </p>
      <label>
        What to hand off
        <select
          value={task}
          onChange={(event) => setTask(event.target.value)}
          aria-label="What to hand to the cloud"
        >
          <option value="">The whole slice</option>
          {tasks.map((one) => (
            <option key={one.key} value={one.key}>
              {one.key}
            </option>
          ))}
        </select>
      </label>
      {view.notes.length > 0 && (
        <ul className="muted">
          {view.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {view.unreadable !== null && <p role="alert">{view.unreadable}</p>}
      {!view.available ? (
        <p className="muted">{view.reason ?? 'A hand-off to the cloud cannot be started here.'}</p>
      ) : (
        <>
          <p>
            Repo <span className="key">{view.repo}</span>, branch <span className="key">{view.branch}</span>.
          </p>
          {gate !== undefined && (
            <div>
              <p>
                {gate.name}: {gate.reason} It does not stop the hand-off.
              </p>
              <label>
                Say why you are handing it off anyway. The comment is kept on the ticket.
                <textarea
                  rows={3}
                  value={comment}
                  maxLength={1000}
                  aria-label="Say why you are handing it to the cloud anyway"
                  onChange={(event) => setComment(event.target.value)}
                />
              </label>
            </div>
          )}
          {view.startAnotherNeeded && (
            <label>
              <input
                type="checkbox"
                checked={another}
                onChange={(event) => setAnother(event.target.checked)}
              />{' '}
              Start another anyway. A cloud hand-off of this ticket was started a short while ago and is not
              recorded as ended.
            </label>
          )}
          <p>
            <button
              type="button"
              className="button"
              disabled={busy || needsComment || needsTick}
              onClick={() =>
                act(base(sliceKey), {
                  ...taskBody,
                  ...(gate === undefined ? {} : { comment }),
                  ...(view.startAnotherNeeded ? { startAnother: true } : {}),
                })
              }
            >
              Hand to the cloud
            </button>
          </p>
        </>
      )}
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
      {view.problem !== null && (
        <p role="alert" data-testid="cloud-problem">
          {view.problem.words}
        </p>
      )}
      {view.space !== undefined && view.space !== null && (
        <section aria-label="The slice's space in cloud-agents">
          <h3>The slice’s space in cloud-agents</h3>
          <p data-testid="cloud-space-state">{view.space.words}</p>
          {view.space.url !== null && (
            <p>
              <a href={view.space.url} target="_blank" rel="noopener noreferrer">
                Open the space in cloud-agents
              </a>
            </p>
          )}
          {view.space.planSaved && (
            <p className="muted" data-testid="cloud-space-plan">
              The slice’s approved plan was saved there as draft {view.space.planVersion}
              {view.space.planHash !== null && (
                <>
                  {' '}
                  (plan <span className="key">{view.space.planHash.slice(0, 12)}</span>)
                </>
              )}
              . Approving it there is the space owner’s own act; Rangefinder cannot.
              {view.space.planApproved ? ' It is approved there.' : ''}
              {view.space.planChanged
                ? ' The approved plan has changed since: it is not saved there again by itself.'
                : ''}
            </p>
          )}
          {run === null && view.space.id !== null && (
            <p>
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => act(`${base(sliceKey)}/check`, taskBody)}
              >
                Check on the space
              </button>
            </p>
          )}
        </section>
      )}
      {run !== null && (
        <section aria-label="The latest cloud run">
          <h3>The latest cloud run</h3>
          <p data-testid="cloud-state">{run.words}</p>
          <dl>
            <dt>Branch</dt>
            <dd className="key">{run.branch}</dd>
            <dt>Run status</dt>
            <dd>{run.runStatus}</dd>
            {run.commitsAhead !== null && (
              <>
                <dt>Commits on the branch</dt>
                <dd>{run.commitsAhead}</dd>
              </>
            )}
            {run.pullRequest !== null && (
              <>
                <dt>Draft pull request</dt>
                <dd>
                  <a href={run.pullRequest.url} target="_blank" rel="noopener noreferrer">
                    #{run.pullRequest.number}
                  </a>
                </dd>
              </>
            )}
            {run.pushCode !== null && (
              <>
                <dt>Push code</dt>
                <dd className="key">{run.pushCode}</dd>
              </>
            )}
            <dt>Capture</dt>
            <dd>{run.capture.words}</dd>
            {run.ledger !== null && (
              <>
                <dt>Ledger</dt>
                <dd>
                  {run.ledger.total} entries, {run.ledger.pendingReview} to review, {run.ledger.blockingCount}{' '}
                  blocking
                </dd>
              </>
            )}
            <dt>Proof</dt>
            <dd data-testid="cloud-proof">
              {run.proof.label}. {run.proof.note}
            </dd>
          </dl>
          <p>
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => act(`${base(sliceKey)}/check`, taskBody)}
            >
              Check on the run
            </button>
          </p>
        </section>
      )}
      {view.lines.length > 0 && (
        <>
          <h3>What the ticket says</h3>
          {view.olderLines > 0 && <p className="muted">{view.olderLines} older lines are not shown.</p>}
          <ul aria-label="Cloud hand-off lines">
            {view.lines.map((line) => (
              <li key={`${line.at}${line.event}${line.session ?? ''}`}>{handoffLineWords(line)}</li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
