import { useCallback, useEffect, useState } from 'react';
import { z } from 'zod';
import { usePageTitle } from './load';
import { explainRefusal, noteRequest } from './note-api';
import { mfaWords, SessionsResponseSchema, type SessionView, when } from './SessionsPage';
import { PageHeader } from './ui/PageHeader';

/**
 * For an admin: every open session of this organisation, with who it is for. End one, end one
 * person's, or end them all. And who has been deactivated: refused from the moment an admin says so,
 * with their sessions ended in the same step, until an admin lets them back.
 */

const DeactivatedSchema = z.object({
  people: z.array(
    z.object({ email: z.string(), at: z.string(), by: z.object({ name: z.string(), email: z.string() }) }),
  ),
});
const Done = z.object({}).passthrough();

const SAID: Record<string, string> = {
  session_not_found: 'That session has ended already.',
  not_yourself:
    'You cannot deactivate yourself here. Ask the config file’s owner to take your admin right away.',
  not_deactivated: 'That person is not deactivated.',
  no_store: 'This deployment has no store, so nothing can be kept about who is deactivated.',
  sessions_not_kept: 'Sessions are not kept on the server here.',
  not_admin: 'Only an admin can do that.',
  cross_site: 'That request came from another site, so it was refused.',
};

export function AdminSessionsPage() {
  usePageTitle('Sessions and access');
  const [state, setState] = useState<z.infer<typeof SessionsResponseSchema> | null>(null);
  const [deactivated, setDeactivated] = useState<z.infer<typeof DeactivatedSchema> | null>(null);
  const [problem, setProblem] = useState('');
  const [say, setSay] = useState('');
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState('');
  const [email, setEmail] = useState('');

  const load = useCallback(async () => {
    try {
      const [sessions, people] = await Promise.all([
        noteRequest('/api/sessions', SessionsResponseSchema),
        noteRequest('/api/people/deactivated', DeactivatedSchema),
      ]);
      setState(sessions);
      setDeactivated(people);
      setProblem('');
    } catch (error) {
      setProblem(explainRefusal(error, SAID));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (path: string, body: unknown, done: (answer: Record<string, unknown>) => string) => {
    setBusy(true);
    setSay('');
    try {
      const answer = await noteRequest(path, Done, body);
      setSay(done(answer));
      setProblem('');
      await load();
    } catch (error) {
      setProblem(explainRefusal(error, SAID));
    } finally {
      setBusy(false);
    }
  };

  const shown = (state?.sessions ?? []).filter(
    (one) => filter.trim() === '' || (one.email ?? '').toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const count = (answer: Record<string, unknown>, key: string): number =>
    typeof answer[key] === 'number' ? answer[key] : 0;
  const plural = (n: number) => (n === 1 ? '1 session' : `${n} sessions`);

  const row = (session: SessionView) => (
    <tr key={session.id}>
      <td>
        {session.name ?? ''} <span className="muted">{session.email}</span>
        {session.current && <strong> (you, here)</strong>}
      </td>
      <td>{session.agent ?? 'Not recorded'}</td>
      <td>{when(session.createdAt)}</td>
      <td>{when(session.lastSeenAt)}</td>
      <td>{when(session.expiresAt)}</td>
      <td>{mfaWords(session.mfa)}</td>
      <td>
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() =>
            void act(
              '/api/sessions/revoke',
              { id: session.id },
              () => `Ended the session of ${session.email ?? 'a person'}.`,
            )
          }
        >
          End this session
          <span className="visually-hidden">
            {' '}
            of {session.email ?? 'a person'} started {when(session.createdAt)}
          </span>
        </button>
      </td>
    </tr>
  );

  return (
    <>
      <PageHeader title="Sessions and access" />
      <p className="muted">
        Every open sign-in of this organisation, and who has been deactivated. Ending a session signs that
        browser out at its next request. Deactivating a person also stops them signing in again, until you let
        them back; it does not remove them from your identity provider, which is where a leaver should also be
        removed.
      </p>
      {problem && (
        <p role="alert" className="field-error">
          {problem}
        </p>
      )}
      <p role="status" className="muted">
        {say}
      </p>

      <h2>Open sessions</h2>
      {state && !state.kept && (
        <p className="muted">
          Sessions are not kept by Rangefinder here (a proxy or load balancer signs people in, or there is no
          store). Deactivating a person still refuses them.
        </p>
      )}
      {state?.kept && (
        <>
          <p>
            <label>
              Show only addresses containing{' '}
              <input value={filter} onChange={(event) => setFilter(event.target.value)} />
            </label>
          </p>
          {shown.length === 0 ? (
            <p>No sessions are open.</p>
          ) : (
            <table className="table">
              <caption className="visually-hidden">Open sessions</caption>
              <thead>
                <tr>
                  <th scope="col">Person</th>
                  <th scope="col">Browser</th>
                  <th scope="col">Signed in</th>
                  <th scope="col">Last used</th>
                  <th scope="col">Ends</th>
                  <th scope="col">Second factor</th>
                  <th scope="col">
                    <span className="visually-hidden">Action</span>
                  </th>
                </tr>
              </thead>
              <tbody>{shown.map(row)}</tbody>
            </table>
          )}
          <p>
            <button
              type="button"
              className="button"
              disabled={busy || state.sessions.length === 0}
              onClick={() => {
                if (
                  window.confirm('End every session except yours? Everyone else will have to sign in again.')
                ) {
                  void act('/api/sessions/revoke-all', {}, (a) => `Ended ${plural(count(a, 'ended'))}.`);
                }
              }}
            >
              End every other session
            </button>
          </p>
        </>
      )}

      <h2>Deactivate or reactivate a person</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
        }}
      >
        <p>
          <label>
            Email address{' '}
            <input type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
          </label>
        </p>
        <p className="setting-actions">
          <button
            type="button"
            className="button"
            disabled={busy || email.trim() === ''}
            onClick={() =>
              void act(
                '/api/people/deactivate',
                { email: email.trim() },
                (a) => `Deactivated ${email.trim()}. ${plural(count(a, 'sessionsEnded'))} ended.`,
              )
            }
          >
            Deactivate
          </button>{' '}
          <button
            type="button"
            className="button"
            disabled={busy || email.trim() === ''}
            onClick={() =>
              void act(
                '/api/people/reactivate',
                { email: email.trim() },
                () => `Reactivated ${email.trim()}.`,
              )
            }
          >
            Reactivate
          </button>
        </p>
      </form>
      {deactivated && deactivated.people.length === 0 && <p>Nobody is deactivated.</p>}
      {deactivated && deactivated.people.length > 0 && (
        <table className="table">
          <caption className="visually-hidden">People who are deactivated</caption>
          <thead>
            <tr>
              <th scope="col">Person</th>
              <th scope="col">Since</th>
              <th scope="col">By</th>
            </tr>
          </thead>
          <tbody>
            {deactivated.people.map((one) => (
              <tr key={one.email}>
                <td>{one.email}</td>
                <td>{when(one.at)}</td>
                <td>{one.by.name}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
