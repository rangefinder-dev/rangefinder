import { type Deployment, LinkUrlSchema } from '@rangefinder-dev/core';
import type { DeploymentFact, DeploymentList } from '@rangefinder-dev/ports';

/** One reading of a deployment, with the two things only the adapter needs for the DORA list. */
export interface Reading {
  /** The service's own number for it, with its repository: stable between readings. */
  id: string;
  fact: DeploymentFact;
  /** The service said it succeeded at some point (a deployment later superseded still did). */
  succeeded: boolean;
}

export const SHA_WORDS = 7;

export const shortSha = (sha: string): string => sha.slice(0, SHA_WORDS);

/** Only an https address passes on: it is shown as a link. */
export function safeUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  return LinkUrlSchema.safeParse(value).success ? value : null;
}

/** A valid instant, normalised, or null. */
export function instant(value: string | null | undefined): string | null {
  const at = value ? Date.parse(value) : Number.NaN;
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

export const isProduction = (environment: string, production: readonly string[]): boolean =>
  production.some((name) => name.toLowerCase() === environment.toLowerCase());

/**
 * The DORA list from readings: deployments to production that finished, as failed or not. One
 * still running or queued, or cancelled, is left out and counted in a note: it is neither. What
 * the services do not say (when service was restored, whether it was rework, when work began) is
 * left as "not known", so those measures stay n/a, and the note says why.
 */
export function toDeploymentList(readings: readonly Reading[], source: string, since: Date): DeploymentList {
  const deployments: Deployment[] = [];
  let unfinished = 0;
  let cancelled = 0;
  for (const { id, fact, succeeded } of readings) {
    if (!fact.production) continue;
    if (Date.parse(fact.at) < since.getTime()) continue;
    const failed = fact.state === 'failure' ? true : succeeded || fact.state === 'success' ? false : null;
    if (fact.state === 'cancelled') {
      cancelled += 1;
      continue;
    }
    if (failed === null) {
      unfinished += 1;
      continue;
    }
    deployments.push({
      id: id.slice(0, 200),
      at: fact.at,
      failed,
      restoredAt: null,
      rework: null,
      changeStartedAt: [],
    });
  }
  deployments.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  const notes = [
    `Deployments here are read from ${source}, to the environments named as production. Whether service was restored, whether a deployment was rework, and when work on its changes began are not in what it reports, so those measures stay n/a.`,
  ];
  if (unfinished > 0) {
    notes.push(
      `${unfinished} deployment${unfinished === 1 ? ' was' : 's were'} not finished or not understood, so ${unfinished === 1 ? 'it is' : 'they are'} not counted.`,
    );
  }
  if (cancelled > 0) {
    notes.push(
      `${cancelled} deployment${cancelled === 1 ? ' was' : 's were'} cancelled, so ${cancelled === 1 ? 'it is' : 'they are'} not counted.`,
    );
  }
  return { deployments, notes };
}
