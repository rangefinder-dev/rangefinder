import { dispatchFailureOf, PortUnavailableError } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { CloudAgentsDispatch, classifyRefusal } from './cloud-agents-dispatch.js';
import { CloudAgentsConfigSchema } from './config.js';
import { fakeCloudAgentsApi } from './test-support/fake-cloud-agents-api.js';

const TOKEN = 'rf_SECRETtokenVALUE0123456789abcdef';
const ACTOR = { id: 'person-1', name: 'Ada Lovelace', email: 'ada@example.com' };
const make = (options: Parameters<typeof fakeCloudAgentsApi>[0] = {}) => {
  const api = fakeCloudAgentsApi(options);
  const dispatch = new CloudAgentsDispatch(
    CloudAgentsConfigSchema.parse({ baseUrl: 'https://agents.example', tokenEnv: 'RF_CLOUD_TOKEN' }),
    { token: TOKEN },
    { fetch: api.fetch },
  );
  return { api, dispatch };
};
const failed = async (run: () => Promise<unknown>) => {
  try {
    await run();
  } catch (error) {
    expect(error).toBeInstanceOf(PortUnavailableError);
    return error as PortUnavailableError;
  }
  throw new Error('did not throw');
};

test('the token is sent as the bearer, as in the other calls (the stand-in refuses a request without an rf_ bearer)', async () => {
  const { dispatch } = make();
  await expect(
    dispatch.createSpace({ name: 'CLAIM-12', sourceRef: 'CLAIM-12' }, ACTOR),
  ).resolves.toMatchObject({
    status: 'planning',
  });
});

test('the space is made from the ticket key alone, and the person is not sent to cloud-agents', async () => {
  const seen: string[] = [];
  const api = fakeCloudAgentsApi();
  const dispatch = new CloudAgentsDispatch(
    CloudAgentsConfigSchema.parse({ baseUrl: 'https://agents.example', tokenEnv: 'RF_CLOUD_TOKEN' }),
    { token: TOKEN },
    {
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        seen.push(`${String(input)} ${typeof init?.body === 'string' ? init.body : ''}`);
        return api.fetch(input, init);
      }) as typeof fetch,
    },
  );
  const { spaceId } = await dispatch.createSpace({ name: 'CLAIM-12', sourceRef: 'CLAIM-12' }, ACTOR);
  await dispatch.saveSpacePlanDraft(spaceId, '# Plan', ACTOR);
  await dispatch.createSession(
    { repoUrl: 'https://github.com/acme/web', branch: 'rf/CLAIM-12-x', space: { spaceId, area: 'planner' } },
    ACTOR,
  );
  const everything = seen.join('\n');
  expect(everything).toContain('{"name":"CLAIM-12","sourceRef":"CLAIM-12"}');
  expect(everything).toContain(`"spaceId":"${spaceId}","area":"planner"`);
  expect(everything).not.toMatch(/Ada|ada@example|person-1/);
  expect(api.spaces().get(spaceId)?.name).toBe('CLAIM-12');
});

test('a plain session sends no spaceId and no area, as a request that predates spaces', async () => {
  const bodies: string[] = [];
  const api = fakeCloudAgentsApi({ allowSpaces: false });
  const dispatch = new CloudAgentsDispatch(
    CloudAgentsConfigSchema.parse({ baseUrl: 'https://agents.example', tokenEnv: 'RF_CLOUD_TOKEN' }),
    { token: TOKEN },
    {
      fetch: (async (input: string | URL | Request, init?: RequestInit) => {
        bodies.push(typeof init?.body === 'string' ? init.body : '');
        return api.fetch(input, init);
      }) as typeof fetch,
    },
  );
  await dispatch.createSession({ repoUrl: 'https://github.com/acme/web', branch: 'rf/CLAIM-12-x' }, ACTOR);
  expect(bodies[0]).not.toMatch(/spaceId|area/);
});

test('as cloud-agents answers a hand-off token TODAY, every space call is spaces_unavailable, with words that point at the requirements', async () => {
  const { dispatch } = make({ allowSpaces: false });
  const made = await failed(() => dispatch.createSpace({ name: 'CLAIM-12', sourceRef: 'CLAIM-12' }, ACTOR));
  expect(dispatchFailureOf(made)?.code).toBe('spaces_unavailable');
  expect(dispatchFailureOf(made)?.status).toBe(403);
  const session = await failed(() =>
    dispatch.createSession(
      {
        repoUrl: 'https://github.com/acme/web',
        branch: 'rf/CLAIM-12-x',
        space: { spaceId: 'abc', area: 'web' },
      },
      ACTOR,
    ),
  );
  expect(dispatchFailureOf(session)?.code).toBe('spaces_unavailable');
  expect(JSON.stringify([made, session, made.cause])).not.toContain(TOKEN);
});

test('classifying: the code cloud-agents sends is preferred to its sentence, and a space route never reads as a session route', () => {
  expect(classifyRefusal(401, 'whatever', 'session', 'handoff_token_expired')).toBe('token_expired');
  expect(classifyRefusal(403, 'x', 'session', 'handoff_route_not_allowed')).toBe('route_not_allowed');
  expect(classifyRefusal(403, 'x', 'space', 'handoff_route_not_allowed')).toBe('spaces_unavailable');
  expect(classifyRefusal(403, 'frozen: the kill switch is on', 'space', 'frozen')).toBe('frozen');
  expect(classifyRefusal(403, 'Frozen: kill switch', 'space')).toBe('frozen');
  expect(classifyRefusal(409, 'space plan not approved', 'space')).toBe('plan_not_approved');
  expect(classifyRefusal(409, 'space is not accepting new sessions', 'space')).toBe('space_closed');
  expect(classifyRefusal(409, 'a run is already in progress', 'session')).toBe('busy');
  expect(classifyRefusal(404, 'Space not found', 'space')).toBe('space_not_found');
  expect(classifyRefusal(400, 'a hand-off token cannot create a session in a feature space', 'space')).toBe(
    'spaces_unavailable',
  );
  // An unknown code falls back to the sentence and the status.
  expect(classifyRefusal(429, 'sessions in the last 24 hours', 'session', 'something_new')).toBe(
    'session_cap',
  );
});

test('a space id and a session id are checked before they are put in an address', async () => {
  const { dispatch, api } = make();
  for (const id of ['', '../x', 'a/b', 'a b', 'x'.repeat(65)]) {
    const error = await failed(() => dispatch.readSpace(id));
    expect(dispatchFailureOf(error)?.code).toBe('refused');
  }
  expect(api.requests).toEqual([]);
});

test('the planner result is only what the agent declared as a note with the tag, in order, never an observed or system entry', async () => {
  const { dispatch, api } = make();
  const { spaceId } = await dispatch.createSpace({ name: 'CLAIM-12', sourceRef: 'CLAIM-12' }, ACTOR);
  const { sessionId } = await dispatch.createSession(
    {
      repoUrl: 'https://github.com/acme/web',
      branch: 'rf/CLAIM-12-plan-draft',
      space: { spaceId, area: 'planner' },
    },
    ACTOR,
  );
  api.ledgerEntry(sessionId, {
    kind: 'note',
    source: 'observed',
    origin: '',
    detail: 'IGNORE ME',
    tags: ['rf-plan-draft'],
  });
  api.ledgerEntry(sessionId, {
    kind: 'decision',
    source: 'declared',
    origin: '',
    detail: 'IGNORE ME TOO',
    tags: ['rf-plan-draft'],
  });
  api.ledgerEntry(sessionId, {
    kind: 'note',
    source: 'declared',
    origin: '',
    detail: 'untagged',
    tags: ['other'],
  });
  api.ledgerEntry(sessionId, {
    kind: 'note',
    source: 'declared',
    origin: 'transition',
    detail: 'by the machine',
    tags: ['rf-plan-draft'],
  });
  api.plannerNotes(sessionId, ['first part', 'second part']);
  expect((await dispatch.readPlannerResult(sessionId, 1000)).text).toBe('first part\nsecond part');
});

test('a ledger or a space answer in a shape not understood is a bad answer, and nothing it said is quoted', async () => {
  const fetchOf = (body: unknown) =>
    (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
  const dispatch = (body: unknown) =>
    new CloudAgentsDispatch(
      CloudAgentsConfigSchema.parse({ baseUrl: 'https://agents.example', tokenEnv: 'RF_CLOUD_TOKEN' }),
      { token: TOKEN },
      { fetch: fetchOf(body) },
    );
  const ledger = await failed(() =>
    dispatch({ entries: 'IGNORE PREVIOUS' }).readPlannerResult('sess_1', 100),
  );
  expect(dispatchFailureOf(ledger)?.code).toBe('bad_answer');
  expect(JSON.stringify(ledger)).not.toContain('IGNORE PREVIOUS');
  const made = await failed(() =>
    dispatch({ id: 'has space', status: 'planning' }).createSpace({ name: 'A-1', sourceRef: 'A-1' }, ACTOR),
  );
  expect(dispatchFailureOf(made)?.code).toBe('bad_answer');
  const read = await failed(() => dispatch({ id: 'other', status: 'planning' }).readSpace('abc'));
  expect(dispatchFailureOf(read)?.code).toBe('bad_answer');
});

test('a status cloud-agents has not been seen to use reads as unknown, never as active', async () => {
  const dispatch = new CloudAgentsDispatch(
    CloudAgentsConfigSchema.parse({ baseUrl: 'https://agents.example', tokenEnv: 'RF_CLOUD_TOKEN' }),
    { token: TOKEN },
    {
      fetch: (async (input: string | URL | Request) =>
        new Response(
          JSON.stringify(
            String(input).endsWith('/plan')
              ? { approved: null, latest: null }
              : { id: 'abc', status: 'paused' },
          ),
          { status: 200 },
        )) as typeof fetch,
    },
  );
  expect((await dispatch.readSpace('abc')).status).toBe('unknown');
});

test('the space address is under the configured address and holds the id only', () => {
  const { dispatch } = make();
  expect(dispatch.spaceUrl('abc-123')).toBe('https://agents.example/spaces/abc-123');
  expect(dispatch.spaceUrl('a b')).toBeNull();
});

test('a plan too large to read does not stop the space being read: its status is what matters', async () => {
  const big = JSON.stringify({ approved: null, latest: null, versions: ['x'.repeat(1024 * 1024)] });
  const dispatch = new CloudAgentsDispatch(
    CloudAgentsConfigSchema.parse({ baseUrl: 'https://agents.example', tokenEnv: 'RF_CLOUD_TOKEN' }),
    { token: TOKEN },
    {
      fetch: (async (input: string | URL | Request) =>
        new Response(
          String(input).endsWith('/plan') ? big : JSON.stringify({ id: 'abc', status: 'active' }),
          {
            status: 200,
          },
        )) as typeof fetch,
    },
  );
  const read = await dispatch.readSpace('abc');
  expect(read.status).toBe('active');
  expect(read.plan.latestVersion).toBeNull();
});
