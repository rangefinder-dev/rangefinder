import type { Deployment } from '@rangefinder-dev/core';

export interface DeploymentList {
  /** Deployments to production in the window, oldest first. */
  deployments: Deployment[];
  /** What was left out or could not be read, as plain sentences. Never guessed around. */
  notes: string[];
}

/**
 * Where deployments to production are recorded: a pipeline, a platform, a change system. The DORA
 * measures are of deployments, and the book separates a deployment (a technical event) from a
 * release (a business decision), so a release in the tracker cannot stand in for one.
 *
 * There is no adapter for this yet. Until there is, nothing is composed for it and every DORA
 * measure says "n/a" with what it would need. An adapter needs this one method, and reads only.
 *
 * Rejects with PortUnavailableError('deployments') when the source cannot be reached.
 */
export interface Deployments {
  listDeployments(query: { since: Date }): Promise<DeploymentList>;
}
