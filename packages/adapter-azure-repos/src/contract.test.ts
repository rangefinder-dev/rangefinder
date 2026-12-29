import type { SourceControlSeed } from '@rangefinder-dev/adapter-memory';
import { sourceControlContract } from '@rangefinder-dev/testing';
import { AzureReposSourceControl } from './azure-repos-source-control.js';
import { AzureReposConfigSchema } from './config.js';
import {
  azureSeed,
  BASE,
  type FakeAzureReposOptions,
  fakeAzureRepos,
  TOKEN,
} from './test-support/fake-azure-repos.js';

/**
 * The same contract GitHub, GitLab, Bitbucket and the in-memory adapter are held to, through Azure DevOps'
 * API shape. The seed is the sample one with what Azure Repos gives: its own pull request addresses, and
 * patches as a comparison of two versions of a file makes them.
 */
async function make(seed: SourceControlSeed, options: FakeAzureReposOptions) {
  const azure = fakeAzureRepos(seed, options);
  const config = AzureReposConfigSchema.parse({
    kind: 'azure-repos',
    baseUrl: BASE,
    tokenEnv: 'AZURE_DEVOPS_TOKEN',
    repos: seed.repos.map((r) => r.repo),
  });
  const sourceControl = new AzureReposSourceControl(config, { token: TOKEN }, { fetch: azure.fetch });
  // Azure DevOps has no review that is sent as one thing: each successful publish is one review of comments.
  // Anything the fake saw that votes, completes or abandons is added, so the contract would catch it.
  let published = 0;
  const publishReview = sourceControl.publishReview.bind(sourceControl);
  sourceControl.publishReview = async (repo, number, input) => {
    const result = await publishReview(repo, number, input);
    if (result && result.posted > 0) published += 1;
    return result;
  };
  return {
    sourceControl,
    reviewEvents: () => [...Array.from({ length: published }, () => 'COMMENT'), ...azure.forbidden],
    // Commits name an author but this adapter keeps no account for them.
    commitLogins: false,
  };
}

// With a server that gives two rows at a time, however many are asked for, and a deleted comment, a system
// comment and a folder among the changes.
sourceControlContract(
  'AzureReposSourceControl (fake Azure DevOps, two rows a page)',
  (seed) => make(seed, { pageSize: 2 }),
  azureSeed(),
);

// With pages of a hundred, and none of the noise.
sourceControlContract(
  'AzureReposSourceControl (fake Azure DevOps, one page, no noise)',
  (seed) => make(seed, { pageSize: 100, noNoise: true }),
  azureSeed(),
);
