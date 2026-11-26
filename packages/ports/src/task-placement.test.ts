import { expect, test } from 'vitest';
import {
  placeTasks,
  platformRepoProblems,
  RepoPatternSchema,
  repoMatches,
  type StoryPlatforms,
  unplacedWords,
} from './task-placement.js';

const sample: StoryPlatforms = {
  stories: [
    { key: 'CLAIM-30', platform: 'ios' },
    { key: 'CLAIM-31', platform: 'android' },
    { key: 'CLAIM-32', platform: 'web' },
  ],
  repos: {
    ios: ['insurer/ios-app'],
    android: ['insurer/android-app'],
    web: ['insurer/web-app'],
    backend: ['insurer-services/*'],
  },
};

test('a pattern is owner/name or owner/*, and nothing else', () => {
  for (const good of ['insurer/ios-app', 'insurer/*', 'Insurer/Web.App']) {
    expect(RepoPatternSchema.safeParse(good).success).toBe(true);
  }
  for (const bad of [
    'insurer',
    '*/ios-app',
    'insurer/ios-*',
    'insurer/a/b',
    'insurer/..',
    'in surer/x',
    '',
  ]) {
    expect(RepoPatternSchema.safeParse(bad).success).toBe(false);
  }
});

test('a repo matches its own name or its owner’s star, whatever the letter case', () => {
  expect(repoMatches('insurer/ios-app', 'Insurer/iOS-App')).toBe(true);
  expect(repoMatches('insurer/*', 'insurer/anything')).toBe(true);
  expect(repoMatches('insurer/*', 'insurer-services/claims')).toBe(false);
  expect(repoMatches('insurer/ios-app', 'insurer/ios-app-2')).toBe(false);
  // A name that is no repo matches nothing, a star included.
  expect(repoMatches('insurer/*', 'insurer/a/b')).toBe(false);
});

test('each task goes under the one story whose platform has its repo', () => {
  const placed = placeTasks(sample, [
    { ref: 'T1', repo: 'insurer/ios-app' },
    { ref: 'T2', repo: 'insurer/android-app' },
  ]);
  expect(placed).toEqual([
    { ref: 'T1', repo: 'insurer/ios-app', under: 'CLAIM-30', platform: 'ios', why: null },
    { ref: 'T2', repo: 'insurer/android-app', under: 'CLAIM-31', platform: 'android', why: null },
  ]);
});

test('a task with no repo, with a repo no platform has, or whose platform has no story here is not placed, and it says which', () => {
  const placed = placeTasks(sample, [
    { ref: 'T1', repo: null },
    { ref: 'T2', repo: 'insurer/pricing-engine' },
    { ref: 'T3', repo: 'insurer-services/claims-service' },
  ]);
  expect(placed.map((one) => [one.ref, one.under, one.why, one.platform])).toEqual([
    ['T1', null, 'no_repo', null],
    ['T2', null, 'no_platform', null],
    ['T3', null, 'no_story', 'backend'],
  ]);
});

test('a repo that leads to more than one story is not placed: two platforms have it, or two stories are of its platform', () => {
  const twoPlatforms = placeTasks(
    { ...sample, repos: { ...sample.repos, web: ['insurer/web-app', 'insurer/ios-app'] } },
    [{ ref: 'T1', repo: 'insurer/ios-app' }],
  );
  expect(twoPlatforms[0]).toMatchObject({ under: null, why: 'several' });
  const twoStories = placeTasks(
    { ...sample, stories: [...sample.stories, { key: 'CLAIM-39', platform: 'ios' }] },
    [{ ref: 'T1', repo: 'insurer/ios-app' }],
  );
  expect(twoStories[0]).toMatchObject({ under: null, why: 'several', platform: 'ios' });
});

test('why a task was not placed is said in plain words, with no dash', () => {
  const words = (['no_repo', 'no_platform', 'no_story', 'several'] as const).map((why) =>
    unplacedWords({
      ref: 'T1',
      repo: why === 'no_repo' ? null : 'insurer/x',
      under: null,
      platform: 'ios',
      why,
    }),
  );
  expect(words[0]).toMatch(/names no repo/);
  expect(words[1]).toMatch(/no platform has the repo insurer\/x/);
  expect(words[2]).toMatch(/this slice has no ios story/);
  expect(words[3]).toMatch(/more than one story/);
  for (const one of words) expect(one).not.toMatch(/[–—]/);
});

test('the mapping’s problems: a platform with no repos, a pattern two platforms claim, a configured repo no platform has', () => {
  const found = platformRepoProblems(
    { ios: ['insurer/ios-app'], android: [], web: ['Insurer/*'], desktop: ['insurer/ios-app'] },
    ['insurer/ios-app', 'insurer-services/claims-service', 'insurer/web-app'],
  );
  expect(found.noRepos).toEqual(['android']);
  // The same pattern under two, and a star that covers another platform's repo.
  expect(found.twice).toEqual([
    { pattern: 'insurer/ios-app', platforms: ['ios', 'web'] },
    { pattern: 'insurer/ios-app', platforms: ['ios', 'desktop'] },
    { pattern: 'insurer/ios-app', platforms: ['web', 'desktop'] },
  ]);
  expect(found.unmatched).toEqual(['insurer-services/claims-service']);
});
