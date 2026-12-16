import {
  CONNECTION_REFUSALS,
  type ConnectionResponse,
  ConnectionResponseSchema,
} from '@rangefinder-dev/core/model';
import { type FormEvent, useContext, useEffect, useId, useRef, useState } from 'react';
import { forgetAfterWrite } from './cache';
import { MovesEnabledContext } from './moves';

/**
 * A person's own connection to Jira: the token they paste so that work they move from a board is
 * moved as them. For everyone who is signed in, and only ever about the person looking: there is
 * no way here to see, test or remove anybody else's.
 *
 * The token is typed into a field that is never filled in again. Once saved it is nowhere on the page.
 */

type Asked = { ok: true; connection: ConnectionResponse } | { ok: false; message: string };

async function ask(method: 'GET' | 'PUT' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<Asked> {
  const writing = method !== 'GET';
  let response: Response;
  try {
    response = await fetch(path, {
      ...(writing ? { method } : {}),
      headers: {
        accept: 'application/json',
        // Every change says it is JSON, a DELETE included: that is what the server asks of a write.
        ...(writing ? { 'content-type': 'application/json' } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    return { ok: false, message: 'Rangefinder could not be reached.' };
  }
  const answer: unknown = await response.json().catch(() => undefined);
  // Whether the person can move work may have changed: the boards ask again.
  if (writing) forgetAfterWrite();
  if (!response.ok) {
    // The server's own fixed words. Nothing that was sent is ever in them.
    const said = (answer as { message?: unknown } | undefined)?.message;
    return {
      ok: false,
      message:
        typeof said === 'string' && said.length <= 400 ? said : 'That did not work: nothing was changed.',
    };
  }
  const parsed = ConnectionResponseSchema.safeParse(answer);
  return parsed.success
    ? { ok: true, connection: parsed.data }
    : { ok: false, message: 'The server answered in a way this page does not understand: reload.' };
}

/** Atlassian's own sign-in begins at one address: the server's answer is followed only if it is that. */
const ATLASSIAN_SIGN_IN = 'https://auth.atlassian.com/authorize?';

/** Back from Atlassian's sign-in with a word of our own: the fixed phrase for it, and nothing else. */
function oauthErrorFromAddress(): string | null {
  const word = new URLSearchParams(window.location.search).get('oauth_error');
  if (word === null || !Object.hasOwn(CONNECTION_REFUSALS, word)) return null;
  return CONNECTION_REFUSALS[word as keyof typeof CONNECTION_REFUSALS];
}

type Started = { ok: true; redirect: string } | { ok: false; message: string };

async function start(): Promise<Started> {
  let response: Response;
  try {
    response = await fetch('/api/connection/oauth/start', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: '{}',
    });
  } catch {
    return { ok: false, message: 'Rangefinder could not be reached.' };
  }
  const answer = (await response.json().catch(() => undefined)) as
    | { redirect?: unknown; message?: unknown }
    | undefined;
  if (response.ok && typeof answer?.redirect === 'string' && answer.redirect.startsWith(ATLASSIAN_SIGN_IN)) {
    return { ok: true, redirect: answer.redirect };
  }
  return {
    ok: false,
    message:
      typeof answer?.message === 'string' && answer.message.length <= 400
        ? answer.message
        : 'That did not work: nothing was changed.',
  };
}

export function ConnectionSection() {
  const enabled = useContext(MovesEnabledContext);
  // The one line there is where moves are off. Nothing is asked of the server, and nothing is offered.
  if (!enabled) {
    return (
      <p className="muted">
        Moving work from the boards is not switched on here. It is switched on only in the config file
        (tracker.moves).
      </p>
    );
  }
  return <Connection />;
}

function Connection() {
  const headingId = useId();
  const tokenId = useId();
  const emailId = useId();
  const errorId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const disconnect = useRef<HTMLButtonElement>(null);
  const yes = useRef<HTMLButtonElement>(null);
  const [connection, setConnection] = useState<ConnectionResponse | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [token, setToken] = useState('');
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tested, setTested] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [signInError] = useState(oauthErrorFromAddress);

  useEffect(() => {
    void attempt;
    let current = true;
    setFailed(null);
    ask('GET', '/api/connection').then((read) => {
      if (!current) return;
      if (read.ok) setConnection(read.connection);
      else setFailed('Your connection could not be read.');
    });
    return () => {
      current = false;
    };
  }, [attempt]);

  // Arrived by the link on a board: the section is what was asked for.
  useEffect(() => {
    if (window.location.hash === '#connection') {
      heading.current?.scrollIntoView?.();
      heading.current?.focus();
    }
  }, []);
  useEffect(() => {
    if (confirming) yes.current?.focus();
  }, [confirming]);

  const act = async (work: Promise<Asked>, then?: (now: ConnectionResponse) => void) => {
    setBusy(true);
    setError(null);
    setTested(null);
    const done = await work;
    setBusy(false);
    if (!done.ok) {
      setError(done.message);
      return;
    }
    setConnection(done.connection);
    then?.(done.connection);
  };

  const signIn = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const started = await start();
    if (started.ok) {
      window.location.assign(started.redirect);
      return;
    }
    setBusy(false);
    setError(started.message);
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (token === '') {
      setError('Paste your API token first.');
      return;
    }
    void act(
      ask('PUT', '/api/connection', { token, ...(email.trim() === '' ? {} : { email: email.trim() }) }),
      () => {
        // Gone from the page the moment it is saved.
        setToken('');
        setEmail('');
        // The form that was used is no longer there: the keyboard goes to the section's heading.
        heading.current?.focus();
      },
    );
  };

  const viaToken = connection?.via === 'token' || connection?.via === 'oauth';
  const viaOauth = connection?.via === 'oauth';
  const canPaste =
    connection !== null &&
    connection.unavailable === null &&
    (connection.via === null || connection.needsReconnect);
  return (
    <section className="panel setting" aria-labelledby={headingId} id="connection">
      <h2 id={headingId} className="setting-heading" tabIndex={-1} ref={heading}>
        Your Jira connection
      </h2>
      <p className="muted">
        Work you move from a board is moved in Jira as you, with your own Jira account, and only when you move
        it: Rangefinder moves nothing by itself. What you may move is whatever Jira lets your account move.
      </p>
      {failed !== null && (
        <div className="notice notice-error" role="alert">
          <p>{failed}</p>
          <button
            type="button"
            className="button"
            onClick={() => {
              setAttempt((n) => n + 1);
              heading.current?.focus();
            }}
          >
            Retry
          </button>
        </div>
      )}
      {connection === null && failed === null && (
        <p className="muted" role="status">
          Reading your connection
        </p>
      )}
      {connection?.unavailable && <p className="notice">{connection.unavailable}</p>}
      {connection?.via === 'configured-account' && (
        <p>
          Moves you make here are made with the Jira account the config file names (tracker.auth): this is
          your own machine, and there is nothing to connect.
        </p>
      )}
      {connection?.via === 'sample-data' && (
        <p>This is sample data: a move changes the sample data in memory, and nothing leaves this machine.</p>
      )}
      {viaToken && connection.connected && (
        <p>Connected as {connection.displayName ?? 'your Jira account'}.</p>
      )}
      {viaToken && connection.needsReconnect && (
        <p className="notice notice-warning">
          Jira no longer accepts the connection as {connection.displayName ?? 'your Jira account'}:{' '}
          {viaOauth
            ? 'the sign-in was withdrawn or has not been used for too long. Connect with Atlassian again.'
            : 'the token was revoked or has run out. Paste a new one to connect again.'}
        </p>
      )}
      {connection !== null && !viaToken && connection.needsReconnect && (
        <p className="notice notice-warning">
          What was kept of your connection can no longer be read. Paste your token to connect again.
        </p>
      )}
      {signInError !== null && (
        <p className="notice notice-warning" role="alert">
          {signInError}
        </p>
      )}
      {tested !== null && <p role="status">{tested}</p>}
      {viaToken && (
        <p>
          {connection.connected && (
            <button
              type="button"
              className="button"
              aria-disabled={busy}
              onClick={() =>
                !busy &&
                void act(ask('POST', '/api/connection/test', {}), (now) => {
                  if (now.connected) setTested('Jira accepts it.');
                })
              }
            >
              Test the connection
            </button>
          )}{' '}
          {confirming ? (
            <>
              <span>
                Disconnect? Rangefinder forgets {viaOauth ? 'the sign-in' : 'the token'}, and you can no
                longer move work here.
                {viaOauth &&
                  ' To withdraw it at Atlassian too, remove the app in your Atlassian account.'}{' '}
              </span>
              <button
                type="button"
                className="button"
                ref={yes}
                onClick={() => {
                  setConfirming(false);
                  void act(ask('DELETE', '/api/connection'), () => heading.current?.focus());
                }}
              >
                Yes, disconnect
              </button>{' '}
              <button
                type="button"
                className="button"
                onClick={() => {
                  setConfirming(false);
                  // After the draw that brings the button back.
                  setTimeout(() => disconnect.current?.focus(), 0);
                }}
              >
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className="button" ref={disconnect} onClick={() => setConfirming(true)}>
              Disconnect
            </button>
          )}
        </p>
      )}
      {canPaste && connection.oauthAvailable && (
        <p>
          <button type="button" className="button" aria-disabled={busy} onClick={() => void signIn()}>
            Connect with Atlassian
          </button>{' '}
          <span className="muted">
            You sign in at Atlassian and allow Rangefinder to act as you in Jira. You can withdraw it in your
            Atlassian account.
          </span>
        </p>
      )}
      {canPaste && (
        <form className="setting-form" onSubmit={save} noValidate>
          <p>
            <label htmlFor={tokenId}>Your Atlassian API token</label>{' '}
            <input
              id={tokenId}
              type="password"
              autoComplete="off"
              spellCheck={false}
              maxLength={2000}
              value={token}
              aria-invalid={error !== null}
              aria-describedby={error !== null ? errorId : undefined}
              onChange={(event) => setToken(event.target.value)}
            />
          </p>
          {connection.otherEmailAllowed ? (
            <p>
              <label htmlFor={emailId}>
                Email address of the Atlassian account, if it is not the one you signed in with
              </label>{' '}
              <input
                id={emailId}
                type="email"
                autoComplete="off"
                maxLength={254}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            </p>
          ) : (
            <p className="muted">
              The token must be of the Jira account that has the email address you signed in with.
            </p>
          )}
          <p className="muted">
            Make a token in your Atlassian account, under Security, API tokens. It is checked with Jira before
            it is kept. It is kept sealed, is used only for moves you make yourself, and can never be shown
            again. An admin cannot read it or use it.
          </p>
          <button type="submit" className="button" aria-disabled={busy}>
            Connect
          </button>
        </form>
      )}
      {error !== null && (
        <p role="alert" className="field-error" id={errorId}>
          {error}
        </p>
      )}
      {connection !== null && connection.connectedPeople !== null && (
        <p className="muted">
          {connection.connectedPeople === 1
            ? '1 person has connected an account of their own.'
            : `${connection.connectedPeople} people have connected an account of their own.`}
        </p>
      )}
    </section>
  );
}
