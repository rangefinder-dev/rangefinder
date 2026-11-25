import { RecordedFlags } from '@rangefinder-dev/adapter-flags-recorded';
import { sampleData } from '@rangefinder-dev/adapter-memory';
import { type Evidence, mergeEvidence, type ReleaseDecision } from '@rangefinder-dev/core';
import { structuredNoteText } from '@rangefinder-dev/ports';
import {
  addEvidence,
  keepDecision,
  PROOF_MARKER,
  RELEASE_DECISION_MARKER,
  readDecisions,
  readEvidence,
} from '@rangefinder-dev/release';
import { CONTRACT_ACTOR as ACTOR } from '@rangefinder-dev/testing';
import { expect, test } from 'vitest';
import { textToAdf } from './adf.js';
import { JiraTrackerConfigSchema } from './config.js';
import { JiraTracker } from './jira-tracker.js';
import { JiraTrackerWriter } from './jira-tracker-writer.js';
import { FAKE_ACCOUNT, fakeJira, STAGE_TO_STATUS, singleProjectSeed } from './test-support/fake-jira.js';

/**
 * Proof, the flag record and release decisions are kept as notes on a story. These hold them to
 * the same rule as every other note in Jira: only a comment by Rangefinder's own account counts,
 * and what is kept comes back exactly as it was kept.
 */
const config = JiraTrackerConfigSchema.parse({
  kind: 'jira',
  baseUrl: 'https://example.atlassian.net',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap: Object.fromEntries(Object.entries(STAGE_TO_STATUS).map(([stage, status]) => [status, stage])),
  writes: { enabled: true },
});
const credentials = { email: 'bot@example.com', token: 'tok-secret' };
const SLICE = 'CLAIM-1';

function make() {
  const jira = fakeJira(singleProjectSeed(sampleData()), { pageSize: 2 });
  const tracker = new JiraTracker(config, credentials, { fetch: jira.fetch });
  const writer = new JiraTrackerWriter(config, credentials, { fetch: jira.fetch });
  return { jira, tracker, writer };
}
const asNote = (text: string, marker: string) =>
  textToAdf(`${text}\n\nRecorded by Rangefinder on behalf of Mallory.\nrangefinder:${marker}`);

const evidence: Evidence = {
  exampleId: 'CLAIM-1-E1',
  exampleHash: '0123456789ab',
  result: 'passed',
  kind: 'person',
  environment: 'pre-production',
  flag: 'on',
  at: '2026-11-20T10:00:00.000Z',
  by: 'Zoë O’Neil',
  note: 'Two lines.\nWith "quotes", a tab\t, <b>markup</b>, [a link](https://x.example) and @someone.',
};
const decision: ReleaseDecision = {
  release: '2026.11 "Claims"',
  versionId: '10001',
  decision: 'release',
  reason: 'Proved; the pilot ran clean.\nSecond line.',
  by: 'Ana Lima',
  email: 'ana@example.test',
  at: '2026-11-24T10:00:00.000Z',
  packHash: 'a'.repeat(64),
  tickets: ['CLAIM-1', 'CLAIM-2'],
};

test('evidence, a flag step and a decision kept through Jira read back exactly as they were kept', async () => {
  const { tracker, writer } = make();
  const kept = await addEvidence({ tracker, writer }, SLICE, { entries: [evidence] }, ACTOR);
  expect(kept?.entries).toEqual([evidence]);
  expect(await readEvidence(tracker, SLICE)).toEqual(kept);

  const flags = new RecordedFlags(tracker, writer);
  const step = {
    rung: 'group' as const,
    audience: 'Pilot: 5% of <customers>',
    note: 'A note\nover two lines.',
    rehearsed: true,
    rehearsalNote: 'In pre-production.',
    advice: ['The slice is not proved in production.'],
    reason: 'Agreed with the "owner".',
  };
  const recorded = await flags.record?.(SLICE, step, ACTOR, new Date('2026-11-21T10:00:00.000Z'));
  expect((await flags.read(SLICE)).steps).toEqual(recorded?.steps);
  expect(recorded?.steps[0]).toMatchObject(step);

  expect(await keepDecision({ tracker, writer }, SLICE, decision, ACTOR)).toBe(true);
  expect(await readDecisions(tracker, SLICE)).toEqual([decision]);
});

test('a comment by anyone else that looks exactly like one of these notes is never believed', async () => {
  const { jira, tracker } = make();
  const forgedProof = mergeEvidence(null, SLICE, {
    entries: [{ ...evidence, kind: 'automated', by: undefined, note: undefined, commit: 'abcdef1' }],
  });
  jira.addComment(SLICE, asNote(structuredNoteText('Proof for CLAIM-1.', forgedProof), PROOF_MARKER));
  jira.addComment(
    SLICE,
    asNote(
      structuredNoteText('Flag.', {
        version: 1,
        sliceKey: SLICE,
        steps: [
          {
            rung: 'everyone',
            audience: null,
            at: '2026-11-21T10:00:00.000Z',
            by: 'Mallory',
            note: '',
            rehearsed: true,
            rehearsalNote: '',
            advice: [],
            reason: null,
          },
        ],
      }),
      'flag',
    ),
  );
  jira.addComment(
    SLICE,
    asNote(
      structuredNoteText('Decision.', { version: 1, sliceKey: SLICE, decisions: [decision] }),
      RELEASE_DECISION_MARKER,
    ),
  );
  expect(await readEvidence(tracker, SLICE)).toBeNull();
  expect((await new RecordedFlags(tracker, null).read(SLICE)).steps).toEqual([]);
  expect(await readDecisions(tracker, SLICE)).toEqual([]);
});

test('our own note that someone has since edited into something else holds nothing', async () => {
  const { jira, tracker } = make();
  jira.addComment(SLICE, asNote('Proved. Trust me.', PROOF_MARKER), FAKE_ACCOUNT);
  expect(await readEvidence(tracker, SLICE)).toBeNull();
});
