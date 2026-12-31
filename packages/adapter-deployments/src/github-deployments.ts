import type { DeploymentState } from '@rangefinder-dev/core';
import type {
  DeploymentFact,
  DeploymentFacts,
  DeploymentList,
  Deployments,
  DeploymentsInspection,
  DeploymentsRepoInspection,
} from '@rangefinder-dev/ports';
import { z } from 'zod';
import { type GitHubDeploymentsConfig, readDeploymentsToken } from './config.js';
import { instant, isProduction, type Reading, safeUrl, shortSha, toDeploymentList } from './facts.js';
import { NotReadableError, type Requester, requester, unavailable } from './http.js';

/**
 * Deployments read from GitHub's Deployments API: for each configured repository, its deployments
 * newest first, and for each one its statuses. Read-only: no request here but GET, and none to
 * create a deployment or a status. The shapes below are written from memory of the REST API and
 * are NOT checked against a real GitHub (docs/deployments.md): the adapter and its fake can agree
 * with each other and both be wrong.
 */

export const GITHUB_SOURCE = 'GitHub deployments';

const PAGE = 100;
const MAX_PAGES = 3;
const STATUSES_AT_ONCE = 4;
/** How many repositories the Setup check looks at: enough to answer the question, no more of the token's allowance. */
export const MAX_REPOS_INSPECTED = 20;

const GhDeployment = z.object({
  id: z.number().int(),
  sha: z.string(),
  ref: z.string(),
  environment: z.string(),
  created_at: z.string(),
});
const GhDeployments = z.array(GhDeployment);

const GhStatus = z.object({
  state: z.string(),
  created_at: z.string(),
  target_url: z.string().nullish(),
  log_url: z.string().nullish(),
});
const GhStatuses = z.array(GhStatus);

const GhEnvironments = z.object({
  environments: z.array(z.object({ name: z.string() })).default([]),
});

function stateOf(raw: string | undefined): DeploymentState {
  switch (raw) {
    case 'success':
      return 'success';
    case 'failure':
    case 'error':
      return 'failure';
    case 'in_progress':
      return 'in-progress';
    case 'queued':
    case 'pending':
    case undefined:
      return 'queued';
    case 'inactive':
      return 'inactive';
    default:
      return 'unknown';
  }
}

export interface GitHubDeploymentsOptions {
  fetch?: typeof fetch;
}

export class GitHubDeployments implements Deployments {
  readonly source = GITHUB_SOURCE;
  readonly #config: GitHubDeploymentsConfig;
  readonly #http: Requester;

  constructor(config: GitHubDeploymentsConfig, token: string, options: GitHubDeploymentsOptions = {}) {
    this.#config = config;
    this.#http = requester({
      system: 'GitHub',
      base: config.apiUrl,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': config.apiVersion,
      },
      fetch: options.fetch ?? fetch,
      timeoutMs: config.timeoutMs,
    });
  }

  static fromEnv(
    config: GitHubDeploymentsConfig,
    env: Record<string, string | undefined>,
    options: GitHubDeploymentsOptions = {},
  ): GitHubDeployments {
    return new GitHubDeployments(config, readDeploymentsToken(config, env), options);
  }

  async listDeployments(query: { since: Date }): Promise<DeploymentList> {
    const { readings, notes } = await this.#readAll(query.since);
    const list = toDeploymentList(readings, this.source, query.since);
    return { deployments: list.deployments, notes: [...notes, ...list.notes] };
  }

  async listFacts(query: { since: Date }): Promise<DeploymentFacts> {
    const { readings, notes } = await this.#readAll(query.since);
    const facts = readings.map((one) => one.fact);
    facts.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    return { facts, notes };
  }

  async inspect(): Promise<DeploymentsInspection> {
    const repos: DeploymentsRepoInspection[] = [];
    const seen = new Set<string>();
    for (const repo of this.#config.repos.slice(0, MAX_REPOS_INSPECTED)) {
      let reading: DeploymentsRepoInspection['reading'] = 'allowed';
      let hasDeployments: boolean | null = null;
      let environments: string[] | null = null;
      try {
        hasDeployments =
          (await this.#http.get(`/repos/${repo}/deployments?per_page=1`, GhDeployments)).length > 0;
      } catch (error) {
        if (!(error instanceof NotReadableError)) throw error;
        reading = error.why === 'missing' ? 'missing' : 'denied';
      }
      if (reading === 'allowed') {
        try {
          const found = await this.#http.get(`/repos/${repo}/environments?per_page=100`, GhEnvironments);
          environments = found.environments.map((one) => one.name);
          for (const name of environments) seen.add(name.toLowerCase());
        } catch (error) {
          // Listing environments may need more of the token than listing deployments does: not a failure of the reading.
          if (!(error instanceof NotReadableError)) throw error;
        }
      }
      repos.push({ repo, reading, environments, hasDeployments });
    }
    const listed = repos.some((one) => one.environments !== null);
    return {
      repos,
      productionNotSeen: listed
        ? this.#config.productionEnvironments.filter((name) => !seen.has(name.toLowerCase()))
        : [],
    };
  }

  async #readAll(since: Date): Promise<{ readings: Reading[]; notes: string[] }> {
    const readings: Reading[] = [];
    const notes: string[] = [];
    let failed = 0;
    for (const repo of this.#config.repos) {
      try {
        const one = await this.#readRepo(repo, since);
        readings.push(...one.readings);
        notes.push(...one.notes);
      } catch (error) {
        if (error instanceof NotReadableError) {
          failed += 1;
          notes.push(
            error.why === 'missing'
              ? `Deployments of ${repo} were not read: GitHub says there is no such repository for this token.`
              : `Deployments of ${repo} were not read: this token may not read them.`,
          );
        } else {
          throw error;
        }
      }
    }
    if (failed === this.#config.repos.length) {
      throw unavailable(
        `GitHub deployments could not be read for any of the ${failed} repositories: ${notes[0] ?? ''}`.trim(),
      );
    }
    return { readings, notes };
  }

  async #readRepo(repo: string, since: Date): Promise<{ readings: Reading[]; notes: string[] }> {
    const notes: string[] = [];
    const wanted: z.infer<typeof GhDeployment>[] = [];
    let reachedWindow = false;
    for (
      let page = 1;
      page <= MAX_PAGES && !reachedWindow && wanted.length < this.#config.maxPerRepo;
      page += 1
    ) {
      const rows = await this.#http.get(
        `/repos/${repo}/deployments?per_page=${PAGE}&page=${page}`,
        GhDeployments,
      );
      for (const row of rows) {
        const at = Date.parse(row.created_at);
        // Newest first: the first one before the window ends the reading.
        if (Number.isFinite(at) && at < since.getTime()) {
          reachedWindow = true;
          break;
        }
        wanted.push(row);
      }
      if (rows.length < PAGE) reachedWindow = true;
    }
    if (!reachedWindow || wanted.length > this.#config.maxPerRepo) {
      notes.push(
        `Only the newest ${Math.min(wanted.length, this.#config.maxPerRepo)} deployments of ${repo} are read: older ones in the window are not here.`,
      );
    }
    const kept = wanted.slice(0, this.#config.maxPerRepo);
    const readings: Reading[] = [];
    for (let i = 0; i < kept.length; i += STATUSES_AT_ONCE) {
      const batch = kept.slice(i, i + STATUSES_AT_ONCE);
      const statuses = await Promise.all(
        batch.map((one) =>
          this.#http.get(`/repos/${repo}/deployments/${one.id}/statuses?per_page=20`, GhStatuses),
        ),
      );
      batch.forEach((one, at) => {
        readings.push(this.#reading(repo, one, statuses[at] ?? []));
      });
    }
    return { readings, notes };
  }

  #reading(repo: string, one: z.infer<typeof GhDeployment>, statuses: z.infer<typeof GhStatuses>): Reading {
    // Newest first, as GitHub lists them.
    const latest = statuses[0];
    const state = stateOf(latest?.state);
    const success = [...statuses].reverse().find((status) => status.state === 'success');
    // A deployment later superseded still happened when it succeeded.
    const when =
      (state === 'success' || state === 'inactive' ? (success ?? latest) : latest)?.created_at ??
      one.created_at;
    const fact: DeploymentFact = {
      repo,
      environment: one.environment.slice(0, 200) || 'unknown',
      production: isProduction(one.environment, this.#config.productionEnvironments),
      ref: one.ref.slice(0, 255),
      sha: shortSha(one.sha),
      state,
      at: instant(when) ?? instant(one.created_at) ?? new Date(0).toISOString(),
      url: safeUrl(latest?.target_url) ?? safeUrl(latest?.log_url),
    };
    return { id: `${repo}#${one.id}`, fact, succeeded: success !== undefined };
  }
}
