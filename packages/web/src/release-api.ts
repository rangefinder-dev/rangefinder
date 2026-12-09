import {
  BrokenGateSchema,
  type DeploymentBoardResponse,
  DeploymentBoardResponseSchema,
  ReleaseBoardRowSchema,
  type ReleaseDecisionPage,
  ReleaseDecisionPageSchema,
  type ReleaseFlagResponse,
  ReleaseFlagResponseSchema,
  type ReleasePackResponse,
  ReleasePackResponseSchema,
  type ReleaseRecordsResponse,
  ReleaseRecordsResponseSchema,
  type ReleaseVersionsResponse,
  ReleaseVersionsResponseSchema,
  type SliceProofResponse,
  SliceProofResponseSchema,
} from '@rangefinder-dev/core/model';
import { z } from 'zod';
import { ApiError } from './api';
import { forgetAfterWrite, remembered } from './cache';
import { heedNotice, shownHeaders } from './slice-shown';

/** A refusal that explains itself: its reason, and for a step of the flag what was pointed out. */
export class ReleaseApiError extends ApiError {
  constructor(
    status: number,
    code: string,
    readonly reason: string | null,
    readonly advice: string[],
    /** The gates a held step is to answer with a comment. */
    readonly gates: Array<{ id: string; name: string; reason: string }> = [],
  ) {
    super(status, code);
  }
}

interface Parser<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

async function request<T>(path: string, schema: Parser<T>, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      headers: {
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json', ...shownHeaders(path) }),
      },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, 'network');
  }
  heedNotice(response);
  const answer: unknown = await response.json().catch(() => undefined);
  // Something may have been written: what other pages hold about this slice may now be wrong.
  if (body !== undefined) forgetAfterWrite();
  if (!response.ok) {
    const { error, reason, advice, gates } = (answer ?? {}) as {
      error?: unknown;
      reason?: unknown;
      advice?: unknown;
      gates?: unknown;
    };
    const asked = z.array(BrokenGateSchema).max(10).safeParse(gates);
    throw new ReleaseApiError(
      response.status,
      typeof error === 'string' ? error : 'unknown',
      typeof reason === 'string' ? reason.slice(0, 1200) : null,
      Array.isArray(advice)
        ? advice
            .filter((line): line is string => typeof line === 'string')
            .slice(0, 5)
            .map((line) => line.slice(0, 600))
        : [],
      asked.success ? asked.data : [],
    );
  }
  const parsed = schema.safeParse(answer);
  if (!parsed.success) throw new ApiError(response.status, 'bad_response');
  return parsed.data;
}

const slicePath = (key: string): string => `/api/slices/${encodeURIComponent(key)}/proof`;
const releasePath = (id: string): string => `/api/releases/${encodeURIComponent(id)}`;
const releaseRecordPath = (key: string): string => `/api/release-records/${encodeURIComponent(key)}`;

/** What the Release board adds to its cards when the release module is on. */
export const ReleaseMarksSchema = z.object({
  dark: z.array(z.string()).max(5000),
  mismatches: z.array(z.object({ key: z.string(), message: z.string().max(300) })).max(100),
  notes: z.array(z.string().max(600)).max(20),
  /** The board's four rows. Left out by a server from before them. */
  rows: z.array(ReleaseBoardRowSchema).max(4).optional(),
  releasedInNeither: z.number().int().min(0).optional(),
});
export type ReleaseMarks = z.infer<typeof ReleaseMarksSchema>;

export interface PersonProof {
  exampleId: string;
  environment: string;
  result: 'passed' | 'failed';
  flag: 'on' | 'off';
  note: string;
  /** True to prove it by hand although the run is failing. The note is then the reason. */
  override: boolean;
}
export interface FlagStepRequest {
  rung: string;
  audience: string | null;
  note: string;
  rehearsed: boolean | null;
  rehearsalNote: string;
  reason: string | null;
  /** Where the step breaks a gate: the comment, and the gates it answers. */
  comment?: string;
  gates?: string[];
}

export const releaseApi = {
  getSliceProof: (key: string): Promise<SliceProofResponse> =>
    remembered(slicePath(key), () => request(slicePath(key), SliceProofResponseSchema)),
  recordProof: (key: string, proof: PersonProof): Promise<SliceProofResponse> =>
    request(`${slicePath(key)}/evidence`, SliceProofResponseSchema, proof),
  recordSystem: (
    key: string,
    proof: { environment: string; result: 'passed' | 'failed'; note: string; override: boolean },
  ): Promise<SliceProofResponse> => request(`${slicePath(key)}/system`, SliceProofResponseSchema, proof),
  /** A person's act, in their name: the test still fits the example as it is worded now. */
  confirmWording: (
    key: string,
    confirmed: { exampleId: string; environment: string },
  ): Promise<SliceProofResponse> => request(`${slicePath(key)}/confirm`, SliceProofResponseSchema, confirmed),
  /** A person's act: the slice's flag is named so. A small note on the ticket. */
  recordFlagName: (key: string, name: string): Promise<SliceProofResponse> =>
    request(`${slicePath(key)}/flag-name`, SliceProofResponseSchema, { name }),
  recordFlagStep: (key: string, step: FlagStepRequest): Promise<SliceProofResponse> =>
    request(`${slicePath(key)}/flag`, SliceProofResponseSchema, step),
  /** The deployment board: what goes out in one deployment, as tasks and defects. */
  getDeploymentBoard: (
    versionId: string | null,
    deployment: string | null,
  ): Promise<DeploymentBoardResponse> => {
    const query = new URLSearchParams();
    if (versionId) query.set('version', versionId);
    if (deployment) query.set('deployment', deployment);
    const path = `/api/deployment-board${query.size > 0 ? `?${query}` : ''}`;
    return remembered(path, () => request(path, DeploymentBoardResponseSchema));
  },
  /** Releases as issues of their own, with the slices each holds. */
  listReleaseRecords: (): Promise<ReleaseRecordsResponse> =>
    remembered('/api/release-records', () => request('/api/release-records', ReleaseRecordsResponseSchema)),
  /** The owner's decision on a release, and those made before on the deployment. */
  getReleaseDecision: (key: string): Promise<ReleaseDecisionPage> =>
    remembered(`${releaseRecordPath(key)}/decision`, () =>
      request(`${releaseRecordPath(key)}/decision`, ReleaseDecisionPageSchema),
    ),
  decideRelease: (
    key: string,
    decision: {
      decision: 'release' | 'do-not-release';
      reason: string;
      shownHash: string;
      comment?: string;
      gates?: string[];
    },
  ): Promise<ReleaseDecisionPage> =>
    request(`${releaseRecordPath(key)}/decision`, ReleaseDecisionPageSchema, decision),
  /** Raise the removal task of the release flag: a task of its own, apart from each slice's. */
  raiseReleaseFlagRemoval: (key: string): Promise<ReleaseDecisionPage> =>
    request(`${releaseRecordPath(key)}/flag-removal`, ReleaseDecisionPageSchema, {}),
  /** A release's flag: the one switch. */
  getReleaseFlag: (key: string): Promise<ReleaseFlagResponse> =>
    remembered(`${releaseRecordPath(key)}/flag`, () =>
      request(`${releaseRecordPath(key)}/flag`, ReleaseFlagResponseSchema),
    ),
  recordReleaseFlagStep: (key: string, step: FlagStepRequest): Promise<ReleaseFlagResponse> =>
    request(`${releaseRecordPath(key)}/flag`, ReleaseFlagResponseSchema, step),
  listReleases: (): Promise<ReleaseVersionsResponse> =>
    remembered('/api/releases', () => request('/api/releases', ReleaseVersionsResponseSchema)),
  getRelease: (id: string): Promise<ReleasePackResponse> =>
    remembered(releasePath(id), () => request(releasePath(id), ReleasePackResponseSchema)),
  decide: (
    id: string,
    decision: {
      decision: 'release' | 'do-not-release';
      reason: string;
      packHash: string;
      /** Where the decision breaks a gate: the comment, and the gates it answers. */
      comment?: string;
      gates?: string[];
    },
  ): Promise<ReleasePackResponse> =>
    request(`${releasePath(id)}/decision`, ReleasePackResponseSchema, decision),
  getMarks: (teamQuery = ''): Promise<ReleaseMarks> =>
    remembered(`/api/release/marks${teamQuery}`, () =>
      request(`/api/release/marks${teamQuery}`, ReleaseMarksSchema),
    ),
};

/** A refusal in words a person can act on. */
export function explainRelease(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong';
  const reason = error instanceof ReleaseApiError ? error.reason : null;
  switch (error.code) {
    case 'writes_off':
      return 'Writing to the tracker is switched off for this deployment, so nothing can be recorded.';
    case 'no_such_example':
      return 'The slice no longer has that example: reload the page.';
    case 'no_such_environment':
      return 'That environment is not one this deployment is set up with.';
    case 'no_such_rung':
      return reason ?? 'The flag has no such step here.';
    case 'record_full':
      return reason ?? 'There is no room left on the ticket for this record.';
    case 'note_unreadable':
      return (
        reason ??
        'There is a note on the ticket that Rangefinder could not read. Nothing was written, so that it is not overwritten.'
      );
    case 'not_kept':
      return reason ?? 'What was written could not be read back from the ticket. Record it again.';
    case 'nothing_to_override':
      return (
        reason ??
        'No failing run is recorded there, so there is nothing to override. Record it as a plain pass.'
      );
    case 'nothing_to_confirm':
      return reason ?? 'Nothing there is waiting to be confirmed: reload the page.';
    case 'cross_site':
      return 'The request did not come from this page, so nothing was recorded. Reload and try again.';
    case 'flag_not_recorded_here':
      return 'The state of the flag is not recorded here.';
    case 'not_release_owner':
      return 'Only a release owner can record the decision.';
    case 'pack_changed':
      return 'The release has changed since you opened it. Read it again before you decide.';
    case 'grouping_changed':
      return (
        reason ??
        'The stories of this slice changed after this page was read. Nothing was written: read the page again.'
      );
    case 'release_too_big':
    case 'decision_has_no_slice':
    case 'release_not_whole':
      return reason ?? 'A decision cannot be recorded for this release.';
    case 'decision_partly_recorded':
      return reason ?? 'The decision was recorded on some of the slices only. Record it again.';
    case 'release_not_found':
      return 'That release was not found.';
    case 'slice_not_found':
      return 'That slice was not found.';
    case 'bad_request':
      return reason ?? 'That could not be recorded as it was sent.';
    case 'tracker_unavailable':
      return 'The tracker could not be reached';
    case 'network':
      return 'Rangefinder could not be reached';
    case 'bad_response':
      return 'The page and the server are different versions: rebuild, restart and reload';
    default:
      return 'Something went wrong';
  }
}
