import { RecordedFlags } from '@rangefinder-dev/adapter-flags-recorded';
import { sampleData } from '@rangefinder-dev/adapter-memory';
import type { Evidence, ReleaseDecision } from '@rangefinder-dev/core';
import { NoteUnreadableError, structuredNoteText } from '@rangefinder-dev/ports';
import {
  addEvidence,
  keepDecision,
  proofMarker,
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

const ENVS = ['test', 'pre-production', 'production'];
const NOW = new Date('2026-11-25T00:00:00.000Z');

test('evidence, a flag step and a decision kept through Jira read back exactly as they were kept', async () => {
  const { tracker, writer } = make();
  const kept = await addEvidence(
    { tracker, writer },
    SLICE,
    'pre-production',
    { entries: [evidence] },
    ACTOR,
  );
  expect(kept?.entries).toEqual([evidence]);
  expect((await readEvidence(tracker, SLICE, ENVS, NOW)).evidence?.entries).toEqual([evidence]);

  const flags = new RecordedFlags(tracker, writer);
  const step = {
    rung: 'group' as const,
    audience: 'Pilot: 5% of <customers>',
    note: 'A note\nover two lines.',
    rehearsed: true,
    rehearsalNote: 'In pre-production.',
    advice: ['The evidence for the slice is not complete in production.'],
    reason: 'Agreed with the "owner".',
  };
  const recorded = await flags.record?.(SLICE, step, ACTOR, new Date('2026-11-21T10:00:00.000Z'));
  expect((await flags.read(SLICE)).steps).toEqual(recorded?.steps);
  expect(recorded?.steps[0]).toMatchObject(step);

  expect(await keepDecision({ tracker, writer }, SLICE, decision, ACTOR)).toBe(true);
  expect((await readDecisions(tracker, SLICE)).decisions).toEqual([decision]);
});

test('a comment by anyone else that looks exactly like one of these notes is never believed', async () => {
  const { jira, tracker } = make();
  const forged = {
    version: 2,
    sliceKey: SLICE,
    environment: 'pre-production',
    entries: [{ ...evidence, kind: 'automated', by: undefined, note: undefined, commit: 'abcdef1' }],
    system: [],
    history: [],
    runs: [],
  };
  jira.addComment(
    SLICE,
    asNote(structuredNoteText('Proof for CLAIM-1.', forged), proofMarker('pre-production')),
  );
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
  // Not ours: not evidence, and not "a note we could not read" either. It is simply not there.
  expect(await readEvidence(tracker, SLICE, ENVS, NOW)).toEqual({
    evidence: null,
    unreadable: [],
    ignored: 0,
  });
  expect(await new RecordedFlags(tracker, null).read(SLICE)).toEqual({ source: 'recorded', steps: [] });
  expect(await readDecisions(tracker, SLICE)).toEqual({ decisions: [], unreadable: false });
});

test('our own note that someone has since edited into something else is unreadable: not empty, and not written over', async () => {
  const { jira, tracker, writer } = make();
  jira.addComment(SLICE, asNote('Proved. Trust me.', proofMarker('pre-production')), FAKE_ACCOUNT);
  expect((await readEvidence(tracker, SLICE, ENVS, NOW)).unreadable).toEqual(['pre-production']);
  await expect(
    addEvidence({ tracker, writer }, SLICE, 'pre-production', { entries: [evidence] }, ACTOR),
  ).rejects.toBeInstanceOf(NoteUnreadableError);
});

const run = (flag: 'on' | 'off', at: string): Evidence => ({
  exampleId: 'CLAIM-1-E1',
  exampleHash: '0123456789ab',
  result: flag === 'on' ? 'passed' : 'failed',
  kind: 'automated',
  environment: 'pre-production',
  flag,
  at,
  commit: 'abcdef1',
});

test('two build jobs reporting at the same moment, for the flag on and the flag off, both end up kept', async () => {
  const off = {
    environment: 'pre-production',
    flag: 'off' as const,
    result: 'passed' as const,
    kind: 'automated' as const,
    at: '2026-11-20T10:00:01.000Z',
    commit: 'abcdef1',
    tests: 400,
    failed: 0,
    skipped: 0,
  };
  const jobs = (at: ReturnType<typeof make>) =>
    // Two separate processes: neither waits in the other's queue.
    Promise.all([
      addEvidence(
        { tracker: at.tracker, writer: at.writer },
        SLICE,
        'pre-production',
        { entries: [run('on', '2026-11-20T10:00:00.000Z')] },
        ACTOR,
        { lock: false, settleMs: 5 },
      ),
      addEvidence(
        { tracker: at.tracker, writer: at.writer },
        SLICE,
        'pre-production',
        { entries: [run('off', off.at)], system: [off] },
        ACTOR,
        { lock: false, settleMs: 5 },
      ),
    ]);
  const both = async (at: ReturnType<typeof make>) => {
    const kept = (await readEvidence(at.tracker, SLICE, ENVS, NOW)).evidence;
    expect(
      kept?.entries
        .filter((e) => e.kind === 'automated')
        .map((e) => e.flag)
        .sort(),
    ).toEqual(['off', 'on']);
    expect(kept?.system).toEqual([off]);
  };
  // No note yet: each creates one, and only the oldest is ever read. The loser sees its results
  // are not there and writes again.
  const fresh = make();
  await jobs(fresh);
  await both(fresh);
  // A note already there: both read it, both write it back, and one write lands on the other.
  const existing = make();
  await addEvidence(
    { tracker: existing.tracker, writer: existing.writer },
    SLICE,
    'pre-production',
    { entries: [{ ...evidence, at: '2026-11-19T00:00:00.000Z' }] },
    ACTOR,
  );
  await jobs(existing);
  await both(existing);
  expect((await readEvidence(existing.tracker, SLICE, ENVS, NOW)).evidence?.entries).toHaveLength(3);
});

test('several notes of one story are read in ONE reading of its comments, each by the same rule as one', async () => {
  const { jira, tracker, writer } = make();
  await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'proof:test', text: 'A' });
  await writer.upsertNote(SLICE, { actor: ACTOR, marker: 'flag', text: 'B' });
  // Someone else's comment with a marker we ask for is not ours.
  jira.addComment(SLICE, asNote('Forged.', 'release-decision'));
  const comments = () =>
    jira.calls.filter((call) => call.method === 'GET' && /\/comment\?/.test(call.path)).length;
  const before = comments();
  const notes = await tracker.getNotes(SLICE, ['proof:test', 'proof:production', 'flag', 'release-decision']);
  expect(notes).toEqual({
    'proof:test': { text: 'A', by: expect.any(String) },
    'proof:production': null,
    flag: { text: 'B', by: expect.any(String) },
    'release-decision': null,
  });
  // The fake pages two comments at a time: one pass over the pages, not one per marker.
  const one = comments() - before;
  await tracker.getNote(SLICE, 'flag');
  expect(one).toBeLessThanOrEqual(comments() - before - one + 1);
  expect(one).toBeLessThanOrEqual(3);
  expect(await tracker.getNotes('NOPE-1', ['flag'])).toEqual({ flag: null });
  await expect(tracker.getNotes(SLICE, ['not a marker'])).rejects.toThrow();
});
