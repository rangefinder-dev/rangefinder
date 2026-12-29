import { describe, expect, test } from 'vitest';
import {
  DEFAULT_STATUS_MAP,
  JiraServerConfigError,
  JiraServerConfigSchema,
  readJiraServerCredentials,
} from './config.js';

const base = {
  kind: 'jira-server',
  baseUrl: 'https://jira.example',
  projectKey: 'CLAIM',
  tokenEnv: 'JS_TOKEN',
};

describe('the Jira Server config', () => {
  test('a minimal config takes the defaults', () => {
    const c = JiraServerConfigSchema.parse(base);
    expect(c.issueTypes).toEqual({ feature: 'Epic', slice: 'Story', task: 'Sub-task' });
    expect(c.statusMap).toEqual(DEFAULT_STATUS_MAP);
    expect(c.epicLinkField).toBeNull();
    expect(c.rankField).toBeNull();
    expect(c.blocksLinkType).toBe('Blocks');
    expect(c.writes.enabled).toBe(false);
  });

  test('takes a context path and drops a trailing slash', () => {
    expect(JiraServerConfigSchema.parse({ ...base, baseUrl: 'https://jira.example/jira/' }).baseUrl).toBe(
      'https://jira.example/jira',
    );
  });

  test.each([
    'http://jira.example',
    'jira.example',
    'https://user:pw@jira.example',
    'https://jira.example/?a=1',
    'https://jira.example/a b',
    'https://jira.example/a/../b%2f',
  ])('refuses the address %j', (baseUrl) => {
    expect(JiraServerConfigSchema.safeParse({ ...base, baseUrl }).success).toBe(false);
  });

  test('the token is the name of a variable: a secret pasted there is refused', () => {
    expect(JiraServerConfigSchema.safeParse({ ...base, tokenEnv: 'abc def/ghi=' }).success).toBe(false);
  });

  test.each(['claim', 'C', 'CLAIM-1', 'CL AIM'])('refuses the project key %j', (projectKey) => {
    expect(JiraServerConfigSchema.safeParse({ ...base, projectKey }).success).toBe(false);
  });

  test('field ids must look like field ids', () => {
    expect(JiraServerConfigSchema.safeParse({ ...base, epicLinkField: 'customfield_10014' }).success).toBe(
      true,
    );
    expect(JiraServerConfigSchema.safeParse({ ...base, epicLinkField: 'a b' }).success).toBe(false);
    expect(JiraServerConfigSchema.safeParse({ ...base, rankField: 'x";drop' }).success).toBe(false);
  });

  test('a status map must name stages, once each ignoring case', () => {
    expect(JiraServerConfigSchema.safeParse({ ...base, statusMap: { Done: 'released' } }).success).toBe(true);
    expect(JiraServerConfigSchema.safeParse({ ...base, statusMap: { Done: 'finished' } }).success).toBe(
      false,
    );
    expect(JiraServerConfigSchema.safeParse({ ...base, statusMap: {} }).success).toBe(false);
    expect(
      JiraServerConfigSchema.safeParse({ ...base, statusMap: { Done: 'released', done: 'closed' } }).success,
    ).toBe(false);
  });

  test('unknown settings and the Jira Cloud only moves and authoring are refused', () => {
    expect(JiraServerConfigSchema.safeParse({ ...base, sprint: 1 }).success).toBe(false);
    expect(JiraServerConfigSchema.safeParse({ ...base, moves: { enabled: true } }).success).toBe(false);
    expect(JiraServerConfigSchema.safeParse({ ...base, authoring: { enabled: true } }).success).toBe(false);
  });

  test('the token is read from the environment, and a missing one names only the variable', () => {
    const c = JiraServerConfigSchema.parse(base);
    expect(readJiraServerCredentials(c, { JS_TOKEN: 'the-secret' })).toEqual({ token: 'the-secret' });
    expect(() => readJiraServerCredentials(c, {})).toThrow(JiraServerConfigError);
    expect(() => readJiraServerCredentials(c, {})).toThrow(/JS_TOKEN/);
  });
});
