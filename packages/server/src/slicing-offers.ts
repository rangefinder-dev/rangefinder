import type { Deps } from '@rangefinder-dev/compose';
import {
  DEFAULT_SLICE_NAME_PATTERN,
  type RequestOverlapResponse,
  type RequestSummaryResponse,
  type RequestText,
  SLICE_NAME_FORM,
  type SliceCandidatesRequest,
  type SliceCandidatesResponse,
  type User,
  workKind,
} from '@rangefinder-dev/core';
import {
  MAX_OVERLAP_TITLES,
  offerOverlap,
  offerRequestSummary,
  offerSliceCandidates,
  tidySourceText,
} from '@rangefinder-dev/specify';
import { SlicingRequestError } from './slicing.js';
import type { Specifying } from './specify.js';

/*
 * Offers for slicing, asked of the configured agent under the rules of a gathering (one at a
 * time for a person, counted towards the same day's limits, an agent's own words never shown).
 * The model is given only text Rangefinder already holds, and what the person pasted. What
 * comes back is text for a person to copy: nothing here creates, writes or moves anything.
 */

/** The most existing slices of a feature a model is given. More are counted and said. */
const MAX_SLICES_GIVEN = 100;

/** Candidate slices for a feature, from its title, its existing slices and what was pasted. */
export async function sliceCandidates(
  specifying: Specifying,
  deps: Deps,
  featureKey: string,
  request: SliceCandidatesRequest,
  user: User,
): Promise<SliceCandidatesResponse> {
  const feature = await deps.tracker.getFeature(featureKey);
  if (!feature) throw new SlicingRequestError('feature_not_found', 404);
  const all = (
    await deps.tracker.listSlices({ released: { withinDays: deps.config.board.releasedWithinDays } })
  ).slices;
  const own = all.filter((slice) => slice.featureKey === feature.key && workKind(slice) === 'slice');
  const given = own.slice(0, MAX_SLICES_GIVEN);
  const pattern = deps.config.board.sliceNamePattern;
  const asked = await specifying.asking<{ candidates: SliceCandidatesResponse['candidates'] }>(
    deps,
    user,
    (agent) =>
      offerSliceCandidates({
        feature: { key: feature.key, title: feature.title },
        slices: given.map((slice) => ({ title: slice.title, intent: slice.intent })),
        ...(request.description ? { description: tidySourceText(request.description) } : {}),
        // The book's form in words; a team's own pattern is not a form a model is asked to write to.
        ...(pattern === DEFAULT_SLICE_NAME_PATTERN ? { nameForm: SLICE_NAME_FORM } : {}),
        agent,
      }),
  );
  const notGiven = own.length - given.length;
  return {
    draftedBy: asked.draftedBy,
    candidates: asked.made.candidates,
    given: { slices: given.length, notGiven },
    notices: [
      ...asked.notices,
      ...(notGiven > 0
        ? [
            `Only the first ${given.length} slices of the feature were given to the agent: ${notGiven} were not.`,
          ]
        : []),
    ],
    leftToday: asked.leftToday,
  };
}

/** A one-page summary of a pasted request, in the book's shape. From the pasted text alone. */
export async function requestSummary(
  specifying: Specifying,
  deps: Deps,
  request: RequestText,
  user: User,
): Promise<RequestSummaryResponse> {
  const asked = await specifying.asking<{ summary: RequestSummaryResponse['summary'] }>(deps, user, (agent) =>
    offerRequestSummary({ text: tidySourceText(request.text), agent }),
  );
  return {
    draftedBy: asked.draftedBy,
    summary: asked.made.summary,
    notices: asked.notices,
    leftToday: asked.leftToday,
  };
}

/**
 * Where a pasted request appears to overlap with the features and slices there are, from their
 * titles only: no key, no intent, no team and no person is given to the model. Advice.
 */
export async function requestOverlap(
  specifying: Specifying,
  deps: Deps,
  request: RequestText,
  user: User,
): Promise<RequestOverlapResponse> {
  const { slices } = await deps.tracker.listSlices({});
  const own = slices.filter((slice) => workKind(slice) === 'slice');
  const featureKeys = [...new Set(own.flatMap((slice) => slice.featureKey ?? []))];
  const features: string[] = [];
  for (const key of featureKeys.slice(0, MAX_OVERLAP_TITLES)) {
    const feature = await deps.tracker.getFeature(key);
    if (feature) features.push(feature.title);
  }
  const titles = own.map((slice) => slice.title);
  const given = titles.slice(0, MAX_OVERLAP_TITLES);
  const asked = await specifying.asking<{ overlaps: RequestOverlapResponse['overlaps'] }>(
    deps,
    user,
    (agent) => offerOverlap({ text: tidySourceText(request.text), features, slices: given, agent }),
  );
  const notGiven = titles.length - given.length + Math.max(0, featureKeys.length - MAX_OVERLAP_TITLES);
  return {
    draftedBy: asked.draftedBy,
    overlaps: asked.made.overlaps,
    given: { features: features.length, slices: given.length, notGiven },
    notices: [
      ...asked.notices,
      ...(notGiven > 0
        ? [
            `Only the first ${MAX_OVERLAP_TITLES} titles of each kind were given to the agent: ${notGiven} were not.`,
          ]
        : []),
    ],
    leftToday: asked.leftToday,
  };
}
