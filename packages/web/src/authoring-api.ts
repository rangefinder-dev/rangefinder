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

/** Changes a slice's name and, or, its one-line outcome: only what is given is sent. */
export async function updateSlice(
  key: string,
  change: { title?: string; outcome?: string },
): Promise<AuthoredResponse> {
  const made = await noteRequest(
    `/api/slices/${encodeURIComponent(key)}`,
    AuthoredResponseSchema,
    change,
    'PATCH',
  );
  forgetAfterWrite();
  return made;
}

/** Deletes a slice. The key typed to confirm is sent, and the server compares it with the address. */
export async function deleteSlice(key: string, confirmKey: string): Promise<AuthoredResponse> {
  const made = await noteRequest(
    `/api/slices/${encodeURIComponent(key)}`,
    AuthoredResponseSchema,
    { confirmKey },
    'DELETE',
  );
  forgetAfterWrite();
  return made;
}

/** Puts one slice of a feature just before or just after another slice of the same feature. */
export async function orderSlice(
  featureKey: string,
  key: string,
  where: { before: string } | { after: string },
): Promise<AuthoredResponse> {
  const made = await noteRequest(
    `/api/features/${encodeURIComponent(featureKey)}/slices/order`,
    AuthoredResponseSchema,
    { key, ...where },
  );
  forgetAfterWrite();
  return made;
}
