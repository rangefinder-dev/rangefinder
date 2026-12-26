import { sampleData } from '@rangefinder-dev/adapter-memory';
import { describe, expect, test } from 'vitest';
import { fakeJira, seedToIssues, singleProjectSeed } from './test-support/fake-jira.js';

/**
 * The fake stands in for Jira Cloud in every adapter test, so what it answers must stay in the shapes the
 * adapter's parsers are written against. These are the shapes of Jira Cloud's REST API v3 as its public
 * documentation describes them, written from memory and NOT checked against a live site. The port contract
 * (packages/testing) already runs against the fake for behaviour; this file guards the wire shapes.
 */

const headers = { authorization: `Basic ${btoa('a@example.com:tok')}`, 'content-type': 'application/json' };
const BASE = 'https://example.atlassian.net';
const jira = () => fakeJira(singleProjectSeed(sampleData()));

async function get(j: ReturnType<typeof jira>, path: string) {
  const res = await j.fetch(`${BASE}${path}`, { method: 'GET', headers });
  return { status: res.status, body: (await res.json()) as unknown };
}

describe('the fake answers in the documented shapes', () => {
  test('the field list is an array of {id, name, custom, schema.type}', async () => {
    const { status, body } = await get(jira(), '/rest/api/3/field');
    expect(status).toBe(200);
    expect(Array.isArray(body)).toBe(true);
    for (const field of body as Array<Record<string, unknown>>) {
      expect(typeof field.id).toBe('string');
      expect(typeof field.name).toBe('string');
      expect(typeof field.custom).toBe('boolean');
      expect(typeof (field.schema as { type?: unknown }).type).toBe('string');
      if (field.custom === true) expect(field.id).toMatch(/^customfield_\d+$/);
    }
  });

  test('an issue is {key, fields} and holds only the fields asked for', async () => {
    const j = jira();
    const key = seedToIssues(singleProjectSeed(sampleData()))[0]?.key as string;
    const { status, body } = await get(j, `/rest/api/3/issue/${key}?fields=summary`);
    expect(status).toBe(200);
    const issue = body as { key: string; fields: Record<string, unknown> };
    expect(typeof issue.key).toBe('string');
    expect(Object.keys(issue.fields)).toEqual(['summary']);
  });

  test('a missing issue is a 404 with errorMessages as a list of strings', async () => {
    const { status, body } = await get(jira(), '/rest/api/3/issue/NOPE-999');
    expect(status).toBe(404);
    const messages = (body as { errorMessages?: unknown }).errorMessages;
    expect(Array.isArray(messages)).toBe(true);
    for (const message of messages as unknown[]) expect(typeof message).toBe('string');
  });

  test('a failure set by a test comes back with the status asked for', async () => {
    const j = jira();
    j.failNext(429);
    const res = await j.fetch(`${BASE}/rest/api/3/field`, { method: 'GET', headers });
    expect(res.status).toBe(429);
  });

  test('a request the fake does not know is a loud failure, never a quiet empty answer', async () => {
    await expect(get(jira(), '/rest/api/3/nothing-like-this')).rejects.toThrow(/fake Jira/);
  });

  test('every request the adapter sends is recorded with its credential header only in the headers', async () => {
    const j = jira();
    await get(j, '/rest/api/3/field');
    expect(j.calls.length).toBeGreaterThan(0);
    expect(JSON.stringify(j.calls.map((c) => c.path))).not.toContain('tok');
  });
});
