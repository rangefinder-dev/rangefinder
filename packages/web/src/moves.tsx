import {
  type BrokenGate,
  type ConnectionResponse,
  ConnectionResponseSchema,
  commentCounts,
  type GroupMember,
  MAX_GATE_COMMENT,
  type MoveBoard,
  type MoveChoice,
  type MoveKind,
  MoveRefusedResponseSchema,
  MoveResponseSchema,
  moveTargets,
  type PrioritiesResponse,
  PrioritiesResponseSchema,
  type RightSizeAnswer,
  type Stage,
  stageIndex,
} from '@rangefinder-dev/core/model';
import {
  createContext,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Link } from 'react-router';
import { beginAtlassianSignIn } from './atlassian-sign-in';
import { forgetAfterWrite, refreshEverything, remembered } from './cache';
import { clearLocalMove, setLocalMove } from './local-moves';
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
/** Whether people may connect their own GitHub account here (`sourceControl.userAuth`). */
export const GithubSignInContext = createContext<boolean>(false);

/** What is being moved: one issue, where it stands, and what kind of card it is. */
export interface MoveIssue {
  key: string;
  stage: Stage;
  kind: MoveKind;
  /** False when the server says it would not move this card: it then has no control and is not dragged. */
  movable?: boolean | undefined;
}

/** What a move to a stage is sent with, once the person has answered what was asked of them. */
interface Sending {
  toStage: Stage;
  transitionId?: string;
  confirmLabels?: true;
  /** For a slice shown from several stories: the way chosen for each story that has several. */
  transitions?: Record<string, string>;
  /** For a slice shown from several stories: exactly the keys the server listed and the person confirmed. */
  confirmMembers?: string[];
  /** What the server said stands for that list. */
  confirmPlan?: string;
  /** Where the move breaks a gate: why it is made all the same, in the person's own words. */
  comment?: string;
  /** The gates those words answer: the ids the server named. */
  gates?: string[];
  /** Right-sizing at the pull: the person's answer to the one question, where it was asked. */
  rightSize?: RightSizeAnswer;
  /** A claim: the team that takes the slice. Sent to the claim route; the owner is whoever is signed in. */
  claimTeam?: string;
}

/** The right-size question as the server asked it, with what it offers when the answer is not yes. */
export type RightSizeAsk = { question: string; offer: string };

type Status =
  /** A limit would be passed: said, and the person decides. */
  | { phase: 'confirm'; sending: Sending; advice: string }
  /** The move changes labels in Jira: exactly which is said, and the person decides. */
  | {
      phase: 'labels';
      sending: Sending;
      add: string[];
      remove: string[];
      gates: BrokenGate[];
      ask?: RightSizeAsk;
    }
  /** The move breaks a gate: each is named with its reason, and the person says why. Then it goes ahead. */
  | { phase: 'gate'; sending: Sending; gates: BrokenGate[]; ask?: RightSizeAsk }
  /**
   * The slice is several tickets in Jira: every one the server says would change is listed, and
   * the person decides. `again` when a list was already confirmed and is no longer the one there is.
   */
  | {
      phase: 'group';
      sending: Sending;
      members: GroupMember[];
      plan: string;
      again: boolean;
      /** The gates the move breaks as well: answered in the same confirmation, with a comment. */
      gates: BrokenGate[];
      ask?: RightSizeAsk;
    }
  | { phase: 'moving'; words: string }
  /** `forKeys`: the stories of a slice the choice is for, when it is for some of several. */
  | { phase: 'choose'; sending: Sending; choices: MoveChoice[]; forKeys?: string[] }
  /** `members`: for a slice shown from several stories, what became of each ticket. */
  | { phase: 'failed'; message: string; url: string | null; members?: GroupMember[] }
  /** Something to know that is not a refusal: the move was made, and this is what is not yet shown. */
  | { phase: 'note'; message: string }
  /** Made: the board is being read again, and the card is still where the last reading put it. */
  | { phase: 'done'; words: string };

interface Mover {
  board: MoveBoard;
  /** The column a stage is drawn in on this board: a move is only ever to another column. */
  columnOf: (stage: Stage) => string;
  statusOf(key: string): Status | undefined;
  /** Whether a request for this card is on its way: there is only ever one at a time. */
  busy(key: string): boolean;
  request(issue: MoveIssue, toStage: Stage): void;
  /**
   * Go ahead with what was asked about: past a limit, with the labels that were named, or past
   * a gate with `comment`, the person's words on why.
   */
  confirm(issue: MoveIssue, comment?: string, rightSize?: RightSizeAnswer): void;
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

type Sent =
  | { ok: true; readBack: boolean; written: string; beside: string[] }
  | {
      ok: false;
      message: string;
      url: string | null;
      choices: MoveChoice[];
      labels: { add: string[]; remove: string[] } | null;
      /** For a slice shown from several stories: each ticket, as the server found or left it. */
      members: GroupMember[];
      plan: string | null;
      /** The gates the move breaks, when a comment is needed before it is made. */
      gates: BrokenGate[];
      /** The right-size question, where it is to be answered in the same confirmation. */
      rightSize: RightSizeAsk | null;
      code: string;
      /** Whether Jira may have been changed all the same: the board is then read again. */
      changed: boolean;
    };

const UNREACHABLE =
  'Rangefinder could not be reached, so it is not known whether the move was made. Refresh to see what Jira now says.';
const UNREADABLE =
  'The server answered in a way this page does not understand. Refresh to see what Jira now says.';
/** How long a card may say "done, reading the board again" before it says the board has not been read. */
const DONE_SHOWN_MS = 10_000;

/** One write, as JSON said to be JSON. The answer is the server's fixed phrase, or words of our own. */
async function send(path: string, body: unknown): Promise<Sent> {
  const failed = (message: string, code: string, changed = true): Sent => ({
    ok: false,
    message,
    url: null,
    choices: [],
    labels: null,
    members: [],
    plan: null,
    gates: [],
    rightSize: null,
    code,
    // Not known, unless whoever calls says nothing can have been: read the board again.
    changed,
  });
  let response: Response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    return failed(UNREACHABLE, 'network');
  }
  const answer: unknown = await response.json().catch(() => undefined);
  if (response.ok) {
    const done = MoveResponseSchema.safeParse(answer);
    return done.success
      ? { ok: true, readBack: done.data.now !== null, written: done.data.written, beside: done.data.beside }
      : failed(UNREADABLE, 'bad_response');
  }
  const refused = MoveRefusedResponseSchema.safeParse(answer);
  if (!refused.success) {
    // A body the server would not take, with its plain reason (a comment that is too long, say).
    const reason =
      typeof answer === 'object' && answer !== null && 'reason' in answer && typeof answer.reason === 'string'
        ? answer.reason.slice(0, 400)
        : null;
    // Refused before anything was done: nothing can have changed.
    if (reason !== null) return failed(`The move was not made: ${reason}`, 'bad_request', false);
    return failed('The move was not made as asked: something went wrong.', 'unknown');
  }
  // The cause is a few words of the server's own ("Jira answered 403"): said after the phrase.
  const cause = refused.data.cause ? ` (${refused.data.cause})` : '';
  return {
    ok: false,
    message: `${refused.data.message}${cause}`,
    url: refused.data.url,
    choices: refused.data.choices,
    labels: refused.data.labels,
    members: refused.data.members,
    plan: refused.data.plan,
    gates: refused.data.gates,
    rightSize: refused.data.rightSize ?? null,
    code: refused.data.error,
    changed: refused.data.changed,
  };
}

/**
 * The first lot of stories that have to be asked about together: those the server says have
 * several ways to make the move, and the same ways. A slice whose stories share a workflow is
 * then asked about once, not once for each ticket.
 */
function firstChoice(members: readonly GroupMember[]): { keys: string[]; choices: MoveChoice[] } | null {
  const open = members.filter((member) => member.reason === 'choose_transition' && member.choices.length > 0);
  const first = open[0];
  if (!first) return null;
  const ways = (member: GroupMember) =>
    JSON.stringify(member.choices.map((choice) => [choice.id, choice.name]));
  const same = open.filter((member) => ways(member) === ways(first));
  return { keys: same.map((member) => member.key), choices: first.choices };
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
      {connection.oauthAvailable && <SignInButton again={connection.needsReconnect} />}{' '}
      <Link to="/connections#connection">
        {connection.oauthAvailable ? 'Other ways to connect' : 'Connect your Jira account'}
      </Link>
    </p>
  );
}

/** One click to Atlassian's sign-in, from the board itself. A failure is said in words of ours, beside it. */
function SignInButton({ again }: { again: boolean }) {
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <button
        type="button"
        className="button"
        aria-disabled={busy}
        onClick={() => {
          if (busy) return;
          setBusy(true);
          setMessage(null);
          void beginAtlassianSignIn().then((said) => {
            if (said === null) return;
            setBusy(false);
            setMessage(said);
          });
        }}
      >
        {again ? 'Connect with Atlassian again' : 'Connect with Atlassian'}
      </button>
      {message !== null && <span role="alert"> {message}</span>}
    </>
  );
}

/** Connected, but the sign-in ends soon unless it is used: said once, with the one click to renew it. */
function LapseLine({ connection }: { connection: ConnectionResponse }) {
  return (
    <p className="notice move-connect">
      Your Atlassian sign-in ends on{' '}
      {new Date(connection.lapsesAt ?? 0).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
      })}{' '}
      unless it is used before then: moving work renews it. <SignInButton again />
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
  claim,
  children,
}: {
  board: MoveBoard;
  /** What the board was last read as: when it changes, a move that was made has been read back. */
  data: unknown;
  columnOf?: (stage: Stage) => string;
  /** What moving this issue to that stage would do to a limit, when it would pass one. */
  advice?: (issue: MoveIssue, toStage: Stage) => string | null;
  /** The team a move of this issue to that stage is a claim for, when it is one: nothing is claimed unasked. */
  claim?: (issue: MoveIssue, toStage: Stage) => string | null;
  children: ReactNode;
}) {
  const connection = useConnection();
  const [statuses, setStatuses] = useState<ReadonlyMap<string, Status>>(new Map());
  const dragging = useRef<MoveIssue | null>(null);
  /** Kept in refs so that what a card is given does not change with every draw of the page. */
  const adviceRef = useRef(advice);
  adviceRef.current = advice;
  const claimRef = useRef(claim);
  claimRef.current = claim;
  const columnRef = useRef(columnOf);
  columnRef.current = columnOf;
  /** The statuses as they stand now, for what must decide before the next draw: one request at a time. */
  const now = useRef(statuses);
  now.current = statuses;
  /** The timers that turn a "done" nobody followed up into a note, by card. */
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const set = useCallback((key: string, status: Status | null) => {
    const next = new Map(now.current);
    if (status === null) next.delete(key);
    else next.set(key, status);
    // Set here as well as in state: a second request in the same moment sees the first.
    now.current = next;
    setStatuses(next);
    // The card is drawn where it was asked to go only while the request is on its way or read back.
    if (status?.phase !== 'moving' && status?.phase !== 'done') clearLocalMove(key);
    const timer = timers.current.get(key);
    if (timer !== undefined) {
      clearTimeout(timer);
      timers.current.delete(key);
    }
  }, []);

  /** Where the keyboard goes when what it was on has gone: the card's own "Move" button. */
  const focusControl = useCallback((key: string) => {
    // After the draw that removes the button that was pressed.
    setTimeout(() => {
      document.querySelector<HTMLElement>(`[data-move-control="${CSS.escape(key)}"]`)?.focus();
    }, 0);
  }, []);

  const isBusy = useCallback((key: string) => {
    const phase = now.current.get(key)?.phase;
    return phase === 'moving' || phase === 'done';
  }, []);

  /** What was changed in Jira, or may have been: nothing this tab holds can be trusted, and the page reads again. */
  const readAgain = useCallback(() => {
    forgetAfterWrite();
    refreshEverything();
  }, []);

  const act = useCallback(
    async (key: string, path: string, body: unknown, words: string, sending?: Sending) => {
      // One request at a time for a card, whatever asked for it: a menu, a drop or a button.
      if (isBusy(key)) return;
      set(key, { phase: 'moving', words });
      // Drawn as asked at once, so that the move does not look as if nothing happened.
      if (sending && (path.endsWith('/move') || path.endsWith('/claim')))
        setLocalMove(key, { stage: sending.toStage });
      else if (path.endsWith('/rank') && body && typeof body === 'object')
        setLocalMove(key, { rank: body as { before: string } | { after: string } });
      const answer = await send(path, body);
      if (answer.ok) {
        if (answer.beside.length > 0) {
          // Made, with something beside it that was not written: said, and never as a refusal.
          set(key, { phase: 'note', message: answer.beside.join(' ') });
        } else if (answer.readBack) {
          set(key, { phase: 'done', words });
          // A card must not say "done" for ever: if no new reading of the board follows, it says so.
          timers.current.set(
            key,
            setTimeout(() => {
              timers.current.delete(key);
              if (now.current.get(key)?.phase !== 'done') return;
              set(key, {
                phase: 'note',
                message: 'The move was made, but the board has not been read again yet: press Refresh.',
              });
            }, DONE_SHOWN_MS),
          );
        } else {
          // Made, and not read back: never a refusal. What was written is said.
          set(key, {
            phase: 'note',
            message:
              `The move was made, but Rangefinder could not read the issue back from Jira. ${answer.written} Refresh to see it.`.replace(
                /\s+/g,
                ' ',
              ),
          });
        }
        readAgain();
        return;
      }
      if (answer.code === 'choose_transition' && answer.choices.length > 0 && sending) {
        set(key, { phase: 'choose', sending, choices: answer.choices });
        return;
      }
      // A slice of several stories, some with several ways: asked about, one lot of like stories at a time.
      const asked = answer.code === 'choose_transition' && sending ? firstChoice(answer.members) : null;
      if (asked && sending) {
        set(key, { phase: 'choose', sending, choices: asked.choices, forKeys: asked.keys });
        return;
      }
      // A slice of several stories: nothing was changed, and this is what would be. A list that
      // comes without what stands for it cannot be confirmed, and is said as a refusal below.
      if (answer.code === 'confirm_group' && answer.members.length > 0 && answer.plan !== null && sending) {
        set(key, {
          phase: 'group',
          sending,
          members: answer.members,
          plan: answer.plan,
          again: sending.confirmMembers !== undefined,
          gates: answer.gates,
          ...(answer.rightSize ? { ask: answer.rightSize } : {}),
        });
        return;
      }
      if (answer.code === 'confirm_labels' && answer.labels && sending) {
        set(key, {
          phase: 'labels',
          sending,
          add: answer.labels.add,
          remove: answer.labels.remove,
          gates: answer.gates,
          ...(answer.rightSize ? { ask: answer.rightSize } : {}),
        });
        return;
      }
      // The move breaks a gate and nothing else is asked: nothing was moved. With a comment it is.
      // Or it is a slice going into In build and the one right-size question is to be answered.
      if (answer.code === 'comment_needed' && (answer.gates.length > 0 || answer.rightSize) && sending) {
        set(key, {
          phase: 'gate',
          sending,
          gates: answer.gates,
          ...(answer.rightSize ? { ask: answer.rightSize } : {}),
        });
        return;
      }
      // Every outcome reads the board again but a refusal made before anything was written.
      if (answer.changed) readAgain();
      set(key, {
        phase: 'failed',
        message: answer.message,
        url: answer.url,
        ...(answer.members.length > 0 ? { members: answer.members } : {}),
      });
      focusControl(key);
    },
    [set, focusControl, isBusy, readAgain],
  );

  const live = useMemo<Mover>(() => {
    const move = (key: string, sending: Sending) => {
      // A claim goes to its own route, with the team and what the move asks, and no stage.
      const { claimTeam, toStage: _stage, ...asked } = sending;
      void act(
        key,
        claimTeam === undefined
          ? `/api/issues/${encodeURIComponent(key)}/move`
          : `/api/slices/${encodeURIComponent(key)}/claim`,
        claimTeam === undefined ? sending : { team: claimTeam, ...asked },
        claimTeam === undefined ? `Moving to ${stageLabel(sending.toStage)}` : 'Claiming',
        sending,
      );
    };
    return {
      board,
      columnOf: (stage) => columnRef.current(stage),
      statusOf: (key) => statuses.get(key),
      busy: isBusy,
      request: (issue, toStage) => {
        if (isBusy(issue.key)) return;
        const team = claimRef.current?.(issue, toStage) ?? null;
        if (team !== null) {
          set(issue.key, {
            phase: 'confirm',
            sending: { toStage, claimTeam: team },
            advice: `This claims the slice for ${team}: it sets the owning team in Jira and names you as the slice owner, as you.`,
          });
          return;
        }
        const said = adviceRef.current?.(issue, toStage) ?? null;
        if (said !== null) set(issue.key, { phase: 'confirm', sending: { toStage }, advice: said });
        else move(issue.key, { toStage });
      },
      confirm: (issue, comment, rightSize) => {
        const status = statuses.get(issue.key);
        // The words, and exactly the gates that were named: the server looks at the gates again.
        // With the right-size question answered "no" or "not sure", the words answer the too-big
        // gate as well: that answer behaves as that gate does.
        const answered = (
          gates: readonly BrokenGate[],
          ask?: RightSizeAsk,
        ): Pick<Sending, 'comment' | 'gates' | 'rightSize'> => {
          const sized = ask ? rightSize : undefined;
          const ids = gates.map((gate) => gate.id);
          if (sized !== undefined && sized !== 'yes' && !ids.includes(TOO_BIG)) ids.push(TOO_BIG);
          return {
            ...(sized !== undefined ? { rightSize: sized } : {}),
            ...(ids.length > 0 ? { comment: comment ?? '', gates: ids } : {}),
          };
        };
        if (status?.phase === 'confirm') move(issue.key, status.sending);
        if (status?.phase === 'gate') {
          move(issue.key, { ...status.sending, ...answered(status.gates, status.ask) });
        }
        // Exactly the labels that were named: the server works them out again and writes those.
        if (status?.phase === 'labels') {
          move(issue.key, { ...status.sending, confirmLabels: true, ...answered(status.gates, status.ask) });
        }
        // Exactly the tickets that were listed, and what stood for that list. The server finds
        // the tickets again for itself: these only say which list was confirmed.
        if (status?.phase === 'group') {
          move(issue.key, {
            ...status.sending,
            confirmMembers: status.members.map((member) => member.key),
            confirmPlan: status.plan,
            ...answered(status.gates, status.ask),
          });
        }
      },
      choose: (issue, transitionId) => {
        const status = statuses.get(issue.key);
        if (status?.phase !== 'choose') return;
        if (status.forKeys === undefined) move(issue.key, { ...status.sending, transitionId });
        else {
          const transitions = { ...status.sending.transitions };
          for (const story of status.forKeys) transitions[story] = transitionId;
          move(issue.key, { ...status.sending, transitions });
        }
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
  }, [board, statuses, act, set, focusControl, isBusy]);

  // A new reading of the board has arrived: what was made is now shown by the board itself.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new reading is the reason to run
  useEffect(() => {
    const done = [...now.current].filter(([, status]) => status.phase === 'done').map(([key]) => key);
    if (done.length === 0) return;
    for (const key of done) set(key, null);
    // The card was drawn again, perhaps in another column: the keyboard follows it there if it
    // was left on nothing.
    const last = done.at(-1);
    if (last !== undefined && (document.activeElement === null || document.activeElement === document.body)) {
      focusControl(last);
    }
  }, [data]);
  // Nothing is left to fire once the board is gone.
  useEffect(
    () => () => {
      for (const timer of timers.current.values()) clearTimeout(timer);
      // What was drawn as asked goes with the board: another reading starts from what Jira says.
      for (const key of now.current.keys()) clearLocalMove(key);
    },
    [],
  );

  if (connection === null || !connection.enabled) return <>{children}</>;
  if (!connection.connected) {
    return (
      <>
        <ConnectLine connection={connection} />
        {children}
      </>
    );
  }
  return (
    <>
      {connection.lapsesSoon && connection.lapsesAt !== null && <LapseLine connection={connection} />}
      <MoverContext.Provider value={live}>{children}</MoverContext.Provider>
    </>
  );
}

/**
 * The stages a card may be moved to from the board it is on: every other column the board has
 * for a card of its kind. None for a card the server says it would not move.
 */
function targetsOf(mover: Mover, issue: MoveIssue): Stage[] {
  if (issue.movable === false) return [];
  const here = mover.columnOf(issue.stage);
  return moveTargets(mover.board, issue.stage, issue.kind).filter((stage) => mover.columnOf(stage) !== here);
}

/** The first button of what has just appeared takes the keyboard: it was on a control that is now busy or gone. */
function useFocusOnAppear(shown: boolean) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (shown) ref.current?.focus();
  }, [shown]);
  return ref;
}

interface MenuItem {
  value: string;
  text: string;
  /** For a list of which one is in force: marks it, and it is where the keyboard starts. */
  checked?: boolean;
}

/**
 * A small button that opens a list of things to choose from. Nothing is chosen but by Enter,
 * Space or a click on an item of the open list: a key pressed on the button, or a letter typed
 * anywhere, chooses nothing. The arrow keys, Home and End move within the list; Escape and Tab
 * close it, Escape giving the keyboard back to the button; so does a click anywhere else.
 */
function Menu({
  buttonLabel,
  buttonText,
  listLabel,
  controlKey,
  items,
  open,
  busy,
  onOpen,
  onClose,
  onChoose,
}: {
  /** The button's whole name, such as "Move CLAIM-2". */
  buttonLabel: string;
  /** The word on it. */
  buttonText: string;
  listLabel: string;
  /** Marks the button as the place the keyboard returns to for this card. */
  controlKey?: string;
  items: readonly MenuItem[];
  open: boolean;
  busy: boolean;
  onOpen: () => void;
  onClose: () => void;
  onChoose: (value: string) => void;
}) {
  const listId = useId();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const radio = items.some((item) => item.checked !== undefined);
  const entries = (): HTMLElement[] => [
    ...(list.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []),
  ];

  // Opened: the keyboard goes into the list, to the item in force or else the first.
  useEffect(() => {
    if (!open) return;
    const all = [...(list.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    (all.find((item) => item.getAttribute('aria-checked') === 'true') ?? all[0])?.focus();
  }, [open]);
  // A click anywhere else puts it away, choosing nothing.
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (target && !list.current?.contains(target) && !button.current?.contains(target)) onClose();
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open, onClose]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const all = entries();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const go = (index: number) => {
      event.preventDefault();
      all[(index + all.length) % all.length]?.focus();
    };
    if (event.key === 'ArrowDown') go(at + 1);
    else if (event.key === 'ArrowUp') go(at - 1);
    else if (event.key === 'Home') go(0);
    else if (event.key === 'End') go(all.length - 1);
    else if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      button.current?.focus();
    } else if (event.key === 'Tab') onClose();
    // Any other key, a letter above all, does nothing: there is no choosing by typing.
  };

  return (
    <span className="move-menu">
      <button
        type="button"
        ref={button}
        className="move-button"
        aria-label={buttonLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-busy={busy}
        data-move-control={controlKey}
        // Never disabled, so the keyboard can stay on it: while a request is on its way it opens nothing.
        onClick={() => (open ? onClose() : !busy && onOpen())}
      >
        {buttonText}
      </button>
      {open && (
        <div
          id={listId}
          ref={list}
          className="move-list"
          role="menu"
          aria-label={listLabel}
          onKeyDown={onKeyDown}
        >
          {items.map((item) => {
            const choose = () => {
              onClose();
              button.current?.focus();
              onChoose(item.value);
            };
            // A list of which one is in force marks it; a list of things to do has nothing to mark.
            return radio ? (
              <button
                key={item.value}
                type="button"
                role="menuitemradio"
                aria-checked={item.checked === true}
                tabIndex={-1}
                onClick={choose}
              >
                {item.text}
              </button>
            ) : (
              <button key={item.value} type="button" role="menuitem" tabIndex={-1} onClick={choose}>
                {item.text}
              </button>
            );
          })}
        </div>
      )}
    </span>
  );
}

/**
 * What a card needs to be moved: what to put on its list item so that it can be dragged, and the
 * "Move" button that does the same from the keyboard. Both are nothing where moves are off, the
 * person is not connected, the server would not move the card, or the board has no other column
 * for it.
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
  // A card the server would not move has nothing of a move on it: where it shares its key with
  // the slice it is a story of, what the slice's move says is said once, by the slice.
  if (!mover || issue.movable === false) return { item: {}, control: null };
  const targets = targetsOf(mover, issue);
  const busy = mover.busy(issue.key);
  return {
    item:
      targets.length === 0
        ? {}
        : {
            draggable: true,
            onDragStart: (event) => {
              // While a request for it is on its way the card is not picked up again.
              mover.dragging.current = busy ? null : issue;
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

/** "adds label X, removes label Y": exactly what the server said it would write. */
function labelChanges(add: readonly string[], remove: readonly string[]): string {
  return [...add.map((name) => `adds label ${name}`), ...remove.map((name) => `removes label ${name}`)].join(
    ', ',
  );
}

/** "QUOTE-2 (ios)": a ticket of a slice by its key, a link to it where there is one, and its platform. */
function MemberName({ member }: { member: GroupMember }) {
  return (
    <>
      <TrackerLink url={member.url} name={`Open ${member.key}`}>
        {member.key}
      </TrackerLink>
      {member.platform !== null && member.platform !== '' && ` (${member.platform})`}
    </>
  );
}

/** "Planning (Ready for Dev in Jira)": a stage as the boards name it, with the ticket's own status in Jira. */
function stood(member: GroupMember, stage: Stage | null): string {
  const name = stage === null ? 'no stage' : stageLabel(stage);
  return member.status === null || member.status === '' ? name : `${name} (${member.status} in Jira)`;
}

/**
 * What a move means for one ticket, in words: where it goes from and to, said as a move
 * backwards when it is one; or that it is left as it is, or passed over, and why.
 */
function memberChange(member: GroupMember): string {
  if (member.outcome === 'already') return `already in ${stood(member, member.to)}: left as it is`;
  if (member.outcome === 'left') return `already in ${stood(member, member.from)}: left as it is`;
  if (member.outcome === 'skipped') return `${stood(member, member.from)}: not moved from this board`;
  const back = member.from !== null && stageIndex(member.to) < stageIndex(member.from);
  const labels = member.labels ? labelChanges(member.labels.add, member.labels.remove) : '';
  return [
    back
      ? `${stood(member, member.from)} back to ${stageLabel(member.to)}: a move backwards`
      : `${stood(member, member.from)} to ${stageLabel(member.to)}`,
    ...(labels === '' ? [] : [labels]),
  ].join('; ');
}

/** One ticket of the list to confirm: which it is (key, platform, its own title) and what the move means for it. */
function MemberChange({ member }: { member: GroupMember }) {
  return (
    <li>
      <MemberName member={member} />
      {/* The ticket's own title, as Jira has it: untrusted, and only ever text. */}
      {member.title !== null && member.title !== '' && ` ${member.title}`}: {memberChange(member)}
    </li>
  );
}

/** What became of each ticket, under a few plain headings. Every ticket is in exactly one of them. */
function MemberOutcomes({ members }: { members: readonly GroupMember[] }) {
  const id = useId();
  const unchanged = (m: GroupMember): string =>
    m.outcome === 'already'
      ? `already in ${stageLabel(m.to)}`
      : m.outcome === 'left'
        ? `already in ${m.from === null ? 'no stage' : stageLabel(m.from)}: left as it is`
        : m.outcome === 'skipped'
          ? `${m.from === null ? 'no stage' : stageLabel(m.from)}: not moved from this board`
          : 'could make the move';
  const sections: Array<{
    name: string;
    of: GroupMember['outcome'][];
    say: (m: GroupMember) => string | null;
  }> = [
    { name: 'Moved', of: ['moved'], say: (m) => m.said },
    { name: 'Not moved', of: ['failed', 'partial'], say: (m) => m.said },
    // Jira did not answer the change: not "not moved", since it may have been.
    { name: 'May or may not have been moved', of: ['unknown'], say: (m) => m.said },
    { name: 'Not attempted', of: ['not_attempted'], say: () => null },
    { name: 'Cannot make the move', of: ['refused'], say: (m) => m.said },
    { name: 'Not changed', of: ['will_move', 'already', 'left', 'skipped'], say: unchanged },
  ];
  return (
    <div className="move-members">
      {sections.map((section, at) => {
        const held = members.filter((member) => section.of.includes(member.outcome));
        if (held.length === 0) return null;
        return (
          <div key={section.name}>
            <p id={`${id}-${at}`}>{section.name}</p>
            <ul aria-labelledby={`${id}-${at}`}>
              {held.map((member) => {
                const said = section.say(member);
                return (
                  <li key={member.key}>
                    <MemberName member={member} />
                    {said !== null && `: ${said}`}
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

/**
 * A button whose press is a decision that changes tickets. A key that was already down when it
 * appeared repeats, and a repeat is nobody's decision: while one is seen, a press does nothing,
 * until the key is let go.
 */
function DecisionButton({
  onDecide,
  disabled = false,
  children,
}: {
  onDecide: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  const held = useRef(false);
  return (
    <button
      type="button"
      className="button"
      disabled={disabled}
      onKeyDown={(event) => {
        if (!event.repeat) return;
        held.current = true;
        // Stops the browser making a click of the repeat.
        event.preventDefault();
      }}
      onKeyUp={() => {
        held.current = false;
      }}
      onBlur={() => {
        held.current = false;
      }}
      onClick={() => {
        if (!held.current) onDecide();
      }}
    >
      {children}
    </button>
  );
}

/** The gate "no" and "not sure" behave as: the id the words then answer. */
export const TOO_BIG = 'too-big';
const RIGHT_SIZE_ANSWERS: ReadonlyArray<[RightSizeAnswer, string]> = [
  ['yes', 'Yes'],
  ['no', 'No'],
  ['not-sure', 'Not sure'],
];

/**
 * Right-sizing at the pull: the one question, with yes, no and not sure. No number is asked for
 * and nothing is estimated. "No" or "not sure" asks for the comment, as the too-big gate does,
 * and offers to mark the card too big; it never prevents the move.
 */
export function RightSizeQuestion({
  ask,
  value,
  onChange,
}: {
  ask: RightSizeAsk;
  value: RightSizeAnswer | undefined;
  onChange: (answer: RightSizeAnswer) => void;
}) {
  const id = useId();
  return (
    <div className="move-gates">
      <div role="radiogroup" aria-labelledby={id}>
        <p id={id} className="move-gates-lede">
          {ask.question}
        </p>
        {RIGHT_SIZE_ANSWERS.map(([answer, words]) => (
          <label key={answer} className="move-right-size">
            <input
              type="radio"
              name={id}
              value={answer}
              checked={value === answer}
              onChange={() => onChange(answer)}
            />{' '}
            {words}
          </label>
        ))}
      </div>
      {value !== undefined && value !== 'yes' && <p className="muted">{ask.offer}</p>}
    </div>
  );
}

/**
 * The gates a move breaks, each with its reason, and the box for the person's words. It asks
 * for a comment and nothing else: with one, the move goes ahead.
 */
export function GateWords({
  gates,
  value,
  onChange,
  box,
}: {
  gates: readonly BrokenGate[];
  value: string;
  onChange: (words: string) => void;
  box?: Ref<HTMLTextAreaElement>;
}) {
  const id = useId();
  return (
    <div className="move-gates">
      {gates.length > 0 ? (
        <>
          <p className="move-gates-lede">
            {gates.length === 1 ? 'This move breaks a gate.' : `This move breaks ${gates.length} gates.`} Say
            why, and the move goes ahead.
          </p>
          {/* Names and reasons are the server's own words, made from what it read: shown as text. */}
          <ul className="move-gates-list">
            {gates.map((gate) => (
              <li key={gate.id}>
                <strong>{gate.name}</strong>: {gate.reason}
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="move-gates-lede">Say why, and the move goes ahead.</p>
      )}
      <label htmlFor={id} className="move-gates-label">
        Why this move is made all the same
      </label>
      <textarea
        className="move-gates-words"
        id={id}
        ref={box}
        rows={3}
        maxLength={MAX_GATE_COMMENT}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      <span className="muted">At most {MAX_GATE_COMMENT.toLocaleString('en')} characters.</span>
    </div>
  );
}

function MoveControl({ mover, issue, targets }: { mover: Mover; issue: MoveIssue; targets: Stage[] }) {
  const [open, setOpen] = useState(false);
  const status = mover.statusOf(issue.key);
  // What the person has written of why, while a gate is being asked about. Null until they
  // type: what was sent before is then shown, so that asking again loses nothing.
  const [words, setWords] = useState<string | null>(null);
  const asking3 = status?.phase === 'gate' || status?.phase === 'labels' || status?.phase === 'group';
  const gates = asking3 ? status.gates : [];
  // The right-size question, where the server asked it: answered in the same confirmation.
  const ask = asking3 ? status.ask : undefined;
  const [size, setSize] = useState<RightSizeAnswer | undefined>(undefined);
  const sized = ask ? size : undefined;
  // "No" or "not sure" asks for the comment, as the too-big gate does.
  const wordsNeeded = gates.length > 0 || (sized !== undefined && sized !== 'yes');
  const comment =
    words ?? (gates.length > 0 && status && 'sending' in status ? status.sending.comment : '') ?? '';
  // Without something written a move past a gate is not sent: the server would only ask again.
  // Nor with the question unanswered.
  const unanswered = (wordsNeeded && !commentCounts(comment)) || (ask !== undefined && size === undefined);
  const asked = gates.length > 0 || ask !== undefined;
  useEffect(() => {
    if (!asked) {
      setWords(null);
      setSize(undefined);
    }
  }, [asked]);
  const box = useRef<HTMLTextAreaElement>(null);
  const gateShown = status?.phase === 'gate';
  useEffect(() => {
    if (gateShown) box.current?.focus();
  }, [gateShown]);
  const asking = status?.phase === 'confirm' || status?.phase === 'labels';
  const confirm = useFocusOnAppear(asking);
  // For a slice of several stories the keyboard goes to Cancel, never to a button that changes tickets.
  const grouped = status?.phase === 'group' || (status?.phase === 'choose' && status.forKeys !== undefined);
  const cancel = useFocusOnAppear(grouped);
  const first = useFocusOnAppear(status?.phase === 'choose' && status.forKeys === undefined);
  const close = useCallback(() => setOpen(false), []);
  if (targets.length === 0 && status === undefined) return null;
  const busy = status?.phase === 'moving' || status?.phase === 'done';
  return (
    <div className="move">
      {targets.length > 0 && (
        <Menu
          buttonLabel={`Move ${issue.key}`}
          buttonText="Move"
          listLabel={`Move ${issue.key} to`}
          controlKey={issue.key}
          items={targets.map((stage) => ({ value: stage, text: stageLabel(stage) }))}
          open={open && !busy}
          busy={busy}
          onOpen={() => setOpen(true)}
          onClose={close}
          onChoose={(value) => {
            const to = targets.find((stage) => stage === value);
            if (to !== undefined) mover.request(issue, to);
          }}
        />
      )}
      {status?.phase === 'confirm' && (
        <div className="move-ask">
          {/* Advice, not a rule: the limit is the team's, and the person may still go ahead. */}
          <span>{status.advice}</span>{' '}
          <button type="button" className="button" ref={confirm} onClick={() => mover.confirm(issue)}>
            {status.sending.claimTeam === undefined ? 'Move anyway' : 'Claim it'}
          </button>{' '}
          <button type="button" className="button" onClick={() => mover.dismiss(issue.key)}>
            Cancel
          </button>
        </div>
      )}
      {status?.phase === 'gate' && (
        <fieldset
          className="move-ask move-gate"
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            mover.dismiss(issue.key);
          }}
        >
          <legend>
            Moving {issue.key} to {stageLabel(status.sending.toStage)}
            {status.gates.length === 0
              ? ': one question first'
              : ` breaks ${status.gates.length === 1 ? 'a gate' : `${status.gates.length} gates`}`}
          </legend>
          {/* One confirmation: the question and the gates together, never one after the other. */}
          {status.ask && <RightSizeQuestion ask={status.ask} value={size} onChange={setSize} />}
          {wordsNeeded && <GateWords gates={status.gates} value={comment} onChange={setWords} box={box} />}
          <button
            type="button"
            className="button"
            disabled={unanswered}
            onClick={() => mover.confirm(issue, comment, sized)}
          >
            {wordsNeeded ? 'Move with this comment' : 'Move'}
          </button>{' '}
          <button type="button" className="button" onClick={() => mover.dismiss(issue.key)}>
            Cancel
          </button>
        </fieldset>
      )}
      {status?.phase === 'labels' && (
        <div className="move-ask">
          {/* Label names are the config file's, or the issue's own: shown as text. */}
          <span>
            Moving {issue.key} to {stageLabel(status.sending.toStage)} changes its labels in Jira:{' '}
            {labelChanges(status.add, status.remove)}.
          </span>{' '}
          {status.ask && <RightSizeQuestion ask={status.ask} value={size} onChange={setSize} />}
          {wordsNeeded && <GateWords gates={status.gates} value={comment} onChange={setWords} />}
          <button
            type="button"
            className="button"
            ref={confirm}
            disabled={unanswered}
            onClick={() => mover.confirm(issue, comment, sized)}
          >
            Move and change the labels
          </button>{' '}
          <button type="button" className="button" onClick={() => mover.dismiss(issue.key)}>
            Cancel
          </button>
        </div>
      )}
      {status?.phase === 'group' && (
        <MoveGroup
          issueKey={issue.key}
          status={status}
          cancel={cancel}
          comment={comment}
          onComment={setWords}
          question={status.ask && <RightSizeQuestion ask={status.ask} value={size} onChange={setSize} />}
          wordsNeeded={wordsNeeded}
          unanswered={unanswered}
          onConfirm={() => mover.confirm(issue, comment, sized)}
          onCancel={() => mover.dismiss(issue.key)}
        />
      )}
      {busy && (
        <span className="move-busy" role="status">
          {status.phase === 'done' ? `${status.words}: done, reading the board again` : status.words}
        </span>
      )}
      {status?.phase === 'choose' && status.forKeys === undefined && (
        <fieldset className="move-ask">
          <legend>
            Jira offers more than one way to move {issue.key} to {stageLabel(status.sending.toStage)}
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
      {status?.phase === 'choose' && status.forKeys !== undefined && (
        // For stories of a slice: Escape puts it away, and the keyboard starts on Cancel.
        <fieldset
          className="move-ask"
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            mover.dismiss(issue.key);
          }}
        >
          <legend>
            Jira offers more than one way to move {listedKeys(status.forKeys)} to{' '}
            {stageLabel(status.sending.toStage)}
          </legend>
          {status.choices.map((choice) => (
            <DecisionButton key={choice.id} onDecide={() => mover.choose(issue, choice.id)}>
              {/* Jira's own names, shown as text. */}
              {choice.name} (to {choice.toStatus})
            </DecisionButton>
          ))}
          <button type="button" className="button" ref={cancel} onClick={() => mover.dismiss(issue.key)}>
            Cancel
          </button>
        </fieldset>
      )}
      {status?.phase === 'note' && (
        <div className="move-note">
          {/* Not a refusal, so not an alert: the move was made. */}
          <span role="status">{status.message}</span>{' '}
          <button type="button" className="button" onClick={() => mover.dismiss(issue.key)}>
            Dismiss
          </button>
        </div>
      )}
      {status?.phase === 'failed' && (
        <div className="move-failed">
          <span role="alert">{status.message}</span>{' '}
          {status.members !== undefined && <MemberOutcomes members={status.members} />}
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

/** "A", "A and B", "A, B and C". */
function listedKeys(keys: readonly string[]): string {
  if (keys.length <= 1) return keys[0] ?? '';
  return `${keys.slice(0, -1).join(', ')} and ${keys[keys.length - 1]}`;
}

/**
 * The confirm step of a slice shown from several stories: a small list of every ticket the
 * server says the move would change, and how. Nothing is changed until it is confirmed, and
 * what is then sent is exactly these keys.
 */
function MoveGroup({
  issueKey,
  status,
  cancel,
  comment,
  onComment,
  question,
  wordsNeeded,
  unanswered,
  onConfirm,
  onCancel,
}: {
  /** The right-size question, where it is asked: part of the same confirmation. */
  question?: ReactNode;
  /** Whether the person's words are asked for: a gate is broken, or the answer was not yes. */
  wordsNeeded: boolean;
  /** Whether what is asked is not yet answered: the move is then not sent. */
  unanswered: boolean;
  issueKey: string;
  status: Extract<Status, { phase: 'group' }>;
  /** Where the keyboard goes when the list appears: Cancel, never the button that moves. */
  cancel: Ref<HTMLButtonElement>;
  /** Where the move breaks a gate as well: the person's words on why, and where they go. */
  comment: string;
  onComment: (words: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const changing = status.members.filter((member) => member.outcome === 'will_move').length;
  const tickets = `${changing} ${changing === 1 ? 'ticket' : 'tickets'}`;
  const to = stageLabel(status.sending.toStage);
  return (
    <fieldset
      className="move-ask move-group"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        onCancel();
      }}
    >
      <legend>
        Moving {issueKey} to {to} changes {tickets} in Jira
      </legend>
      <p>
        {status.again && 'The tickets, or what would change, are no longer what you were shown. '}
        {issueKey} is shown from {status.members.length} tickets. This is what the move means for each:
      </p>
      {/* Keys, platforms, titles, statuses and label names are the server's findings: shown as text. */}
      <ul className="move-members">
        {status.members.map((member) => (
          <MemberChange key={member.key} member={member} />
        ))}
      </ul>
      {/* One confirmation for both: the tickets above, and the gates the move breaks. */}
      {question}
      {wordsNeeded && <GateWords gates={status.gates} value={comment} onChange={onComment} />}
      <DecisionButton onDecide={onConfirm} disabled={unanswered}>
        Move {tickets}
      </DecisionButton>{' '}
      <button type="button" className="button" ref={cancel} onClick={onCancel}>
        Cancel
      </button>
    </fieldset>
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

/**
 * A defect's priority, from the names Jira allows this person to give it: asked for only when the
 * list is opened, and set only by choosing an item of it.
 */
export function PriorityControl({ issueKey, movable = true }: { issueKey: string; movable?: boolean }) {
  const mover = useMover();
  const [state, setState] = useState<PriorityState>({ phase: 'closed' });
  const close = useCallback(() => setState({ phase: 'closed' }), []);
  if (!mover || !movable) return null;
  const busy = mover.busy(issueKey) || state.phase === 'loading';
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
  const priorities = state.phase === 'open' ? state.priorities : null;
  const none = priorities !== null && priorities.allowed.length === 0;
  return (
    <div className="move move-priority">
      <Menu
        buttonLabel={`Change the priority of ${issueKey}`}
        buttonText="Priority"
        listLabel={`Priority of ${issueKey}`}
        items={(priorities?.allowed ?? []).map((name) => ({
          value: name,
          text: name,
          checked: name === priorities?.current,
        }))}
        open={priorities !== null && !none}
        busy={busy}
        onOpen={() => void load()}
        onClose={close}
        onChoose={(value) => {
          const chosen = priorities?.allowed.find((name) => name === value);
          if (chosen !== undefined && chosen !== priorities?.current) mover.setPriority(issueKey, chosen);
        }}
      />
      {state.phase === 'failed' && (
        <span role="alert" className="move-failed">
          {state.message}
        </span>
      )}
      {none && <span className="move-failed">Jira lets you set no priority on this issue.</span>}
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
  const busy = mover.busy(issueKey);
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
  if (status.phase === 'note') {
    return (
      <span className="move-note">
        <span role="status">{status.message}</span>{' '}
        <button type="button" className="button" onClick={() => mover.dismiss(issueKey)}>
          Dismiss
        </button>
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
