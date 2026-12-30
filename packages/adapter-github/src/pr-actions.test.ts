import {
  type SeedPullRequest,
  type SourceControlSeed,
  sampleSourceControl,
} from '@rangefinder-dev/adapter-memory';
import { describe, expect, test } from 'vitest';
import { GitHubConfigSchema } from './config.js';
import { GitHubSourceControl } from './github-source-control.js';
import { type FakeGitHubOptions, fakeGitHub, PERSON_TOKEN, TOKEN } from './test-support/fake-github.js';

/**
 * Merging a pull request and leaving a commit status, against the stand-in for GitHub. The request
 * shapes are from memory of GitHub's REST API and have not been tried against a real GitHub.
 */
const REPO = 'insurer/claims-service';

function seedWith(change: (pr: SeedPullRequest) => void): SourceControlSeed {
  const seed = sampleSourceControl();
  const pr = seed.repos[0]?.pullRequests.find((p) => p.number === 42);
  if (!pr) throw new Error('no such pull request in the sample');
  change(pr);
  return seed;
}

function make(options: FakeGitHubOptions = {}, seed: SourceControlSeed = sampleSourceControl()) {
  const github = fakeGitHub(seed, options);
  const config = GitHubConfigSchema.parse({
    kind: 'github',
    tokenEnv: 'GITHUB_TOKEN',
    repos: seed.repos.map((r) => r.repo),
  });
  const sourceControl = new GitHubSourceControl(config, { token: TOKEN }, { fetch: github.fetch });
  const person = sourceControl.actingAs({ token: PERSON_TOKEN, login: 'ada-gh' });
  const head = seed.repos[0]?.pullRequests.find((p) => p.number === 42)?.headSha ?? '';
  return { github, sourceControl, person, head };
}

describe('merging as a person', () => {
  test('merges with the person’s own token, the head they saw, and the chosen method', async () => {
    const { github, person, head } = make();
    const result = await person.mergePullRequest?.(REPO, 42, { expectedHeadSha: head, method: 'squash' });
    expect(result).toEqual({ merged: true, sha: 'f'.repeat(40) });
    expect(github.merges).toEqual([
      {
        repo: REPO,
        number: 42,
        body: { sha: head, merge_method: 'squash' },
        authorization: `Bearer ${PERSON_TOKEN}`,
      },
    ]);
    // The deployment's own token was never used for the merge.
    expect(github.calls.filter((c) => c.method === 'PUT')).toHaveLength(1);
  });

  test('refuses before asking GitHub when the pull request is not open, is a draft, or has a new head', async () => {
    const closed = make(
      {},
      seedWith((pr) => {
        pr.state = 'closed';
      }),
    );
    expect(
      await closed.person.mergePullRequest?.(REPO, 42, { expectedHeadSha: closed.head, method: 'merge' }),
    ).toEqual({
      merged: false,
      reason: 'not_open',
    });
    const draft = make(
      {},
      seedWith((pr) => {
        pr.draft = true;
      }),
    );
    expect(
      await draft.person.mergePullRequest?.(REPO, 42, { expectedHeadSha: draft.head, method: 'merge' }),
    ).toEqual({
      merged: false,
      reason: 'draft',
    });
    const moved = make();
    expect(
      await moved.person.mergePullRequest?.(REPO, 42, { expectedHeadSha: 'c'.repeat(40), method: 'merge' }),
    ).toEqual({
      merged: false,
      reason: 'head_changed',
    });
    for (const one of [closed, draft, moved]) expect(one.github.merges).toEqual([]);
  });

  test('never asks GitHub to merge what GitHub itself calls blocked, behind, dirty or not yet known', async () => {
    for (const [state, reason] of [
      ['blocked', 'blocked'],
      ['behind', 'blocked'],
      ['dirty', 'blocked'],
      ['unknown', 'not_ready'],
    ] as const) {
      const one = make(
        {},
        seedWith((pr) => {
          pr.mergeableState = state;
        }),
      );
      expect(
        await one.person.mergePullRequest?.(REPO, 42, { expectedHeadSha: one.head, method: 'merge' }),
      ).toEqual({
        merged: false,
        reason,
      });
      expect(one.github.merges).toEqual([]);
    }
  });

  test('a failing check that is not required (unstable) does not stop a merge GitHub allows', async () => {
    const one = make(
      {},
      seedWith((pr) => {
        pr.mergeableState = 'unstable';
      }),
    );
    const result = await one.person.mergePullRequest?.(REPO, 42, {
      expectedHeadSha: one.head,
      method: 'merge',
    });
    expect(result?.merged).toBe(true);
  });

  test('the host’s refusals are words of ours: no rights, not mergeable, head moved, invalid', async () => {
    for (const [status, reason] of [
      [403, 'no_rights'],
      [404, 'no_rights'],
      [401, 'no_rights'],
      [405, 'blocked'],
      [409, 'head_changed'],
      [422, 'host_refused'],
    ] as const) {
      const one = make({ mergeAnswer: status });
      expect(
        await one.person.mergePullRequest?.(REPO, 42, { expectedHeadSha: one.head, method: 'merge' }),
      ).toEqual({
        merged: false,
        reason,
      });
    }
  });

  test('an outage is an outage, and the token is not in what is said', async () => {
    const one = make({ mergeAnswer: 502 });
    const error = await one.person
      .mergePullRequest?.(REPO, 42, { expectedHeadSha: one.head, method: 'merge' })
      .catch((e: unknown) => e);
    expect(String((error as Error).cause)).not.toContain(PERSON_TOKEN);
    expect(String(error)).not.toContain(PERSON_TOKEN);
  });

  test('a repo off the list, or a pull request that is not there, is null and asks nothing', async () => {
    const one = make();
    expect(
      await one.person.mergePullRequest?.('nobody/nothing', 42, {
        expectedHeadSha: one.head,
        method: 'merge',
      }),
    ).toBeNull();
    expect(
      await one.person.mergePullRequest?.(REPO, 9999, { expectedHeadSha: one.head, method: 'merge' }),
    ).toBeNull();
    expect(one.github.merges).toEqual([]);
  });

  test('a request that could never be valid is rejected, not sent', async () => {
    const one = make();
    await expect(
      one.person.mergePullRequest?.(REPO, 42, { expectedHeadSha: 'abc', method: 'merge' }),
    ).rejects.toThrow();
    await expect(
      one.person.mergePullRequest?.(REPO, 42, { expectedHeadSha: one.head, method: 'force' as 'merge' }),
    ).rejects.toThrow();
    expect(one.github.calls).toEqual([]);
  });
});

describe('leaving a commit status', () => {
  const status = {
    state: 'failure',
    context: 'rangefinder/review',
    description: 'One finding to settle.',
  } as const;

  test('is left with the deployment’s own credential, under the fixed context', async () => {
    const { github, sourceControl, head } = make();
    expect(await sourceControl.publishCommitStatus?.(REPO, head, status)).toBe(true);
    expect(github.statuses).toEqual([
      {
        repo: REPO,
        sha: head,
        body: { state: 'failure', context: 'rangefinder/review', description: 'One finding to settle.' },
        authorization: `Bearer ${TOKEN}`,
      },
    ]);
  });

  test('a refusal is false, a commit that is not there is null, and bad input is never sent', async () => {
    const refused = make({ statusAnswer: 403 });
    expect(await refused.sourceControl.publishCommitStatus?.(REPO, refused.head, status)).toBe(false);
    const gone = make();
    expect(await gone.sourceControl.publishCommitStatus?.(REPO, '9'.repeat(40), status)).toBeNull();
    expect(await gone.sourceControl.publishCommitStatus?.('nobody/nothing', gone.head, status)).toBeNull();
    const before = gone.github.calls.length;
    await expect(
      gone.sourceControl.publishCommitStatus?.(REPO, gone.head, { ...status, description: 'a\nb' }),
    ).rejects.toThrow();
    await expect(
      gone.sourceControl.publishCommitStatus?.(REPO, gone.head, { ...status, description: 'x'.repeat(141) }),
    ).rejects.toThrow();
    expect(gone.github.calls.length).toBe(before);
  });
});

describe('what this adapter never does', () => {
  test('it has no way to approve, request changes or force', async () => {
    const { github, person, head } = make();
    await person.mergePullRequest?.(REPO, 42, { expectedHeadSha: head, method: 'merge' });
    for (const call of github.calls) {
      expect(call.path).not.toMatch(/\/reviews/);
      expect(JSON.stringify(call.body ?? '')).not.toMatch(/APPROVE|REQUEST_CHANGES|force|bypass/i);
    }
  });
});
