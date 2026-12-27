import type { SourceControlSeed } from '@rangefinder-dev/adapter-memory';
import { sourceControlContract } from '@rangefinder-dev/testing';
import { BitbucketSourceControl } from './bitbucket-source-control.js';
import { BitbucketConfigSchema } from './config.js';
import { type FakeBitbucketOptions, fakeBitbucket, TOKEN } from './test-support/fake-bitbucket.js';

/**
 * The same contract GitHub, GitLab and the in-memory adapter are held to, through Bitbucket Cloud's
 * API shape.
 */
async function make(seed: SourceControlSeed, options: FakeBitbucketOptions) {
  const bitbucket = fakeBitbucket(seed, options);
  const config = BitbucketConfigSchema.parse({
    kind: 'bitbucket',
    baseUrl: 'https://bitbucket.example/2.0',
    tokenEnv: 'BITBUCKET_TOKEN',
    repos: seed.repos.map((r) => r.repo),
  });
  const sourceControl = new BitbucketSourceControl(config, { token: TOKEN }, { fetch: bitbucket.fetch });
  // Bitbucket has no review that is sent as one thing: each successful publish is one review of comments.
  // Anything the fake saw that approves, declines or merges is added, so the contract would catch it.
  let published = 0;
  const publishReview = sourceControl.publishReview.bind(sourceControl);
  sourceControl.publishReview = async (repo, number, input) => {
    const result = await publishReview(repo, number, input);
    if (result && result.posted > 0) published += 1;
    return result;
  };
  return {
    sourceControl,
    reviewEvents: () => [...Array.from({ length: published }, () => 'COMMENT'), ...bitbucket.forbidden],
    // Bitbucket's commits name an author but this adapter keeps no account for them.
    commitLogins: false,
  };
}

// With paging forced on every list (pages given as addresses), short commit ids, and a deleted comment among the comments.
sourceControlContract('BitbucketSourceControl (fake Bitbucket, page size 2)', (seed) =>
  make(seed, { pageSize: 2 }),
);

// With Bitbucket's page size at a hundred, whole commit ids, and a missing directory answered with an empty list.
sourceControlContract(
  'BitbucketSourceControl (fake Bitbucket, one page, whole commit ids, empty list for a missing directory)',
  (seed) =>
    make(seed, { pageSize: 100, fullHashes: true, emptyForMissingTree: true, noDeletedComments: true }),
);
