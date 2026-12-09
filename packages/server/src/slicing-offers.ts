import type { Deps } from '@rangefinder-dev/compose';
import {
  DEFAULT_SLICE_NAME_FORM,
  type RequestOverlapResponse,
  type RequestSummaryResponse,
  type RequestText,
  SLICE_NAME_RULE,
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
  const form = deps.config.board.sliceNameForm;
  const asked = await specifying.asking<{ candidates: SliceCandidatesResponse['candidates'] }>(
    deps,
    user,
    (agent) =>
      offerSliceCandidates({
        feature: { key: feature.key, title: feature.title },
        slices: given.map((slice) => ({ title: slice.title, intent: slice.intent })),
        ...(request.description ? { description: tidySourceText(request.description) } : {}),
        // The book's rule in words (a name for what the user can do, never a number); a team's own
        // template is not a form a model is asked to write to.
        ...(form === DEFAULT_SLICE_NAME_FORM ? { nameRule: SLICE_NAME_RULE } : {}),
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

/** The most features whose names are read for one look at overlap. More are counted and said. */
export const MAX_OVERLAP_FEATURES = 100;
const FEATURES_AT_ONCE = 4;

/**
 * Where a pasted request appears to overlap with the features and slices there are, from their
 * titles only: no key, no intent, no team and no person is given to the model. Advice.
 *
 * Nothing is asked of the tracker until it is known that the agent may be asked: sign-in,
 * configuration and the day's limits are checked first, by `asking`. Then one list of the slices
 * in flight is read, and the names of at most MAX_OVERLAP_FEATURES features, a few at a time; at
 * most MAX_OVERLAP_TITLES slice titles are given. What was not read or not given is counted, and
 * the answer says so.
 */
export async function requestOverlap(
  specifying: Specifying,
  deps: Deps,
  request: RequestText,
  user: User,
): Promise<RequestOverlapResponse> {
  let given = { features: 0, slices: 0 };
  let notGiven = { features: 0, slices: 0 };
  const asked = await specifying.asking<{ overlaps: RequestOverlapResponse['overlaps'] }>(
    deps,
    user,
    async (agent) => {
      const { slices } = await deps.tracker.listSlices({});
      const own = slices.filter((slice) => workKind(slice) === 'slice');
      const featureKeys = [...new Set(own.flatMap((slice) => slice.featureKey ?? []))];
      const looked = featureKeys.slice(0, MAX_OVERLAP_FEATURES);
      const features: string[] = [];
      for (let at = 0; at < looked.length; at += FEATURES_AT_ONCE) {
        const read = await Promise.all(
          looked.slice(at, at + FEATURES_AT_ONCE).map((key) => deps.tracker.getFeature(key)),
        );
        for (const feature of read) if (feature) features.push(feature.title);
      }
      const titles = own.map((slice) => slice.title).slice(0, MAX_OVERLAP_TITLES);
      given = { features: features.length, slices: titles.length };
      notGiven = { features: featureKeys.length - looked.length, slices: own.length - titles.length };
      return offerOverlap({ text: tidySourceText(request.text), features, slices: titles, agent });
    },
  );
  const said = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
  return {
    draftedBy: asked.draftedBy,
    overlaps: asked.made.overlaps,
    given: { ...given, notGiven: notGiven.features + notGiven.slices },
    notices: [
      ...asked.notices,
      ...(notGiven.features + notGiven.slices > 0
        ? [
            `The agent was given the titles of the first ${MAX_OVERLAP_TITLES} slices and the first ${MAX_OVERLAP_FEATURES} features: ${said(notGiven.slices, 'slice', 'slices')} and ${said(notGiven.features, 'feature', 'features')} were not read or not given.`,
          ]
        : []),
    ],
    leftToday: asked.leftToday,
  };
}
