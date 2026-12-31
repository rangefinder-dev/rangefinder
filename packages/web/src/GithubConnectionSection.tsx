import {
  GITHUB_REFUSALS,
  type GithubConnectionResponse,
  GithubConnectionResponseSchema,
} from '@rangefinder-dev/core/model';
import { useContext, useEffect, useId, useRef, useState } from 'react';
import { forgetAfterWrite } from './cache';
import { GithubSignInContext } from './moves';

/**
 * A person's own connection to GitHub: sign in with GitHub, so that what Rangefinder writes on a
 * pull request can be written as them. Only ever about the person looking. No token is on the page.
 */

type Asked = { ok: true; connection: GithubConnectionResponse } | { ok: false; message: string };

const SIGN_IN = 'https://github.com/login/oauth/authorize?';

async function ask(method: 'GET' | 'POST' | 'DELETE', path: string): Promise<Asked> {
  const writing = method !== 'GET';
  let response: Response;
  try {
    response = await fetch(path, {
      ...(writing ? { method } : {}),
      headers: {
        accept: 'application/json',
        ...(writing ? { 'content-type': 'application/json' } : {}),
      },
      ...(writing && method === 'POST' ? { body: '{}' } : {}),
    });
  } catch {
    return { ok: false, message: 'Rangefinder could not be reached.' };
  }
  const answer: unknown = await response.json().catch(() => undefined);
  if (writing) forgetAfterWrite();
  if (!response.ok) return { ok: false, message: wordsOf(answer) };
  const parsed = GithubConnectionResponseSchema.safeParse(answer);
  return parsed.success
    ? { ok: true, connection: parsed.data }
    : { ok: false, message: 'The server answered in a way this page does not understand: reload.' };
}

/** The server's own fixed words. Nothing that was sent is ever in them. */
function wordsOf(answer: unknown): string {
  const said = (answer as { message?: unknown } | undefined)?.message;
  return typeof said === 'string' && said.length <= 400 ? said : 'That did not work: nothing was changed.';
}

/** Begins the sign-in and goes to GitHub, but only to GitHub's own sign-in address. */
async function beginSignIn(): Promise<string | null> {
  let response: Response;
  try {
    response = await fetch('/api/connection/github/start', {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: '{}',
    });
  } catch {
    return 'Rangefinder could not be reached.';
  }
  const answer = (await response.json().catch(() => undefined)) as { redirect?: unknown } | undefined;
  if (response.ok && typeof answer?.redirect === 'string' && answer.redirect.startsWith(SIGN_IN)) {
    window.location.assign(answer.redirect);
    return null;
  }
  return wordsOf(answer);
}

/** Back from GitHub with a word of our own: the fixed phrase for it, and nothing else. */
function errorFromAddress(): string | null {
  const word = new URLSearchParams(window.location.search).get('github_error');
  if (word === null || !Object.hasOwn(GITHUB_REFUSALS, word)) return null;
  return GITHUB_REFUSALS[word as keyof typeof GITHUB_REFUSALS];
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
}

/** Nothing at all unless the config file has a GitHub App for signing people in. */
export function GithubConnectionSection() {
  const available = useContext(GithubSignInContext);
  return available ? <GithubConnection /> : null;
}

function GithubConnection() {
  const headingId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const disconnect = useRef<HTMLButtonElement>(null);
  const yes = useRef<HTMLButtonElement>(null);
  const [connection, setConnection] = useState<GithubConnectionResponse | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tested, setTested] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [signInError] = useState(errorFromAddress);

  useEffect(() => {
    void attempt;
    let current = true;
    setFailed(null);
    ask('GET', '/api/connection/github').then((read) => {
      if (!current) return;
      if (read.ok) setConnection(read.connection);
      else setFailed('Your GitHub connection could not be read.');
    });
    return () => {
      current = false;
    };
  }, [attempt]);

  useEffect(() => {
    if (window.location.hash === '#github') {
      heading.current?.scrollIntoView?.();
      heading.current?.focus();
    }
  }, []);
  useEffect(() => {
    if (confirming) yes.current?.focus();
  }, [confirming]);

  const act = async (work: Promise<Asked>, then?: (now: GithubConnectionResponse) => void) => {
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
    const message = await beginSignIn();
    if (message === null) return;
    setBusy(false);
    setError(message);
  };

  const connected = connection?.login != null;
  return (
    <section className="panel setting" aria-labelledby={headingId} id="github">
      <h2 id={headingId} className="setting-heading" tabIndex={-1} ref={heading}>
        Your GitHub connection
      </h2>
      <p className="muted">
        Where Rangefinder leaves a comment on a pull request for you, it is left as your own GitHub account,
        and only when you ask. It never approves, requests changes or pushes. Where an admin has turned
        merging on, you can also merge a pull request from its review page, with this same account, when you
        ask: it never merges anything by itself.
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
          Reading your GitHub connection
        </p>
      )}
      {connection?.unavailable && <p className="notice">{connection.unavailable}</p>}
      {connection?.connected && <p>Connected as {connection.login}.</p>}
      {connection?.lapsesSoon && connection.lapsesAt !== null && (
        <p className="notice notice-warning">
          This sign-in ends on {formatDate(connection.lapsesAt)} unless it is renewed: using it renews it, or
          connect with GitHub again now.
        </p>
      )}
      {connection?.needsReconnect && (
        <p className="notice notice-warning">
          {connected
            ? `GitHub no longer accepts the connection as ${connection.login}: the sign-in was withdrawn or has run out. Connect with GitHub again.`
            : 'What was kept of your GitHub connection can no longer be read. Connect with GitHub again.'}
        </p>
      )}
      {signInError !== null && (
        <p className="notice notice-warning" role="alert">
          {signInError}
        </p>
      )}
      {error !== null && (
        <p className="notice notice-error" role="alert">
          {error}
        </p>
      )}
      {tested !== null && <p role="status">{tested}</p>}
      {connected && (
        <p>
          {connection.connected && (
            <button
              type="button"
              className="button"
              aria-disabled={busy}
              onClick={() =>
                !busy &&
                void act(ask('POST', '/api/connection/github/test'), (now) => {
                  if (now.connected) setTested('GitHub accepts it.');
                })
              }
            >
              Test the connection
            </button>
          )}{' '}
          {confirming ? (
            <>
              <span>
                Disconnect? Rangefinder forgets the sign-in. To withdraw it at GitHub too, remove the app in
                your GitHub settings.{' '}
              </span>
              <button
                type="button"
                className="button"
                ref={yes}
                onClick={() => {
                  setConfirming(false);
                  void act(ask('DELETE', '/api/connection/github'), () => heading.current?.focus());
                }}
              >
                Yes, disconnect
              </button>{' '}
              <button
                type="button"
                className="button"
                onClick={() => {
                  setConfirming(false);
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
      {connection !== null && connection.unavailable === null && (
        <p>
          <button type="button" className="button" aria-disabled={busy} onClick={() => void signIn()}>
            {connected || connection.needsReconnect ? 'Connect with GitHub again' : 'Connect with GitHub'}
          </button>{' '}
          <span className="muted">
            You sign in at GitHub and allow Rangefinder to act as you. You can withdraw it in your GitHub
            settings.
          </span>
        </p>
      )}
    </section>
  );
}
