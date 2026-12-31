import {
  type BoardColumnsResponse,
  BoardColumnsResponseSchema,
  type CapitalisationResponse,
  CapitalisationResponseSchema,
  type ChangesResponse,
  ChangesResponseSchema,
  type ChangeWindow,
  type CheckpointResponse,
  CheckpointResponseSchema,
  type FlowResponse,
  FlowResponseSchema,
  type GateCommentsResponse,
  GateCommentsResponseSchema,
  type GateLogResponse,
  GateLogResponseSchema,
  type MeResponse,
  MeResponseSchema,
  type NoteSigningResponse,
  NoteSigningResponseSchema,
  type PositionWhysResponse,
  PositionWhysResponseSchema,
  type ReleaseResponse,
  ReleaseResponseSchema,
  type Replenishment,
  ReplenishmentSchema,
  type ReportResponse,
  ReportResponseSchema,
  type RitualsResponse,
  RitualsResponseSchema,
  type RoadmapResponse,
  RoadmapResponseSchema,
  type ShapedAhead,
  ShapedAheadSchema,
  type ShapesResponse,
  ShapesResponseSchema,
  type SliceCardsResponse,
  SliceCardsResponseSchema,
  type SliceDetailResponse,
  SliceDetailResponseSchema,
  type SlicePullRequestsResponse,
  SlicePullRequestsResponseSchema,
  type SlicesResponse,
  SlicesResponseSchema,
  type SystemsResponse,
  SystemsResponseSchema,
  type UpstreamResponse,
  UpstreamResponseSchema,
} from '@rangefinder-dev/core/model';

import { remembered } from './cache';

/** A failed call to the server. Status 0 means the server could not be reached at all. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  /** True when the server signs people in itself and says that this is what is needed. */
  readonly signIn: boolean;
  /** For `not_a_member`: the address the person is signed in as. */
  readonly email: string | undefined;

  constructor(status: number, code: string, signIn = false, email?: string) {
    super(`API request failed: ${status} ${code}`);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.signIn = signIn;
    this.email = email;
  }
}

interface Parser<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

function saysSignIn(body: unknown): boolean {
  return typeof body === 'object' && body !== null && 'signIn' in body && body.signIn === true;
}

function emailOf(body: unknown): string | undefined {
  return typeof body === 'object' && body !== null && 'email' in body && typeof body.email === 'string'
    ? body.email.slice(0, 254)
    : undefined;
}

function errorCode(body: unknown): string {
  if (typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string') {
    return body.error;
  }
  return 'unknown';
}

/** A read, answered from what this tab already holds when it can be: see ./cache. */
function get<T>(path: string, schema: Parser<T>): Promise<T> {
  return remembered(path, () => read(path, schema));
}

async function read<T>(path: string, schema: Parser<T>): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { headers: { accept: 'application/json' } });
  } catch {
    throw new ApiError(0, 'network');
  }
  const body = await readJson(response);
  if (!response.ok) {
    throw new ApiError(
      response.status,
      errorCode(body),
      response.status === 401 && saysSignIn(body),
      errorCode(body) === 'not_a_member' ? emailOf(body) : undefined,
    );
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ApiError(response.status, 'bad_response');
  return parsed.data;
}

export const api = {
  // Asked once when the app opens, and again only when a person presses Try again: never from memory.
  me: (): Promise<MeResponse> => read('/api/me', MeResponseSchema),
  /** Ends the session where Rangefinder keeps one itself. */
  signOut: async (): Promise<void> => {
    await fetch('/auth/logout', { method: 'POST', headers: { accept: 'application/json' } });
  },
  /** `teamQuery` is what the team switcher says to add: empty, or `?team=...`. */
  listSlices: (teamQuery = ''): Promise<SlicesResponse> =>
    get(`/api/slices${teamQuery}`, SlicesResponseSchema),
  getSlice: (key: string): Promise<SliceDetailResponse> =>
    get(`/api/slices/${encodeURIComponent(key)}`, SliceDetailResponseSchema),
  getSlicePullRequests: (key: string): Promise<SlicePullRequestsResponse> =>
    get(`/api/slices/${encodeURIComponent(key)}/pull-requests`, SlicePullRequestsResponseSchema),
  getNoteSigning: (key: string): Promise<NoteSigningResponse> =>
    get(`/api/slices/${encodeURIComponent(key)}/note-signing`, NoteSigningResponseSchema),
  getSliceGateLog: (key: string): Promise<GateLogResponse> =>
    get(`/api/slices/${encodeURIComponent(key)}/gate-log`, GateLogResponseSchema),
  /** The board to look across, for the team board. */
  getBoardColumns: (teamQuery = ''): Promise<BoardColumnsResponse> =>
    get(`/api/board/columns${teamQuery}`, BoardColumnsResponseSchema),
  getRelease: (teamQuery = ''): Promise<ReleaseResponse> =>
    get(`/api/release${teamQuery}`, ReleaseResponseSchema),
  /** The upstream board: the slices in flight and those released lately. */
  getUpstream: (teamQuery = ''): Promise<UpstreamResponse> =>
    get(`/api/upstream${teamQuery}`, UpstreamResponseSchema),
  /** Why each of these slices is where it is in the order: read beside a board, only when asked for. */
  getPositionWhys: (keys: readonly string[]): Promise<PositionWhysResponse> =>
    get(`/api/position-whys?keys=${keys.map(encodeURIComponent).join(',')}`, PositionWhysResponseSchema),
  /** The slice cards and the position whys of these slices, from one reading of each ticket: read beside a board, only when asked for. */
  getSliceCards: (keys: readonly string[], teamQuery = ''): Promise<SliceCardsResponse> =>
    get(
      `/api/slice-cards?keys=${keys.map(encodeURIComponent).join(',')}${teamQuery.replace(/^\?/, '&')}`,
      SliceCardsResponseSchema,
    ),
  /** The designer and the technical lead of these slices: read beside the Upstream board, for slices being shaped. */
  getShapes: (keys: readonly string[]): Promise<ShapesResponse> =>
    get(`/api/shapes?keys=${keys.map(encodeURIComponent).join(',')}`, ShapesResponseSchema),
  /** Slices shaped and not started, by team: read beside the Upstream board where it takes notes. */
  getShapedAhead: (teamQuery = ''): Promise<ShapedAhead> =>
    get(`/api/shaped-ahead${teamQuery}`, ShapedAheadSchema),
  /** The roadmap: three bands, drawn from the tracker each time. */
  /** What changed recently, for a window: the Operate module's. The team's query is `?team=...` or empty. */
  getChanges: (window: ChangeWindow, teamQuery = '', fresh = false): Promise<ChangesResponse> =>
    get(
      // `fresh`: the person pressed Refresh, so the server forgets the history its tracker holds.
      `/api/changes?window=${window}${teamQuery.replace(/^\?/, '&')}${fresh ? '&fresh=1' : ''}`,
      ChangesResponseSchema,
    ),
  /** The environment map, as the config file gives it. Read-only. */
  getSystems: (): Promise<SystemsResponse> => get('/api/systems', SystemsResponseSchema),
  /** The replenishment view: Committed in rank order beside the team's free slice slots. */
  getReplenishment: (teamQuery = '', shaped = false): Promise<Replenishment> =>
    get(
      // `shaped`: the person ticked the box, so the specifications of slices before Planning are read.
      `/api/replenishment${teamQuery}${shaped ? `${teamQuery === '' ? '?' : '&'}shaped=1` : ''}`,
      ReplenishmentSchema,
    ),
  getRoadmap: (teamQuery = ''): Promise<RoadmapResponse> =>
    get(`/api/roadmap${teamQuery}`, RoadmapResponseSchema),
  /** The flow measures: the reporting module's. */
  getFlow: (teamQuery = ''): Promise<FlowResponse> =>
    get(`/api/reporting/flow${teamQuery}`, FlowResponseSchema),
  /** Where the days in progress went: the reporting module's. Advice only, never by person. */
  getCapitalisation: (teamQuery = ''): Promise<CapitalisationResponse> =>
    get(`/api/reporting/capitalisation${teamQuery}`, CapitalisationResponseSchema),
  /** The fortnight and the slices passed over: the reporting module's. Never by person. */
  getRituals: (teamQuery = ''): Promise<RitualsResponse> =>
    get(`/api/reporting/rituals${teamQuery}`, RitualsResponseSchema),
  /** The six-week checkpoint from a day: the reporting module's. Never by person. */
  getCheckpoint: (teamQuery = '', since = ''): Promise<CheckpointResponse> => {
    const query = new URLSearchParams(teamQuery.replace(/^\?/, ''));
    query.set('since', since);
    return get(`/api/reporting/checkpoint?${query.toString()}`, CheckpointResponseSchema);
  },
  /** Gate comments by week and by gate: the reporting module's. Never by person. */
  getGateComments: (teamQuery = ''): Promise<GateCommentsResponse> =>
    get(`/api/reporting/gates${teamQuery}`, GateCommentsResponseSchema),
  /** The five-part report, from `since` (a day, or empty for the last whole week) to now. */
  getReport: (teamQuery = '', since = ''): Promise<ReportResponse> => {
    const query = new URLSearchParams(teamQuery.replace(/^\?/, ''));
    if (since !== '') query.set('since', since);
    const text = query.toString();
    return get(`/api/reporting/report${text === '' ? '' : `?${text}`}`, ReportResponseSchema);
  },
};
