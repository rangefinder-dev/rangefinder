/*
 * A stand-in for cloud-agents' HTTP API, for tests only. It answers as the cloud-agents SOURCE reads
 * (never as a live server was seen to): `src/handlers/spaces.l` (the `/api/spaces` routes and the
 * plan gate), `src/handlers/sessions.l` (`POST /api/sessions` with `spaceId` and `area`),
 * `src/handlers/handoff_summary.l` (`GET /api/sessions/{id}/handoff-summary`) and
 * `src/handlers/ledger.l` (`GET /api/sessions/{id}/ledger`, entries as `CloudAgents.Ledger.Model.LedgerEntry`).
 * Nothing here reaches a network.
 */

export interface FakeCloudAgentsApi {
  fetch: typeof fetch;
  /** Every request made, in order. The bearer is never kept. */
  requests: Array<{ method: string; path: string }>;
  /** The space owner in cloud-agents approves the newest draft there. The only way a space leaves `planning`. */
  approvePlan(spaceId: string): void;
  /** The space owner moves the space to done or archived. */
  closeSpace(spaceId: string, status?: 'done' | 'archived'): void;
  /** What a planner session recorded: the details of its ledger notes, in order, tagged as asked. */
  plannerNotes(sessionId: string, details: string[], tag?: string): void;
  /** Other ledger entries a session holds (what the observer made, say), for tests of what is not trusted. */
  ledgerEntry(sessionId: string, entry: Record<string, unknown>): void;
  /** Spaces made, as held. */
  spaces(): Map<
    string,
    {
      name: string;
      sourceRef: string;
      status: string;
      plans: { version: number; body: string; status: string }[];
    }
  >;
  /** The sessions made, with what they were made with. */
  sessions(): Map<string, { branch: string; spaceId: string; area: string; messages: string[] }>;
}

export interface FakeOptions {
  /**
   * False answers as cloud-agents does TODAY to a hand-off token: every `/api/spaces` route is 403
   * (`handoff_route_not_allowed`) and a session with a space is 400. True answers as the requirements
   * in docs/design/cloud-agents-requirements.md would have it.
   */
  allowSpaces?: boolean;
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function fakeCloudAgentsApi(options: FakeOptions = {}): FakeCloudAgentsApi {
  const allow = options.allowSpaces !== false;
  const spaces = new Map<
    string,
    {
      name: string;
      sourceRef: string;
      status: string;
      plans: { version: number; body: string; status: string }[];
    }
  >();
  const sessions = new Map<string, { branch: string; spaceId: string; area: string; messages: string[] }>();
  const ledgers = new Map<string, Array<Record<string, unknown>>>();
  const requests: Array<{ method: string; path: string }> = [];
  let seq = 0;
  let ledgerSeq = 0;

  const space = (id: string) => spaces.get(id);

  const api = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const path = url.pathname;
    requests.push({ method, path });
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (!/^Bearer rf_/.test(headers.authorization ?? '')) return json(401, { error: 'unauthorized' });
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};

    if (path.startsWith('/api/spaces') && !allow) {
      return json(403, {
        error: 'a hand-off token can only call the session routes',
        code: 'handoff_route_not_allowed',
      });
    }

    if (method === 'POST' && path === '/api/sessions') {
      const spaceId = typeof body.spaceId === 'string' ? body.spaceId : '';
      const area = typeof body.area === 'string' ? body.area : '';
      if (spaceId !== '' || area !== '') {
        if (!allow)
          return json(400, { error: 'a hand-off token cannot create a session in a feature space' });
        if (spaceId === '' || area.trim() === '')
          return json(400, { error: 'area is required when spaceId is set' });
        const held = space(spaceId);
        if (!held) return json(404, { error: 'Space not found' });
        if (held.status === 'planning' && area !== 'planner')
          return json(409, { error: 'space plan not approved' });
        if (held.status !== 'planning' && held.status !== 'active') {
          return json(409, { error: 'space is not accepting new sessions' });
        }
      }
      const sessionId = `sess_${++seq}`;
      sessions.set(sessionId, { branch: String(body.branch ?? ''), spaceId, area, messages: [] });
      return json(200, { sessionId });
    }
    if (method === 'POST' && path === '/api/spaces') {
      const name = typeof body.name === 'string' ? body.name.trim() : '';
      if (name === '') return json(400, { error: 'name is required' });
      const id = `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
      spaces.set(id, { name, sourceRef: String(body.sourceRef ?? ''), status: 'planning', plans: [] });
      return json(200, {
        id,
        name,
        status: 'planning',
        sourceRef: String(body.sourceRef ?? ''),
        role: 'owner',
      });
    }
    const spaceMatch = /^\/api\/spaces\/([A-Za-z0-9_-]{1,64})(\/plan)?$/.exec(path);
    if (spaceMatch) {
      const id = spaceMatch[1] ?? '';
      const held = space(id);
      if (!held) return json(404, { error: 'Space not found' });
      if (spaceMatch[2] === undefined && method === 'GET') {
        return json(200, {
          id,
          name: held.name,
          status: held.status,
          sourceRef: held.sourceRef,
          role: 'owner',
        });
      }
      if (spaceMatch[2] === '/plan' && method === 'POST') {
        const text = typeof body.body === 'string' ? body.body : '';
        if (text.trim() === '') return json(400, { error: 'body is required' });
        if (text.length > 100_000) return json(400, { error: 'body is too long (max 100000 characters)' });
        const version = (held.plans.at(-1)?.version ?? 0) + 1;
        held.plans.push({ version, body: text, status: 'draft' });
        return json(200, { spaceId: id, version: String(version), status: 'draft' });
      }
      if (spaceMatch[2] === '/plan' && method === 'GET') {
        const wire = held.plans.map((one) => ({ ...one, version: String(one.version) }));
        return json(200, {
          approved: wire.find((one) => one.status === 'approved') ?? null,
          latest: wire.at(-1) ?? null,
          versions: wire,
        });
      }
    }
    const sessionMatch =
      /^\/api\/sessions\/([A-Za-z0-9_-]{1,64})(\/messages|\/handoff-summary|\/ledger)$/.exec(path);
    if (sessionMatch) {
      const id = sessionMatch[1] ?? '';
      const held = sessions.get(id);
      if (!held) return json(404, { error: 'Session not found' });
      if (sessionMatch[2] === '/messages' && method === 'POST') {
        held.messages.push(String(body.text ?? ''));
        return new Response('data: {}\n\n', {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      if (sessionMatch[2] === '/handoff-summary' && method === 'GET') {
        return json(200, {
          sessionId: id,
          repoUrl: 'https://github.com/acme/web',
          run: { status: held.messages.length === 0 ? 'IDLE' : 'RUNNING', running: held.messages.length > 0 },
          branch: { name: held.branch, pushed: false, commitsAhead: null, sha: null },
          pullRequest: null,
          push: { recorded: false, state: held.messages.length === 0 ? 'not_recorded' : 'in_progress' },
          capture: { chain: 'none', eventsChecked: 0, truncated: false },
        });
      }
      if (sessionMatch[2] === '/ledger' && method === 'GET') {
        return json(200, { cursor: '0', entries: ledgers.get(id) ?? [], items: [], feedback: [] });
      }
    }
    return json(404, { error: 'not found' });
  }) as typeof fetch;

  const addEntry = (sessionId: string, entry: Record<string, unknown>): void => {
    ledgers.set(sessionId, [
      ...(ledgers.get(sessionId) ?? []),
      { createdSeq: String(++ledgerSeq), ...entry },
    ]);
  };

  return {
    fetch: api,
    requests,
    approvePlan(spaceId) {
      const held = space(spaceId);
      const draft = held?.plans.findLast((one) => one.status === 'draft');
      if (!held || !draft) throw new Error('no draft to approve');
      for (const one of held.plans) if (one.status === 'approved') one.status = 'superseded';
      draft.status = 'approved';
      if (held.status === 'planning') held.status = 'active';
    },
    closeSpace(spaceId, status = 'done') {
      const held = space(spaceId);
      if (held) held.status = status;
    },
    plannerNotes(sessionId, details, tag = 'rf-plan-draft') {
      for (const detail of details) {
        addEntry(sessionId, { kind: 'note', source: 'declared', origin: '', detail, tags: [tag] });
      }
    },
    ledgerEntry: addEntry,
    spaces: () => spaces,
    sessions: () => sessions,
  };
}
