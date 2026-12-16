/**
 * Atlassian's own sign-in, begun from the page or from a board: one POST, then the browser goes to
 * Atlassian. Only an address that is Atlassian's sign-in is followed.
 */
/** The one address the server's answer is followed to. */
const ATLASSIAN_SIGN_IN = 'https://auth.atlassian.com/authorize?';

export type Started = { ok: true; redirect: string } | { ok: false; message: string };

export async function startAtlassianSignIn(): Promise<Started> {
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

/** Starts the sign-in and goes to Atlassian; says why not, in words of ours, when it cannot. */
export async function beginAtlassianSignIn(): Promise<string | null> {
  const started = await startAtlassianSignIn();
  if (!started.ok) return started.message;
  window.location.assign(started.redirect);
  return null;
}
