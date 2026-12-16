import {
  type BrokenGate,
  type MoveChoice,
  MoveRefusedResponseSchema,
  MoveResponseSchema,
  type RightSizeAnswer,
  STAGES,
  type Stage,
} from '@rangefinder-dev/core/model';
import { type FormEvent, useId, useState } from 'react';
import { Link } from 'react-router';
import { forgetAfterWrite } from './cache';
import { GateWords, type RightSizeAsk, RightSizeQuestion, TOO_BIG, useConnection } from './moves';
import { stageLabel } from './stage-label';

/**
 * Moving an incident from its own page: it is on no board. The same request a card's move makes,
 * as the person, with their own Jira connection. A gate asks for a comment here, in the same
 * place, and with it the move goes ahead: nothing is ever prevented. Where the server asks the
 * right-size question (it does when it cannot read what the item is, and so asks all that could
 * apply), the question is shown and answered here too. Nothing is shown where
 * moves are off, and a person who has not connected is told where to.
 */

type Asked =
  | { phase: 'idle' }
  | { phase: 'gate'; gates: BrokenGate[]; ask?: RightSizeAsk }
  | { phase: 'choose'; choices: MoveChoice[] }
  | { phase: 'refused'; message: string };

export function IncidentMove({
  incidentKey,
  stage,
  onMoved,
}: {
  incidentKey: string;
  stage: Stage | null;
  /** The move was made, or something was written: what there is to say of it, to be shown once the page is read again. */
  onMoved: (said: string) => void;
}) {
  // The incident's own route: it moves an incident and nothing else. The server decides what the item is.
  return (
    <ItemMove
      path={`/api/incidents/${encodeURIComponent(incidentKey)}/move`}
      noun="incident"
      stage={stage}
      onMoved={onMoved}
    />
  );
}

/**
 * One item moved from a page that is no board, by the ordinary move: as the person, with their
 * own Jira connection, every gate asked as usual and never preventing. With `only`, the one
 * stage it is offered for (a slice whose flag is on for everyone, offered Released): a button,
 * and nothing is sent until it is pressed.
 */
export function ItemMove({
  path,
  noun,
  stage,
  only,
  onMoved,
}: {
  path: string;
  noun: string;
  stage: Stage | null;
  only?: Stage;
  onMoved: (said: string) => void;
}) {
  const connection = useConnection();
  const selectId = useId();
  const targets = only ? [only] : STAGES.filter((one) => one !== stage);
  const [to, setTo] = useState<Stage>(
    only ?? (targets.includes('closed') ? 'closed' : (targets[0] ?? 'closed')),
  );
  const [asked, setAsked] = useState<Asked>({ phase: 'idle' });
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [size, setSize] = useState<RightSizeAnswer | undefined>(undefined);
  if (connection === null || !connection.enabled) return null;
  if (!connection.connected) {
    return (
      <p className="notice move-connect">
        To move this {noun} from here, as yourself:{' '}
        <Link to="/connections#connection">Connect your Jira account</Link>
      </p>
    );
  }
  const send = async (
    more: { comment?: string; gates?: string[]; transitionId?: string; rightSize?: RightSizeAnswer } = {},
  ) => {
    if (busy) return;
    setBusy(true);
    try {
      const response = await fetch(path, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ toStage: to, ...more }),
      });
      const body: unknown = await response.json().catch(() => undefined);
      if (response.ok) {
        const done = MoveResponseSchema.safeParse(body);
        forgetAfterWrite();
        setComment('');
        setSize(undefined);
        setAsked({ phase: 'idle' });
        const said = done.success
          ? [done.data.written, ...done.data.beside].filter((line) => line !== '').join(' ')
          : '';
        onMoved(said || 'The move was made.');
        return;
      }
      const refused = MoveRefusedResponseSchema.safeParse(body);
      if (!refused.success) {
        setAsked({ phase: 'refused', message: 'The move could not be made just now.' });
      } else if (refused.data.error === 'comment_needed') {
        setAsked({
          phase: 'gate',
          gates: refused.data.gates,
          ...(refused.data.rightSize ? { ask: refused.data.rightSize } : {}),
        });
      } else if (refused.data.error === 'choose_transition' && refused.data.choices.length > 0) {
        setAsked({ phase: 'choose', choices: refused.data.choices });
      } else {
        // Something may have been written before it was said: what the tracker holds is read again.
        if (refused.data.changed) {
          forgetAfterWrite();
          onMoved(refused.data.message);
        } else {
          setAsked({ phase: 'refused', message: refused.data.message });
        }
      }
    } catch {
      setAsked({ phase: 'refused', message: 'Rangefinder could not be reached, so nothing was moved.' });
    } finally {
      setBusy(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (asked.phase === 'gate') {
      // "No" or "not sure" behaves as the too-big gate does: the words answer it as well.
      const sized = asked.ask ? size : undefined;
      const ids = asked.gates.map((gate) => gate.id);
      if (sized !== undefined && sized !== 'yes' && !ids.includes(TOO_BIG)) ids.push(TOO_BIG);
      void send({
        ...(sized !== undefined ? { rightSize: sized } : {}),
        ...(ids.length > 0 ? { comment, gates: ids } : {}),
      });
    } else {
      void send();
    }
  };
  return (
    <form onSubmit={submit} className="stack">
      <p>
        {only ? (
          asked.phase !== 'gate' && (
            <button type="submit" className="button" disabled={busy}>
              Move to {stageLabel(only)}
            </button>
          )
        ) : (
          <>
            <label htmlFor={selectId}>Move this {noun} to</label>{' '}
            <select
              id={selectId}
              value={to}
              disabled={busy}
              onChange={(event) => {
                setTo(event.target.value as Stage);
                // Another stage is another move: what was asked of the last one is not this one's.
                setAsked({ phase: 'idle' });
                setSize(undefined);
              }}
            >
              {targets.map((one) => (
                <option key={one} value={one}>
                  {stageLabel(one)}
                </option>
              ))}
            </select>{' '}
            {asked.phase !== 'gate' && (
              <button type="submit" className="button" disabled={busy}>
                Move
              </button>
            )}
          </>
        )}
      </p>
      {asked.phase === 'gate' && (
        <>
          {asked.ask && <RightSizeQuestion ask={asked.ask} value={size} onChange={setSize} />}
          {(asked.gates.length > 0 || (asked.ask && size !== undefined && size !== 'yes')) && (
            <GateWords gates={asked.gates} value={comment} onChange={setComment} />
          )}
          <p>
            <button
              type="submit"
              className="button"
              disabled={busy || (asked.ask !== undefined && size === undefined)}
            >
              {asked.gates.length === 0 && (size === undefined || size === 'yes')
                ? 'Move'
                : 'Move with this comment'}
            </button>{' '}
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => setAsked({ phase: 'idle' })}
            >
              Do not move
            </button>
          </p>
        </>
      )}
      {asked.phase === 'choose' && (
        <p>
          The workflow offers several ways to make this move:{' '}
          {asked.choices.map((choice) => (
            <button
              key={choice.id}
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void send({ transitionId: choice.id })}
            >
              {choice.name}
            </button>
          ))}
        </p>
      )}
      {asked.phase === 'refused' && (
        <p role="alert" className="notice notice-warning">
          {asked.message}
        </p>
      )}
    </form>
  );
}
