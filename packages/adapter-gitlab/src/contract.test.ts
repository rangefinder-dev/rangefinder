import type { SourceControlSeed } from '@rangefinder-dev/adapter-memory';
import { sourceControlContract } from '@rangefinder-dev/testing';
import { GitLabConfigSchema } from './config.js';
import { GitLabSourceControl } from './gitlab-source-control.js';
import { type FakeGitLabOptions, fakeGitLab, TOKEN } from './test-support/fake-gitlab.js';

/**
 * The same contract GitHub and the in-memory adapter are held to (see adapter-github/src/contract.test.ts),
 * through GitLab's API shape.
 */
async function make(seed: SourceControlSeed, options: FakeGitLabOptions) {
  const gitlab = fakeGitLab(seed, options);
  const config = GitLabConfigSchema.parse({
    kind: 'gitlab',
    baseUrl: 'https://gitlab.example/api/v4',
    tokenEnv: 'GITLAB_TOKEN',
    repos: seed.repos.map((r) => r.repo),
  });
  const sourceControl = new GitLabSourceControl(config, { token: TOKEN }, { fetch: gitlab.fetch });
  // GitLab has no review that is sent as one thing: each successful publish is one review of comments.
  // Anything the fake saw that approves, merges or rebases is added, so the contract would catch it.
  let published = 0;
  const publishReview = sourceControl.publishReview.bind(sourceControl);
  sourceControl.publishReview = async (repo, number, input) => {
    const result = await publishReview(repo, number, input);
    if (result && result.posted > 0) published += 1;
    return result;
  };
  return {
    sourceControl,
    reviewEvents: () => [...Array.from({ length: published }, () => 'COMMENT'), ...gitlab.forbidden],
    // GitLab's commits name an author but not their account.
    commitLogins: false,
  };
}

// With paging forced on every list, and one of GitLab's own system notes among the discussions.
sourceControlContract('GitLabSourceControl (fake GitLab, page size 2)', (seed) =>
  make(seed, { pageSize: 2 }),
);

// With GitLab's page size at a hundred, as the real one is, and a missing directory answered with an empty list.
sourceControlContract(
  'GitLabSourceControl (fake GitLab, one page, empty list for a missing directory)',
  (seed) => make(seed, { pageSize: 100, emptyForMissingTree: true, noSystemNotes: true }),
);
