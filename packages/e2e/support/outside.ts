// Everything the server would send to an outside site goes through here instead. The server makes
// its calls with the global fetch, so the fetch of this process is replaced once; each running
// stack adds the answers it knows. A call that nothing answers fails loudly: a test must never
// reach a real Jira, GitHub, Confluence, identity provider or model.
type Handler = (url: URL, init: RequestInit | undefined) => Promise<Response | null> | Response | null;

const handlers = new Set<Handler>();
let installed = false;
const realFetch = globalThis.fetch;

const isLocal = (url: URL): boolean => url.hostname === '127.0.0.1' || url.hostname === 'localhost';

export function installOutside(): void {
  if (installed) return;
  installed = true;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    // The server's own address (a test talking to it) is not an outside call.
    if (isLocal(url)) return realFetch(input, init);
    for (const handler of handlers) {
      const answer = await handler(url, init);
      if (answer) return answer;
    }
    throw new Error(`e2e: an outside call that no fake answers: ${url.origin}${url.pathname}`);
  }) as typeof fetch;
}

/** Adds answers; the returned function takes them away again. */
export function answerOutside(handler: Handler): () => void {
  installOutside();
  handlers.add(handler);
  return () => {
    handlers.delete(handler);
  };
}
