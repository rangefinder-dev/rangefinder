import type { Deployment } from '@rangefinder-dev/core';
import type { DeploymentList, Deployments, Releases } from '@rangefinder-dev/ports';

/**
 * What a "deployment" is here, in one sentence: a fix version the tracker marks released, with
 * its release date as the time it went to production. It says nothing of whether it failed or
 * when service was restored, and nothing of when work on each change began.
 */
export const DEPLOYMENT_IS =
  'A deployment here is a fix version the tracker marks released, and its release date is the time it went to production. Whether it failed, when service was restored, and when work on its changes began are not known from it.';

/**
 * Deployments from fix versions: the release date of each released fix version is the time of a
 * deployment. A source for the DORA measures where nothing better is composed (a pipeline would
 * be). Read-only; one reading of the tracker's versions. Only for a site where a fix version means
 * a deployment (`release.deploymentMeaning`), which is for the caller to decide.
 */
export class FixVersionDeployments implements Deployments {
  readonly #releases: Pick<Releases, 'listVersions'>;

  constructor(releases: Pick<Releases, 'listVersions'>) {
    this.#releases = releases;
  }

  async listDeployments(query: { since: Date }): Promise<DeploymentList> {
    const { versions, notes } = await this.#releases.listVersions();
    const since = query.since.getTime();
    const deployments = versions.flatMap((version): Deployment[] => {
      if (!version.released || version.releaseDate === null) return [];
      const at = new Date(`${version.releaseDate}T12:00:00.000Z`);
      if (Number.isNaN(at.getTime()) || at.getTime() < since) return [];
      return [
        {
          id: version.id,
          at: at.toISOString(),
          failed: null,
          restoredAt: null,
          rework: null,
          changeStartedAt: [],
        },
      ];
    });
    deployments.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    return { deployments, notes: [...notes, DEPLOYMENT_IS] };
  }
}
