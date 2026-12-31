import { useCallback, useEffect, useState } from 'react';
import { z } from 'zod';
import { usePageTitle } from './load';
import { explainRefusal, noteRequest } from './note-api';
import { PageHeader } from './ui/PageHeader';

/**
 * Where a person sees the places they are signed in, and ends any of them. It lists what the
 * server holds: when each began, when it was last used, when it ends, and whether the provider said a
 * second factor was used. A browser's cookie is never shown, only a short reference.
 */

export const SessionViewSchema = z.object({
  id: z.string(),
  email: z.string().optional(),
  name: z.string().optional(),
  createdAt: z.string(),
  lastSeenAt: z.string(),
  expiresAt: z.string(),
  authTime: z.string().nullable(),
  mfa: z.boolean().nullable(),
  agent: z.string().nullable(),
  current: z.boolean(),
});
export type SessionView = z.infer<typeof SessionViewSchema>;
export const SessionsResponseSchema = z.object({ kept: z.boolean(), sessions: z.array(SessionViewSchema) });

const SAID: Record<string, string> = {
  session_not_found: 'That session has ended already.',
  cross_site: 'That request came from another site, so it was refused.',
  not_admin: 'Only an admin can do that.',
  read_only: 'Your role is viewer, which cannot do that.',
};

export const when = (at: string): string => `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;

export const mfaWords = (mfa: boolean | null): string =>
  mfa === true
    ? 'The provider said a second factor was used'
    : mfa === false
      ? 'The provider did not say a second factor was used'
      : 'The provider said nothing about a second factor';

export function SessionsPage() {
  usePageTitle('My sessions');
  const [state, setState] = useState<z.infer<typeof SessionsResponseSchema> | null>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setState(await noteRequest('/api/me/sessions', SessionsResponseSchema));
      setProblem('');
    } catch (error) {
      setProblem(explainRefusal(error, SAID));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const end = async (session: SessionView) => {
    setBusy(true);
    try {
      await noteRequest('/api/me/sessions/end', z.object({ ended: z.boolean() }), { id: session.id });
      // Ending the one in use signs this browser out: the next read says so, and the page goes to sign in.
      if (session.current) window.location.assign('/');
      else await load();
    } catch (error) {
      setProblem(explainRefusal(error, SAID));
    } finally {
      setBusy(false);
    }
  };

  const endAll = async () => {
    setBusy(true);
    try {
      await noteRequest('/api/me/sessions/end-all', z.object({ ended: z.number() }), {});
      window.location.assign('/');
    } catch (error) {
      setProblem(explainRefusal(error, SAID));
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="My sessions" />
      <p className="muted">
        The places you are signed in to this Rangefinder. Ending one signs that browser out the next time it
        asks. This does not sign you out at your identity provider.
      </p>
      {problem && (
        <p role="alert" className="field-error">
          {problem}
        </p>
      )}
      {state && !state.kept && (
        <p className="muted">
          Here, a proxy or load balancer in front of Rangefinder signs you in, and keeps the session itself.
          Rangefinder has no list of sessions to show. End it where that sign-in is managed.
        </p>
      )}
      {state?.kept && state.sessions.length === 0 && <p>No sessions are open.</p>}
      {state?.kept && state.sessions.length > 0 && (
        <>
          <table className="table">
            <caption className="visually-hidden">Your open sessions</caption>
            <thead>
              <tr>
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
            <tbody>
              {state.sessions.map((session) => (
                <tr key={session.id}>
                  <td>
                    {session.agent ?? 'Not recorded'}
                    {session.current && <strong> (this one)</strong>}
                  </td>
                  <td>{when(session.createdAt)}</td>
                  <td>{when(session.lastSeenAt)}</td>
                  <td>{when(session.expiresAt)}</td>
                  <td>{mfaWords(session.mfa)}</td>
                  <td>
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() => void end(session)}
                    >
                      {session.current ? 'Sign out here' : 'End this session'}
                      <span className="visually-hidden">
                        {' '}
                        {session.agent ?? ''} started {when(session.createdAt)}
                      </span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p>
            <button type="button" className="button" disabled={busy} onClick={() => void endAll()}>
              Sign out everywhere
            </button>
          </p>
        </>
      )}
    </>
  );
}
