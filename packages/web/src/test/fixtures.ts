import type { SliceDetailResponse, SliceSummary } from '@rangefinder-dev/core/model';
import { vi } from 'vitest';

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Replaces globalThis.fetch with a mock that answers with the given responses, in order. */
export function mockFetch(...responses: Array<Response | Error>) {
  const fetchMock = vi.fn<typeof fetch>();
  for (const response of responses) {
    if (response instanceof Error) fetchMock.mockRejectedValueOnce(response);
    else fetchMock.mockResolvedValueOnce(response);
  }
  globalThis.fetch = fetchMock;
  return fetchMock;
}

export const sliceSummary: SliceSummary = {
  key: 'CLAIM-1',
  title: 'Claim for one item with a photo of the receipt',
  featureKey: 'CLAIM',
  stage: 'in-build',
  intent: 'A member can claim for a single item by photographing the receipt.',
  intentBlocks: [],
  examples: [],
  owningTeam: 'Claims',
  updatedAt: '2026-11-22T00:00:00.000Z',
  blockers: [],
  url: null,
  rank: null,
  grouped: null,
  progress: { total: 4, teamDone: 1 },
  feature: { key: 'CLAIM', title: 'Make a claim', url: null },
};

export const sliceDetail: SliceDetailResponse = {
  slice: {
    key: 'CLAIM-1',
    title: 'Claim for one item with a photo of the receipt',
    featureKey: 'CLAIM',
    stage: 'in-build',
    intent: 'A member can claim for a single item by photographing the receipt.',
    intentBlocks: [],
    examples: [
      {
        id: 'ex-1',
        given: 'a member with an active policy',
        when: 'they submit one item with a receipt photo',
        then: 'the claim is lodged and they see a reference number',
        hash: '0123456789ab',
      },
    ],
    owningTeam: 'Claims',
    updatedAt: '2026-11-22T00:00:00.000Z',
    blockers: [],
    url: null,
    rank: null,
    grouped: null,
  },
  feature: { key: 'CLAIM', title: 'Make a claim', url: null },
  tasks: [
    {
      key: 'CLAIM-2',
      sliceKey: 'CLAIM-1',
      title: 'Receipt upload endpoint',
      stage: 'in-review',
      repo: 'claims-api',
      blockers: [],
      url: null,
    },
    {
      key: 'CLAIM-3',
      sliceKey: 'CLAIM-1',
      title: 'Claim form screen',
      stage: 'backlog',
      repo: null,
      blockers: [],
      url: null,
    },
  ],
  problems: [],
};
