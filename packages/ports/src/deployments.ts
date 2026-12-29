import type { Deployment, DeploymentState, ReadDeployment } from '@rangefinder-dev/core';

export interface DeploymentList {
  /** Deployments to production in the window, oldest first. */
  deployments: Deployment[];
  /** What was left out or could not be read, as plain sentences. Never guessed around. */
  notes: string[];
}

/** One deployment as a source reports it, to any environment, with where it is. Names no person. */
export interface DeploymentFact extends ReadDeployment {
  /** Whether the environment is one the settings name as production. */
  production: boolean;
}

export interface DeploymentFacts {
  /** Newest first. */
  facts: DeploymentFact[];
  /** What was left out or could not be read, as plain sentences. Never guessed around. */
  notes: string[];
}

/** What reading one repository's deployments found, for the Setup check. Quotes nothing the service said. */
export interface DeploymentsRepoInspection {
  repo: string;
  /** `allowed`: its deployments could be listed. `denied`: the token may not. `missing`: no such repository for it. `unknown`: it did not say. */
  reading: 'allowed' | 'denied' | 'missing' | 'unknown';
  /** The environments it has, as the service lists them. Null when they could not be listed. */
  environments: string[] | null;
  /** Whether it has any deployment at all. Null when they could not be listed. */
  hasDeployments: boolean | null;
}

export interface DeploymentsInspection {
  repos: DeploymentsRepoInspection[];
  /** The environments the settings name as production that no listed repository has. */
  productionNotSeen: string[];
}

/**
 * Where deployments to production are recorded: a pipeline, a platform, a change system. The DORA
 * measures are of deployments, and the book separates a deployment (a technical event) from a
 * release (a business decision), so a release in the tracker cannot stand in for one.
 *
 * Two sources are composed: fix versions the tracker marks released (a person's record, where a fix
 * version means a deployment) and, where the config has a `deployments` section, deployments read
 * from GitHub or GitLab. An adapter needs only `listDeployments`, and reads only. The rest is
 * optional and is found by looking: a source that reads deployments says what it is
 * (`source`), lists them with their environment (`listFacts`) for what changed and the deployment
 * board, and can describe what it can read (`inspect`) for the Setup check.
 *
 * Rejects with PortUnavailableError('deployments') when the source cannot be reached.
 */
export interface Deployments {
  listDeployments(query: { since: Date }): Promise<DeploymentList>;
  /** What the deployments are read from, in the words a person sees: "GitHub deployments". Absent for a person's record. */
  readonly source?: string;
  /** Every deployment since the time, to any environment, newest first, bounded. */
  listFacts?(query: { since: Date }): Promise<DeploymentFacts>;
  /** What the credential can read and which environments exist. Never writes. */
  inspect?(): Promise<DeploymentsInspection>;
}

/** A source that reads deployments (and so says what it is, and lists them with their environments). */
export type DeploymentsSource = Deployments & {
  source: string;
  listFacts(query: { since: Date }): Promise<DeploymentFacts>;
};

export function readsDeployments(candidate: Deployments | null | undefined): candidate is DeploymentsSource {
  return (
    candidate !== null &&
    candidate !== undefined &&
    typeof candidate.source === 'string' &&
    typeof candidate.listFacts === 'function'
  );
}

export type { DeploymentState };
