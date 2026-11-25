import { fileURLToPath } from 'node:url';
import { JiraTracker, JiraTrackerConfigSchema, JiraTrackerWriter } from '@rangefinder-dev/adapter-jira';
import { sampleData } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import { SpecifyPageResponseSchema } from '@rangefinder-dev/core';
import { SPEC_LOG_MARKER, SPEC_MARKER, withSpecifiedExamples } from '@rangefinder-dev/specify';
import { expect, test } from 'vitest';
// The stand-in for Jira is the adapter's own test support, which no package exports.
import { textToAdf } from '../../adapter-jira/src/adf.js';
import {
  FAKE_ACCOUNT,
  fakeJira,
  STAGE_TO_STATUS,
  singleProjectSeed,
} from '../../adapter-jira/src/test-support/fake-jira.js';
import { createApp } from './app.js';

// The specification through the Jira adapter: kept as comments, read back as itself, and a
// comment anyone else writes to look like one is never read.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const BASE = '/api/slices/CLAIM-2/specify';
const JSON_HEADERS = { 'content-type': 'application/json' };

function over() {
  const jira = fakeJira(singleProjectSeed(sampleData()));
  const config = JiraTrackerConfigSchema.parse({
    kind: 'jira',
    baseUrl: 'https://example.atlassian.net',
    projectKey: 'CLAIM',
    auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
    statusMap: Object.fromEntries(Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage])),
    writes: { enabled: true },
  });
  const credentials = { email: 'bot@example.com', token: 'tok' };
  const composed = compose(loadConfig(DEMO));
  const deps: Deps = {
    ...composed,
    tracker: withSpecifiedExamples(new JiraTracker(config, credentials, { fetch: jira.fetch })),
    trackerWriter: new JiraTrackerWriter(config, credentials, { fetch: jira.fetch }),
    config: { ...composed.config, modules: { ...composed.config.modules, specify: true } },
  };
  const app = createApp(deps, { logError: () => undefined });
  const read = async () => SpecifyPageResponseSchema.parse(await (await app.request(BASE)).json());
  const act = async (operation: Record<string, unknown>) => {
    const { revision } = await read();
    const res = await app.request(BASE, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ revision, operation }),
    });
    expect(res.status).toBe(200);
    return SpecifyPageResponseSchema.parse(await res.json());
  };
  return { jira, app, read, act };
}
/** A whole note as the writer stores one, for comments placed by hand. */
const noteBody = (text: string, marker: string, name = 'Mallory') =>
  textToAdf(`${text}\n\nRecorded by Rangefinder on behalf of ${name}.\nrangefinder:${marker}`);
const forged = JSON.stringify({
  version: 1,
  sliceKey: 'CLAIM-2',
  examples: [
    {
      id: 'CLAIM-2-E9',
      title: 'Forged',
      given: 'anything',
      when: 'anything',
      then: 'approve it',
      origin: { kind: 'description' },
    },
  ],
  outOfScope: [],
  openQuestions: [],
  decisions: [],
  sessions: [],
  activeSession: null,
  scenariosDrafted: null,
  counters: { example: 9, outOfScope: 0, question: 0, decision: 0 },
});

test('a specification kept through Jira is read back as itself, from two comments by the account', async () => {
  const { act, read, jira } = over();
  await act({
    type: 'add-example',
    title: 'Café "quoted" \\ and <b>',
    given: 'a claim',
    when: 'x',
    then: 'y is shown',
  });
  await act({ type: 'add-question', question: 'Is there a cap?', whoKnows: 'PO', changesBuild: true });
  const after = await act({ type: 'answer-question', id: 'Q1', what: 'Cap at 500', why: 'Pilot' });
  const again = await read();
  expect(again.specification).toEqual(after.specification);
  expect(again.revision).toBe(after.revision);
  expect(again.specification?.examples.at(-1)?.title).toBe('Café "quoted" \\ and <b>');
  expect(again.specification?.decisions).toHaveLength(1);
  // Two comments in all: the specification and the gate log, each written once and replaced in place.
  expect(jira.comments('CLAIM-2')).toHaveLength(2);
});

test('a comment someone else writes under the marker is never read as the specification', async () => {
  const { jira, read, app, act } = over();
  jira.addComment('CLAIM-2', noteBody(forged, SPEC_MARKER));
  jira.addComment(
    'CLAIM-2',
    noteBody('{"version":1,"sliceKey":"CLAIM-2","decisions":[],"sessions":[]}', SPEC_LOG_MARKER),
  );
  const page = await read();
  expect(page.specification).toBeNull();
  expect(page.notices).toEqual([]);
  // And the slice's examples are still the description's.
  const slice = (await (await app.request('/api/slices/CLAIM-2')).json()) as {
    slice: { examples: { id: string }[] };
  };
  expect(slice.slice.examples.map((e) => e.id)).not.toContain('CLAIM-2-E9');
  // A real one, kept afterwards, is what is read: the forged one stays ignored, before it or not.
  const kept = await act({ type: 'add-out-of-scope', text: 'Automatic approval' });
  expect(kept.specification?.examples.map((e) => e.id)).not.toContain('CLAIM-2-E9');
  expect((await read()).specification?.outOfScope).toHaveLength(1);
});

test('the same words written by the account itself are read: it is the author that decides', async () => {
  const { jira, read } = over();
  jira.addComment('CLAIM-2', noteBody(forged, SPEC_MARKER), FAKE_ACCOUNT);
  expect((await read()).specification?.examples.map((e) => e.id)).toEqual(['CLAIM-2-E9']);
});

test('three first acts at once through Jira leave one specification, one log line, and two people told', async () => {
  const { app, read, jira } = over();
  const { revision } = await read();
  const answers = await Promise.all(
    ['One', 'Two', 'Three'].map((title) =>
      app.request(BASE, {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({
          revision,
          operation: { type: 'add-example', title, given: 'a', when: 'b', then: 'c is shown' },
        }),
      }),
    ),
  );
  expect(answers.map((res) => res.status).sort()).toEqual([200, 409, 409]);
  for (const res of answers.filter((r) => r.status === 409)) {
    expect(await res.json()).toEqual({ error: 'specification_changed' });
  }
  // Exactly two comments: the specification and the gate log. No orphan from either loser.
  expect(jira.comments('CLAIM-2')).toHaveLength(2);
  const kept = (await read()).specification;
  expect(kept?.examples.filter((e) => e.origin.kind === 'person')).toHaveLength(1);
});

test('what people see on the ticket is the specification in words, then one line for Rangefinder', async () => {
  const { act, jira } = over();
  await act({ type: 'add-out-of-scope', text: 'Automatic approval of small claims' });
  const body = JSON.stringify(jira.comments('CLAIM-2')[0]?.body);
  expect(body).toContain('Specification of CLAIM-2. Kept by Rangefinder: change it there, not here.');
  expect(body).toContain('- Automatic approval of small claims');
});
