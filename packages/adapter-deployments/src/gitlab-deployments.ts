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
import { type GitLabDeploymentsConfig, readDeploymentsToken } from './config.js';
import { instant, isProduction, type Reading, safeUrl, shortSha, toDeploymentList } from './facts.js';
import { NotReadableError, type Requester, requester, unavailable } from './http.js';

/**
 * Deployments read from GitLab's deployments API: for each configured project, its deployments
 * newest first, each with its own status. Read-only: no request here but GET. The shapes below are
 * written from memory of the REST API (v4) and are NOT checked against a real GitLab
 * (docs/deployments.md).
 */

export const GITLAB_SOURCE = 'GitLab deployments';

const PAGE = 100;
const MAX_PAGES = 3;
export const MAX_PROJECTS_INSPECTED = 20;

const GlDeployment = z.object({
  id: z.number().int(),
  ref: z.string().nullish(),
  sha: z.string().nullish(),
  created_at: z.string(),
  updated_at: z.string().nullish(),
  finished_at: z.string().nullish(),
  status: z.string(),
  environment: z.object({ name: z.string() }),
  deployable: z
    .object({
      web_url: z.string().nullish(),
      pipeline: z.object({ web_url: z.string().nullish() }).nullish(),
    })
    .nullish(),
});
const GlDeployments = z.array(GlDeployment);
const GlEnvironments = z.array(z.object({ name: z.string() }));

function stateOf(raw: string): DeploymentState {
  switch (raw) {
    case 'success':
      return 'success';
    case 'failed':
      return 'failure';
    case 'running':
      return 'in-progress';
    case 'created':
    case 'blocked':
      return 'queued';
    case 'canceled':
      return 'cancelled';
    default:
      return 'unknown';
  }
}

export interface GitLabDeploymentsOptions {
  fetch?: typeof fetch;
}

export class GitLabDeployments implements Deployments {
  readonly source = GITLAB_SOURCE;
  readonly #config: GitLabDeploymentsConfig;
  readonly #http: Requester;

  constructor(config: GitLabDeploymentsConfig, token: string, options: GitLabDeploymentsOptions = {}) {
    this.#config = config;
    this.#http = requester({
      system: 'GitLab',
      base: config.baseUrl,
      headers: { 'PRIVATE-TOKEN': token, Accept: 'application/json' },
      fetch: options.fetch ?? fetch,
      timeoutMs: config.timeoutMs,
    });
  }

  static fromEnv(
    config: GitLabDeploymentsConfig,
    env: Record<string, string | undefined>,
    options: GitLabDeploymentsOptions = {},
  ): GitLabDeployments {
    return new GitLabDeployments(config, readDeploymentsToken(config, env), options);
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
    for (const repo of this.#config.repos.slice(0, MAX_PROJECTS_INSPECTED)) {
      const id = encodeURIComponent(repo);
      let reading: DeploymentsRepoInspection['reading'] = 'allowed';
      let hasDeployments: boolean | null = null;
      let environments: string[] | null = null;
      try {
        hasDeployments =
          (await this.#http.get(`/projects/${id}/deployments?per_page=1`, GlDeployments)).length > 0;
      } catch (error) {
        if (!(error instanceof NotReadableError)) throw error;
        reading = error.why === 'missing' ? 'missing' : 'denied';
      }
      if (reading === 'allowed') {
        try {
          const found = await this.#http.get(`/projects/${id}/environments?per_page=100`, GlEnvironments);
          environments = found.map((one) => one.name);
          for (const name of environments) seen.add(name.toLowerCase());
        } catch (error) {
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
        const one = await this.#readProject(repo, since);
        readings.push(...one.readings);
        notes.push(...one.notes);
      } catch (error) {
        if (!(error instanceof NotReadableError)) throw error;
        failed += 1;
        notes.push(
          error.why === 'missing'
            ? `Deployments of ${repo} were not read: GitLab says there is no such project for this token.`
            : `Deployments of ${repo} were not read: this token may not read them.`,
        );
      }
    }
    if (failed === this.#config.repos.length) {
      throw unavailable(
        `GitLab deployments could not be read for any of the ${failed} projects: ${notes[0] ?? ''}`.trim(),
      );
    }
    return { readings, notes };
  }

  async #readProject(repo: string, since: Date): Promise<{ readings: Reading[]; notes: string[] }> {
    const notes: string[] = [];
    const rows: z.infer<typeof GlDeployment>[] = [];
    let complete = false;
    const path = `/projects/${encodeURIComponent(repo)}/deployments`;
    for (let page = 1; page <= MAX_PAGES && !complete && rows.length < this.#config.maxPerRepo; page += 1) {
      const query = `order_by=created_at&sort=desc&updated_after=${encodeURIComponent(since.toISOString())}&per_page=${PAGE}&page=${page}`;
      const got = await this.#http.get(`${path}?${query}`, GlDeployments);
      rows.push(...got);
      if (got.length < PAGE) complete = true;
    }
    if (!complete || rows.length > this.#config.maxPerRepo) {
      notes.push(
        `Only the newest ${Math.min(rows.length, this.#config.maxPerRepo)} deployments of ${repo} are read: older ones in the window are not here.`,
      );
    }
    const readings = rows.slice(0, this.#config.maxPerRepo).map((one): Reading => {
      const state = stateOf(one.status);
      const fact: DeploymentFact = {
        repo,
        environment: one.environment.name.slice(0, 200) || 'unknown',
        production: isProduction(one.environment.name, this.#config.productionEnvironments),
        ref: (one.ref ?? '').slice(0, 255),
        sha: shortSha(one.sha ?? ''),
        state,
        at:
          instant(
            state === 'success' ? (one.finished_at ?? one.updated_at) : (one.updated_at ?? one.created_at),
          ) ??
          instant(one.created_at) ??
          new Date(0).toISOString(),
        url: safeUrl(one.deployable?.pipeline?.web_url) ?? safeUrl(one.deployable?.web_url),
      };
      return { id: `${repo}#${one.id}`, fact, succeeded: state === 'success' };
    });
    return { readings, notes };
  }
}
