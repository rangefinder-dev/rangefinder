import { type AuthoredResponse, AuthoredResponseSchema } from '@rangefinder-dev/core/model';
import { forgetAfterWrite } from './cache';
import { noteRequest } from './note-api';

/**
 * Making a feature, or a slice under one, in the tracker as the signed-in person. `clientToken`
 * is made once for each attempt: the server answers a repeat of it with the first answer, so a
 * double click makes one issue. A refusal is thrown as `Refused`, with a sentence of the server's own.
 */
export async function createFeature(title: string, clientToken: string): Promise<AuthoredResponse> {
  const made = await noteRequest('/api/features', AuthoredResponseSchema, { title, clientToken });
  forgetAfterWrite();
  return made;
}

export async function createSlice(
  featureKey: string,
  title: string,
  outcome: string,
  clientToken: string,
): Promise<AuthoredResponse> {
  const made = await noteRequest(
    `/api/features/${encodeURIComponent(featureKey)}/slices`,
    AuthoredResponseSchema,
    { title, outcome, clientToken },
  );
  forgetAfterWrite();
  return made;
}
