import {
  type ConnectionResponse,
  ConnectionResponseSchema,
  type MoveBoard,
  type MoveChoice,
  MoveRefusedResponseSchema,
  MoveResponseSchema,
  moveTargets,
  type PrioritiesResponse,
  PrioritiesResponseSchema,
  type Stage,
} from '@rangefinder-dev/core/model';
import {
  createContext,
  type DragEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router';
import { forgetAfterWrite, refreshEverything, remembered } from './cache';
import { stageLabel } from './stage-label';
import { TrackerLink } from './TrackerLink';

/**
 * Moving work from the boards. Nothing here changes what a board shows: a move is asked of the
 * server, which makes it in Jira as the person, and the board is then read again. A card never
 * looks moved until Jira says it is.
 *
 * Where the config file has not switched moves on, none of this draws anything or asks anything.
 */

/** Whether the config file lets people move work: what /api/me said. False until it has, and where it has not. */
export const MovesEnabledContext = createContext<boolean>(false);

/** What is being moved: one issue, where it stands, and what kind of card it is. */
export interface MoveIssue {
  key: string;
  stage: Stage;
  kind: 'slice' | 'task' | 'defect';
}

type Status =
  /** A limit would be passed: said, and the person decides. */
  | { phase: 'confirm'; toStage: Stage; advice: string }
  | { phase: 'moving'; words: string }
  | { phase: 'choose'; toStage: Stage; choices: MoveChoice[] }
  | { phase: 'failed'; message: string; url: string | null }
  /** Made: the board is being read again, and the card is still where the last reading put it. */
  | { phase: 'done'; words: string };

interface Mover {
  board: MoveBoard;
  /** The column a stage is drawn in on this board: a move is only ever to another column. */
  columnOf: (stage: Stage) => string;
  statusOf(key: string): Status | undefined;
  request(issue: MoveIssue, toStage: Stage): void;
  confirm(issue: MoveIssue): void;
  choose(issue: MoveIssue, transitionId: string): void;
  dismiss(key: string): void;
  rank(key: string, where: { before: string } | { after: string }): void;
  setPriority(key: string, priority: string): void;
  /** What is being dragged, if anything of ours is. */
  dragging: { current: MoveIssue | null };
}

const MoverContext = createContext<Mover | null>(null);

/** The mover of the board this is drawn on, or null: moves are off, or the person is not connected. */
export const useMover = (): Mover | null => useContext(MoverContext);

interface Refused {
  message: string;
  url: string | null;
  choices: MoveChoice[];
  code: string;
}

const UNREACHABLE =
  'Rangefinder could not be reached, so it is not known whether the move was made. Refresh to see what Jira now says.';
const UNREADABLE =
  'The server answered in a way this page does not understand. Refresh to see what Jira now says.';

/** One write, as JSON said to be JSON. The answer is the server's fixed phrase, or words of our own. */
async function send(path: string, body: unknown): Promise<{ ok: true } | { ok: false; refused: Refused }> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, refused: { message: UNREACHABLE, url: null, choices: [], code: 'network' } };
  }
  const answer: unknown = await response.json().catch(() => undefined);
  if (response.ok) {
    return MoveResponseSchema.safeParse(answer).success
      ? { ok: true }
      : { ok: false, refused: { message: UNREADABLE, url: null, choices: [], code: 'bad_response' } };
  }
  const refused = MoveRefusedResponseSchema.safeParse(answer);
  if (!refused.success) {
    return {
      ok: false,
      refused: {
        message: 'The move was not made: something went wrong.',
        url: null,
        choices: [],
        code: 'unknown',
      },
    };
  }
  // The cause is a few words of the server's own ("Jira answered 403"): said after the phrase.
  const cause = refused.data.cause ? ` (${refused.data.cause})` : '';
  return {
    ok: false,
    refused: {
      message: `${refused.data.message}${cause}`,
      url: refused.data.url,
      choices: refused.data.choices,
      code: refused.data.error,
    },
  };
}

const readConnection = (): Promise<ConnectionResponse> =>
  remembered('/api/connection', async () => {
    const response = await fetch('/api/connection', { headers: { accept: 'application/json' } });
    const parsed = ConnectionResponseSchema.safeParse(await response.json().catch(() => undefined));
    if (!response.ok || !parsed.success) throw new Error('connection');
    return parsed.data;
  });

/** The person's own connection, where moves are on: null while it is being read, and where they are off. */
export function useConnection(): ConnectionResponse | null {
  const enabled = useContext(MovesEnabledContext);
  const [connection, setConnection] = useState<ConnectionResponse | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    readConnection().then(
      (read) => {
        if (current) setConnection(read);
      },
      // Not known: the board is shown as it always was, with nothing to move with.
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [enabled]);
  return enabled ? connection : null;
}

/** Where a person who has not connected is sent. One line, near the top of a board. */
function ConnectLine({ connection }: { connection: ConnectionResponse }) {
  return (
    <p className="notice move-connect">
      {connection.needsReconnect
        ? 'Jira no longer accepts your connection, so you cannot move work from here. '
        : 'To move work from here, as yourself: '}
      <Link to="/settings#connection">Connect your Jira account</Link>
    </p>
  );
}

/**
 * Wraps a board so that its cards can be moved. With moves off, or before the person's connection
 * is known, it is the board and nothing more.
 */
export function MovesBoard({
  board,
  data,
  columnOf = (stage) => stage,
  advice,
  children,
}: {
  board: MoveBoard;
  /** What the board was last read as: when it changes, a move that was made has been read back. */
  data: unknown;
  columnOf?: (stage: Stage) => string;
  /** What moving this issue to that stage would do to a limit, when it would pass one. */
  advice?: (issue: MoveIssue, toStage: Stage) => string | null;
  children: ReactNode;
}) {
  const connection = useConnection();
  const [statuses, setStatuses] = useState<ReadonlyMap<string, Status>>(new Map());
  const dragging = useRef<MoveIssue | null>(null);
  /** Kept in refs so that the mover is the same object from one draw to the next. */
  const adviceRef = useRef(advice);
  adviceRef.current = advice;
  const columnRef = useRef(columnOf);
  columnRef.current = columnOf;

  const set = useCallback((key: string, status: Status | null) => {
    setStatuses((held) => {
      const next = new Map(held);
      if (status === null) next.delete(key);
      else next.set(key, status);
      return next;
    });
  }, []);

  /** Where the keyboard goes when what it was on has gone: the card's own "Move to" control. */
  const focusControl = useCallback((key: string) => {
    // After the draw that removes the button that was pressed.
    setTimeout(() => {
      document.querySelector<HTMLElement>(`[data-move-control="${CSS.escape(key)}"]`)?.focus();
    }, 0);
  }, []);

  const act = useCallback(
    async (key: string, path: string, body: unknown, words: string, toStage?: Stage) => {
      set(key, { phase: 'moving', words });
      const answer = await send(path, body);
      if (answer.ok) {
        set(key, { phase: 'done', words });
        // Something was changed in Jira: nothing this tab holds can be trusted, and every part of
        // the page in view reads again. What is shown stays until the new answer arrives.
        forgetAfterWrite();
        refreshEverything();
        return;
      }
      const { refused } = answer;
      if (refused.code === 'choose_transition' && refused.choices.length > 0 && toStage !== undefined) {
        set(key, { phase: 'choose', toStage, choices: refused.choices });
        return;
      }
      // Part of it may have been done, or it is not known: the board is read again all the same.
      if (['move_partial', 'jira_unavailable', 'network'].includes(refused.code)) {
        forgetAfterWrite();
        refreshEverything();
      }
      set(key, { phase: 'failed', message: refused.message, url: refused.url });
      focusControl(key);
    },
    [set, focusControl],
  );

  const live = useMemo<Mover>(() => {
    const movePath = (key: string) => `/api/issues/${encodeURIComponent(key)}/move`;
    const move = (key: string, toStage: Stage, transitionId?: string) =>
      void act(
        key,
        movePath(key),
        transitionId === undefined ? { toStage } : { toStage, transitionId },
        `Moving to ${stageLabel(toStage)}`,
        toStage,
      );
    return {
      board,
      columnOf: (stage) => columnRef.current(stage),
      statusOf: (key) => statuses.get(key),
      request: (issue, toStage) => {
        const said = adviceRef.current?.(issue, toStage) ?? null;
        if (said !== null) set(issue.key, { phase: 'confirm', toStage, advice: said });
        else move(issue.key, toStage);
      },
      confirm: (issue) => {
        const status = statuses.get(issue.key);
        if (status?.phase === 'confirm') move(issue.key, status.toStage);
      },
      choose: (issue, transitionId) => {
        const status = statuses.get(issue.key);
        if (status?.phase === 'choose') move(issue.key, status.toStage, transitionId);
      },
      dismiss: (key) => {
        set(key, null);
        focusControl(key);
      },
      rank: (key, where) => void act(key, `/api/issues/${encodeURIComponent(key)}/rank`, where, 'Reordering'),
      setPriority: (key, priority) =>
        void act(
          key,
          `/api/issues/${encodeURIComponent(key)}/priority`,
          { priority },
          'Setting the priority',
        ),
      dragging,
    };
  }, [board, statuses, act, set, focusControl]);

  // A new reading of the board has arrived: what was made is now shown by the board itself.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new reading is the reason to run
  useEffect(() => {
    setStatuses((held) => {
      const done = [...held].filter(([, status]) => status.phase === 'done').map(([key]) => key);
      if (done.length === 0) return held;
      const next = new Map(held);
      for (const key of done) next.delete(key);
      // The card was drawn again, perhaps in another column: the keyboard follows it there if it
      // was left on nothing.
      const last = done.at(-1);
      if (
        last !== undefined &&
        (document.activeElement === null || document.activeElement === document.body)
      ) {
        focusControl(last);
      }
      return next;
    });
  }, [data]);

  if (connection === null || !connection.enabled) return <>{children}</>;
  if (!connection.connected) {
    return (
      <>
        <ConnectLine connection={connection} />
        {children}
      </>
    );
  }
  return <MoverContext.Provider value={live}>{children}</MoverContext.Provider>;
}

/** The targets a card may be moved to from the board it is on: every other column the board has for it. */
function targetsOf(mover: Mover, issue: MoveIssue): Stage[] {
  const here = mover.columnOf(issue.stage);
  return moveTargets(mover.board, issue.stage).filter((stage) => mover.columnOf(stage) !== here);
}

/** The first button of what has just appeared takes the keyboard: it was on a control that is now busy or gone. */
function useFocusOnAppear(shown: boolean) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (shown) ref.current?.focus();
  }, [shown]);
  return ref;
}

/**
 * What a card needs to be moved: what to put on its list item so that it can be dragged, and the
 * "Move to" control that does the same from the keyboard. Both are nothing where moves are off, the
 * person is not connected, or the board has no other column for the card.
 */
export function useMoveCard(issue: MoveIssue): {
  item: {
    draggable?: true;
    onDragStart?: (event: DragEvent) => void;
    onDragEnd?: () => void;
    'data-moving'?: true;
  };
  control: ReactNode;
} {
  const mover = useMover();
  if (!mover) return { item: {}, control: null };
  const targets = targetsOf(mover, issue);
  const status = mover.statusOf(issue.key);
  const busy = status?.phase === 'moving' || status?.phase === 'done';
  return {
    item:
      targets.length === 0
        ? {}
        : {
            draggable: true,
            onDragStart: (event) => {
              mover.dragging.current = issue;
              // Firefox starts no drag without data. The key is all that is said, and nothing reads it back.
              event.dataTransfer?.setData('text/plain', issue.key);
              if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
            },
            onDragEnd: () => {
              mover.dragging.current = null;
            },
            ...(busy ? { 'data-moving': true as const } : {}),
          },
    control: <MoveControl mover={mover} issue={issue} targets={targets} />,
  };
}

function MoveControl({ mover, issue, targets }: { mover: Mover; issue: MoveIssue; targets: Stage[] }) {
  const id = useId();
  const status = mover.statusOf(issue.key);
  const confirm = useFocusOnAppear(status?.phase === 'confirm');
  const first = useFocusOnAppear(status?.phase === 'choose');
  if (targets.length === 0 && status === undefined) return null;
  const busy = status?.phase === 'moving' || status?.phase === 'done';
  return (
    <div className="move">
      {targets.length > 0 && (
        <>
          <label className="visually-hidden" htmlFor={id}>
            Move {issue.key} to
          </label>
          {/* Never disabled: the keyboard stays on it while the move is made. A second choice waits. */}
          <select
            id={id}
            className="move-select"
            data-move-control={issue.key}
            value=""
            aria-busy={busy}
            onChange={(event) => {
              const to = targets.find((stage) => stage === event.target.value);
              if (to !== undefined && !busy) mover.request(issue, to);
            }}
          >
            <option value="">Move to...</option>
            {targets.map((stage) => (
              <option key={stage} value={stage}>
                {stageLabel(stage)}
              </option>
            ))}
          </select>
        </>
      )}
      {status?.phase === 'confirm' && (
        <div className="move-ask">
          {/* Advice, not a rule: the limit is the team's, and the person may still go ahead. */}
          <span>{status.advice}</span>{' '}
          <button type="button" className="button" ref={confirm} onClick={() => mover.confirm(issue)}>
            Move anyway
          </button>{' '}
          <button type="button" className="button" onClick={() => mover.dismiss(issue.key)}>
            Cancel
          </button>
        </div>
      )}
      {busy && (
        <span className="move-busy" role="status">
          {status.phase === 'done' ? `${status.words}: done, reading the board again` : status.words}
        </span>
      )}
      {status?.phase === 'choose' && (
        <fieldset className="move-ask">
          <legend>
            Jira offers more than one way to move {issue.key} to {stageLabel(status.toStage)}
          </legend>
          {status.choices.map((choice, at) => (
            <button
              key={choice.id}
              type="button"
              className="button"
              ref={at === 0 ? first : undefined}
              onClick={() => mover.choose(issue, choice.id)}
            >
              {/* Jira's own names, shown as text. */}
              {choice.name} (to {choice.toStatus})
            </button>
          ))}
          <button type="button" className="button" onClick={() => mover.dismiss(issue.key)}>
            Cancel
          </button>
        </fieldset>
      )}
      {status?.phase === 'failed' && (
        <div className="move-failed">
          <span role="alert">{status.message}</span>{' '}
          {status.url !== null && (
            <TrackerLink url={status.url} name={`Open ${issue.key}`}>
              open {issue.key}
            </TrackerLink>
          )}{' '}
          <button type="button" className="button" onClick={() => mover.dismiss(issue.key)}>
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * What to put on a column's cell so that a card can be dropped there: a function of the stage the
 * cell stands for. Nothing where there is nothing to move with. Only a card of this page, being
 * dragged from another column this board lets it go to, is taken: anything else falls through.
 */
export function useDropZones(): (stage: Stage) => {
  onDragOver?: (event: DragEvent) => void;
  onDragLeave?: (event: DragEvent) => void;
  onDrop?: (event: DragEvent) => void;
} {
  const mover = useMover();
  return (stage) => {
    if (!mover) return {};
    const taking = (): { issue: MoveIssue; to: Stage } | null => {
      const issue = mover.dragging.current;
      if (!issue) return null;
      const to = targetsOf(mover, issue).find((target) => mover.columnOf(target) === mover.columnOf(stage));
      return to === undefined ? null : { issue, to };
    };
    return {
      onDragOver: (event) => {
        if (!taking()) return;
        // Saying it may be dropped here is what makes the browser allow the drop.
        event.preventDefault();
        event.currentTarget.setAttribute('data-drop', 'over');
      },
      onDragLeave: (event) => event.currentTarget.removeAttribute('data-drop'),
      onDrop: (event) => {
        event.currentTarget.removeAttribute('data-drop');
        const taken = taking();
        mover.dragging.current = null;
        if (!taken) return;
        event.preventDefault();
        mover.request(taken.issue, taken.to);
      },
    };
  };
}

type PriorityState =
  | { phase: 'closed' }
  | { phase: 'loading' }
  | { phase: 'open'; priorities: PrioritiesResponse }
  | { phase: 'failed'; message: string };

/** A defect's priority, from the names Jira allows this person to give it: asked for only when opened. */
export function PriorityControl({ issueKey }: { issueKey: string }) {
  const mover = useMover();
  const id = useId();
  const [state, setState] = useState<PriorityState>({ phase: 'closed' });
  const select = useRef<HTMLSelectElement>(null);
  const open = state.phase === 'open';
  useEffect(() => {
    if (open) select.current?.focus();
  }, [open]);
  if (!mover) return null;
  const load = async () => {
    setState({ phase: 'loading' });
    try {
      const response = await fetch(`/api/issues/${encodeURIComponent(issueKey)}/priorities`, {
        headers: { accept: 'application/json' },
      });
      const answer: unknown = await response.json().catch(() => undefined);
      if (!response.ok) {
        const refused = MoveRefusedResponseSchema.safeParse(answer);
        setState({
          phase: 'failed',
          message: refused.success ? refused.data.message : 'The priorities could not be read.',
        });
        return;
      }
      const parsed = PrioritiesResponseSchema.safeParse(answer);
      setState(
        parsed.success
          ? { phase: 'open', priorities: parsed.data }
          : { phase: 'failed', message: UNREADABLE },
      );
    } catch {
      setState({ phase: 'failed', message: 'Rangefinder could not be reached.' });
    }
  };
  return (
    <div className="move move-priority">
      {state.phase !== 'open' && (
        <button
          type="button"
          className="button"
          aria-label={`Change the priority of ${issueKey}`}
          aria-busy={state.phase === 'loading'}
          onClick={() => state.phase !== 'loading' && void load()}
        >
          Priority...
        </button>
      )}
      {state.phase === 'failed' && (
        <span role="alert" className="move-failed">
          {state.message}
        </span>
      )}
      {state.phase === 'open' &&
        (state.priorities.allowed.length === 0 ? (
          <span className="move-failed">Jira lets you set no priority on this issue.</span>
        ) : (
          <>
            <label className="visually-hidden" htmlFor={id}>
              Priority of {issueKey}
            </label>
            <select
              id={id}
              ref={select}
              className="move-select"
              data-move-control={issueKey}
              value={state.priorities.current ?? ''}
              onChange={(event) => {
                const chosen = state.priorities.allowed.find((name) => name === event.target.value);
                if (chosen !== undefined && chosen !== state.priorities.current) {
                  mover.setPriority(issueKey, chosen);
                }
              }}
            >
              {/* A priority Jira no longer allows, or none: shown, and cannot be chosen again. */}
              {(state.priorities.current === null ||
                !state.priorities.allowed.includes(state.priorities.current)) && (
                <option value={state.priorities.current ?? ''} disabled>
                  {state.priorities.current ?? 'No priority'}
                </option>
              )}
              {state.priorities.allowed.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </>
        ))}
    </div>
  );
}

/** Reordering one slice among those it is listed with, in the tracker's own order of rank. */
export function RankControls({
  issueKey,
  above,
  below,
  top,
}: {
  issueKey: string;
  /** The slice just above it in the list it is in, or null when it is first there. */
  above: string | null;
  below: string | null;
  /** The highest-ranked slice of the column on the whole board, or null when this is it. */
  top: string | null;
}) {
  const mover = useMover();
  if (!mover) return null;
  const busy = ['moving', 'done'].includes(mover.statusOf(issueKey)?.phase ?? '');
  const button = (label: string, name: string, where: { before: string } | { after: string } | null) =>
    where !== null && (
      <button
        type="button"
        className="button move-rank"
        aria-label={`${name} ${issueKey}`}
        onClick={() => !busy && mover.rank(issueKey, where)}
      >
        {label}
      </button>
    );
  return (
    <span className="move-ranks">
      {button('Up', 'Move up', above === null ? null : { before: above })}
      {button('Down', 'Move down', below === null ? null : { after: below })}
      {button('Top', 'Move to top', top === null ? null : { before: top })}
    </span>
  );
}

/** What a move did not do, beside the card it was for: for cards that have no "Move to" control. */
export function MoveStatusLine({ issueKey }: { issueKey: string }) {
  const mover = useMover();
  const status = mover?.statusOf(issueKey);
  if (!mover || !status) return null;
  if (status.phase === 'moving' || status.phase === 'done') {
    return (
      <span className="move-busy" role="status">
        {status.phase === 'done' ? `${status.words}: done, reading the board again` : status.words}
      </span>
    );
  }
  if (status.phase !== 'failed') return null;
  return (
    <span className="move-failed">
      <span role="alert">{status.message}</span>{' '}
      <button type="button" className="button" onClick={() => mover.dismiss(issueKey)}>
        Dismiss
      </button>
    </span>
  );
}
