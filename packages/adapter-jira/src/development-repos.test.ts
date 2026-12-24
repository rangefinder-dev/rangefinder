import { expect, test } from 'vitest';
import { reposInDevelopment } from './jira-tracker.js';

// Which GitHub repos a dev-status reply names, wherever its urls sit.

test('pull request, branch and repository urls give owner/name, once each, with nothing else read', () => {
  const body = {
    detail: [
      {
        pullRequests: [
          { url: 'https://github.com/Acme/web/pull/12', author: { avatar: 'https://github.com/Acme/web/x' } },
          { url: 'https://github.com/acme/api/pull/3?x=1' },
        ],
        repositories: [
          {
            url: 'https://github.com/Acme/web',
            commits: [{ url: 'https://github.com/Acme/web/commit/abc' }],
          },
          { url: 'https://github.com/acme/tool.git' },
        ],
        branches: [{ url: 'https://github.com/acme/api/tree/feature' }],
        people: [{ url: 'https://github.com/someone' }],
        elsewhere: [{ url: 'https://gitlab.com/acme/other' }, { url: 'http://github.com/acme/plain' }],
      },
    ],
  };
  expect([...reposInDevelopment(body)].sort()).toEqual(['Acme/web', 'acme/api', 'acme/tool']);
});

test('anything that is not an object or list gives nothing, and a deep reply is not followed forever', () => {
  expect(reposInDevelopment(null)).toEqual([]);
  expect(reposInDevelopment('https://github.com/a/b')).toEqual([]);
  let deep: unknown = { url: 'https://github.com/deep/repo' };
  for (let i = 0; i < 10; i += 1) deep = { next: deep };
  expect(reposInDevelopment(deep)).toEqual([]);
});
