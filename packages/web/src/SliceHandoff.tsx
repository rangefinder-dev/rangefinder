import {
  type HandoffResult,
  type HandoffView,
  HandoffViewSchema,
  handoffLineWords,
  type SlicePullRequest,
} from '@rangefinder-dev/core/model';
import { useCallback, useEffect, useState } from 'react';
import { api } from './api';
import { forgetAfterWrite } from './cache';
import { useHandoffEnabled } from './handoff-enabled';
import { noteRequest, Refused } from './note-api';

/**
 * "Hand to agent": Rangefinder prepares the work and starts the person's own agent in a separate
 * git worktree of their checkout. It never pushes, opens a pull request, moves a ticket or
 * merges: what follows is commands for the person to copy and run. Everything the agent said and
 * every title is shown as text.
 */

export interface HandoffTask {
  key: string;
  title: string;
  repo: string | null;
}

const base = (sliceKey: string) => `/api/slices/${encodeURIComponent(sliceKey)}/handoff`;

function CopyCommand({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <li>
      <code data-testid="handoff-command" className="handoff-command">
        {command}
      </code>{' '}
      <button
        type="button"
        className="button"
        onClick={() => {
          void navigator.clipboard?.writeText(command).then(() => setCopied(true));
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </li>
  );
}

function Result({
  result,
  busy,
  onDiscard,
}: {
  result: HandoffResult;
  busy: boolean;
  onDiscard: () => void;
}) {
  const [sure, setSure] = useState(false);
  return (
    <section aria-label="The latest hand-off">
      <h3>The latest hand-off</h3>
      <p>
        {result.state === 'started' && result.mode === 'paste'
          ? 'The pack is written and no agent was started.'
          : result.state === 'failed'
            ? `The agent did not finish. ${result.failed ?? ''}`
            : result.state === 'finished'
              ? 'The agent finished.'
              : 'Started.'}
      </p>
      <dl>
        <dt>Branch</dt>
        <dd className="key">{result.branch}</dd>
        {result.worktree && (
          <>
            <dt>Worktree</dt>
            <dd className="key">{result.worktree}</dd>
          </>
        )}
        {result.baseCommit && (
          <>
            <dt>Cut from</dt>
            <dd>
              <span className="key">{result.baseCommit.slice(0, 12)}</span>, the default branch as it is on
              this machine. Nothing was fetched.
            </dd>
          </>
        )}
        <dt>Commits on the branch</dt>
        <dd>{result.commitCount}</dd>
      </dl>
      {result.commits.length > 0 && (
        <ul aria-label="Commits">
          {result.commits.map((commit) => (
            <li key={commit.sha}>
              <span className="key">{commit.sha}</span> {commit.subject}
            </li>
          ))}
        </ul>
      )}
      {result.diffStat !== '' && <pre>{result.diffStat}</pre>}
      {result.uncommittedCount > 0 && (
        <>
          <p>
            Not committed ({result.uncommittedCount}
            {result.uncommittedCount > result.uncommitted.length
              ? `, ${result.uncommitted.length} shown`
              : ''}
            ):
          </p>
          <ul aria-label="Not committed">
            {result.uncommitted.map((row) => (
              <li key={row} className="key">
                {row}
              </li>
            ))}
          </ul>
        </>
      )}
      {result.said !== null && result.said !== '' && (
        <>
          <p>What the agent said:</p>
          <pre>{result.said}</pre>
        </>
      )}
      {result.pack !== null && (
        <>
          {result.packFile && (
            <p>
              Written to <span className="key">{result.packFile}</span>, beside the worktree and not in it.
            </p>
          )}
          <label>
            The pack
            <textarea readOnly rows={10} value={result.pack} aria-label="The pack" />
          </label>
        </>
      )}
      {result.commands.length > 0 && (
        <>
          <p>Next, with your own tools. Rangefinder runs none of these.</p>
          <ul aria-label="Commands to copy">
            {result.commands.map((command) => (
              <CopyCommand key={command} command={command} />
            ))}
          </ul>
        </>
      )}
      {sure ? (
        <p>
          This removes the worktree and the branch, and the ticket will say so.{' '}
          <button type="button" className="button" disabled={busy} onClick={onDiscard}>
            Yes, discard them
          </button>{' '}
          <button type="button" className="button" onClick={() => setSure(false)}>
            Keep them
          </button>
        </p>
      ) : (
        <p>
          <button type="button" className="button" disabled={busy} onClick={() => setSure(true)}>
            Discard the worktree and branch
          </button>
        </p>
      )}
    </section>
  );
}

function TaskPullRequests({ sliceKey, taskKey }: { sliceKey: string; taskKey: string }) {
  const [found, setFound] = useState<SlicePullRequest[] | null>(null);
  useEffect(() => {
    let live = true;
    // The same read the slice's own list is made from: no new request to the code host is made here.
    api
      .getSlicePullRequests(sliceKey)
      .then((answer) => {
        if (live) setFound(answer.pullRequests.filter((pr) => pr.mentions.includes(taskKey)));
      })
      .catch(() => {
        if (live) setFound(null);
      });
    return () => {
      live = false;
    };
  }, [sliceKey, taskKey]);
  if (found === null || found.length === 0) return null;
  return (
    <ul aria-label={`Pull requests that mention ${taskKey}`}>
      {found.map((pr) => (
        <li key={`${pr.repo}#${pr.number}`}>
          {pr.repo} #{pr.number} {pr.title}
        </li>
      ))}
    </ul>
  );
}

export function SliceHandoff({
  sliceKey,
  tasks,
  onRecorded,
}: {
  sliceKey: string;
  tasks: readonly HandoffTask[];
  onRecorded?: (() => void) | undefined;
}) {
  const on = useHandoffEnabled();
  const [task, setTask] = useState<string>('');
  const [view, setView] = useState<HandoffView | null>(null);
  const [comment, setComment] = useState('');
  const [another, setAnother] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const path = task === '' ? base(sliceKey) : `${base(sliceKey)}?task=${encodeURIComponent(task)}`;
  useEffect(() => {
    // Nothing is asked of the server where hand-off is not switched on.
    if (!on) return;
    let live = true;
    setView(null);
    noteRequest(path, HandoffViewSchema)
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
  }, [path, on]);

  const act = useCallback(
    async (target: string, body: Record<string, unknown>) => {
      setBusy(true);
      setFailure(null);
      try {
        setView(await noteRequest(target, HandoffViewSchema, body));
        setComment('');
        setAnother(false);
        forgetAfterWrite();
        onRecorded?.();
      } catch (error) {
        setFailure(
          error instanceof Refused && error.reason
            ? error.reason
            : 'That could not be done just now. Nothing was started that the ticket does not say.',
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
  const send = () =>
    act(base(sliceKey), {
      ...(task === '' ? {} : { task }),
      ...(gate === undefined ? {} : { comment }),
      ...(view.startAnotherNeeded ? { startAnother: true } : {}),
    });

  return (
    <section aria-label="Hand to agent">
      <h2>Hand to agent</h2>
      <p className="muted">
        Rangefinder prepares the work and starts your own agent in a separate copy of your checkout (a git
        worktree), on a branch of its own. It never pushes, opens a pull request, moves a ticket or merges:
        you do those yourself, with the commands shown after.
      </p>
      <label>
        What to hand off
        <select value={task} onChange={(event) => setTask(event.target.value)} aria-label="What to hand off">
          <option value="">The whole slice</option>
          {tasks.map((one) => (
            <option key={one.key} value={one.key}>
              {one.key}
            </option>
          ))}
        </select>
      </label>
      {task !== '' && <TaskPullRequests sliceKey={sliceKey} taskKey={task} />}
      {view.notes.length > 0 && (
        <ul className="muted">
          {view.notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      )}
      {!view.available ? (
        <p className="muted">{view.reason ?? 'A hand-off cannot be started here.'}</p>
      ) : (
        <>
          <p>
            {view.mode === 'paste'
              ? 'The pack is written for your own agent: none is started. '
              : `Agent: ${view.agent ?? 'none'}. `}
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
                  aria-label="Say why you are handing it off anyway"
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
              Start another anyway. A hand-off of this ticket was started a short while ago and is not
              recorded as ended.
            </label>
          )}
          <p>
            <button
              type="button"
              className="button"
              disabled={busy || needsComment || needsTick}
              onClick={send}
            >
              Hand to agent
            </button>{' '}
            {busy && <span className="muted">Working. An agent can take several minutes.</span>}
          </p>
        </>
      )}
      {failure && (
        <p role="alert" className="field-error">
          {failure}
        </p>
      )}
      {view.lines.length > 0 && (
        <>
          <h3>What the ticket says</h3>
          {view.olderLines > 0 && <p className="muted">{view.olderLines} older lines are not shown.</p>}
          <ul aria-label="Hand-off lines">
            {view.lines.map((line) => (
              <li key={`${line.at}${line.event}${line.branch}`}>{handoffLineWords(line)}</li>
            ))}
          </ul>
        </>
      )}
      {view.result && (
        <Result
          result={view.result}
          busy={busy}
          onDiscard={() => act(`${base(sliceKey)}/discard`, task === '' ? {} : { task })}
        />
      )}
    </section>
  );
}
