import { fileURLToPath } from 'node:url';
import {
  InMemorySourceControl,
  InMemoryTracker,
  sampleData,
  sampleSourceControl,
} from '@rangefinder-dev/adapter-memory';
import {
  compose,
  type Deps,
  loadConfig,
  type RangefinderConfig,
  RangefinderConfigSchema,
} from '@rangefinder-dev/compose';
import { NoteSigningResponseSchema } from '@rangefinder-dev/core';
import { type NoteVerificationReport, PortUnavailableError, type Tracker } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';
import { type CheckParts, checkSection } from './check.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));

/** The same adapter with a `verifyNotes` added: a proxy, since the adapters keep private state a copy would lose. */
function withVerify(base: Tracker, verify: (key: string) => Promise<NoteVerificationReport | null>): Tracker {
  return new Proxy(base, {
    get(target, property) {
      if (property === 'verifyNotes') return verify;
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

const report: NoteVerificationReport = {
  on: 'CLAIM-2',
  personal: 2,
  notes: [
    { marker: 'plan', state: 'edited', at: '2026-11-23T09:05:00.000Z' },
    { marker: 'flag', state: 'signed', at: null },
    { marker: 'proof:production', state: 'before-signing', at: null },
    { marker: 'spec', state: 'key-unheld', at: null },
  ],
};

function app(verify?: (key: string) => Promise<NoteVerificationReport | null>) {
  const deps: Deps = compose(loadConfig(DEMO));
  const served: Deps = verify ? { ...deps, tracker: withVerify(deps.tracker, verify) } : deps;
  return createApp(served, { logError: () => undefined });
}

test('with signing off the route says so and nothing is drawn; /api/me does not mention it', async () => {
  const server = app();
  const res = await server.request('/api/slices/CLAIM-2/note-signing');
  expect(res.status).toBe(200);
  expect(NoteSigningResponseSchema.parse(await res.json())).toEqual({
    enabled: false,
    notes: [],
    personal: 0,
  });
  expect(await (await server.request('/api/me')).json()).not.toHaveProperty('noteSigning');
});

test('with signing on the route gives each note its state, by kind, and the count of a person\u2019s own comments', async () => {
  const asked: string[] = [];
  const server = app(async (key) => {
    asked.push(key);
    return report;
  });
  const body = NoteSigningResponseSchema.parse(
    await (await server.request('/api/slices/CLAIM-2/note-signing')).json(),
  );
  expect(body.enabled).toBe(true);
  expect(body.personal).toBe(2);
  expect(body.notes.map((note) => `${note.marker}:${note.state}`)).toEqual([
    'flag:signed',
    'plan:edited',
    'proof:production:before-signing',
    'spec:key-unheld',
  ]);
  expect(asked).toEqual(['CLAIM-2']);
  expect(await (await server.request('/api/me')).json()).toMatchObject({ noteSigning: true });
});

test('a slice that is not there is a 404, and a ticket the tracker cannot verify says signing is not in use', async () => {
  const server = app(async () => null);
  expect((await server.request('/api/slices/NOPE-1/note-signing')).status).toBe(404);
  expect(await (await server.request('/api/slices/CLAIM-2/note-signing')).json()).toEqual({
    enabled: false,
    notes: [],
    personal: 0,
  });
});

test('whatever the signatures say, the notes themselves are read exactly as before', async () => {
  const deps: Deps = compose(loadConfig(DEMO));
  const edited = withVerify(deps.tracker, async () => report);
  expect(await edited.getNote('CLAIM-2', 'plan')).toEqual(await deps.tracker.getNote('CLAIM-2', 'plan'));
});

// ---- the Setup check ----

const jira = {
  kind: 'jira',
  baseUrl: 'https://tenant-host.example',
  projectKey: 'CLAIM',
  auth: { emailEnv: 'JIRA_EMAIL', tokenEnv: 'JIRA_TOKEN' },
  statusMap: { 'In Dev': 'in-build' },
};
const config = (noteSigning?: Record<string, unknown>): RangefinderConfig =>
  RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true },
    tracker: { ...jira, ...(noteSigning ? { noteSigning } : {}) },
    identity: { kind: 'local', user: { id: 'u', name: 'Ada', email: 'ada@example.com' } },
  });
const parts = (given: RangefinderConfig, tracker: Tracker): CheckParts => ({
  config: given,
  configPath: '/etc/rangefinder/config.yaml',
  identity: () => Promise.resolve(null) as never,
  tracker: () => ({ tracker, trackerWriter: null }),
  sourceControl: () => new InMemorySourceControl(sampleSourceControl()),
  agent: () => null,
  notifier: () => null,
  documents: () => null,
});
const trackerLines = async (given: RangefinderConfig, tracker: Tracker) =>
  (await checkSection(parts(given, tracker), 'tracker')).lines.filter((line) => /sign/i.test(line));

test('the Setup check says nothing of signing where the file names no key', async () => {
  expect(await trackerLines(config(), new InMemoryTracker(sampleData()))).toEqual([]);
});

test('the Setup check says signing is off where a key is named and it is not on', async () => {
  const lines = await trackerLines(config({ keyEnv: 'NOTE_KEY' }), new InMemoryTracker(sampleData()));
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain('signing is off');
});

test('the Setup check names the keys held and tallies the signatures it read, and a failure is never a problem', async () => {
  const given = config({
    enabled: true,
    keyId: 'k2',
    keyEnv: 'NOTE_KEY',
    previous: [{ id: 'k1', keyEnv: 'OLD_KEY' }],
  });
  const tracker = withVerify(new InMemoryTracker(sampleData()), async (key) => ({ ...report, on: key }));
  const section = await checkSection(parts(given, tracker), 'tracker');
  const text = section.lines.join('\n');
  expect(text).toContain('Notes are signed with key k2; keys held for checking: k2, k1.');
  expect(text).toMatch(
    /Signatures read on \S+: 4 notes \(1 written by Rangefinder, 1 edited since, 1 written before signing was on, 1 signed with a key no longer held\)/,
  );
  expect(text).not.toContain('NOTE_KEY');

  const failing = withVerify(new InMemoryTracker(sampleData()), async () => {
    throw new PortUnavailableError('tracker', new Error('the tracker went away'));
  });
  const failed = await checkSection(parts(given, failing), 'tracker');
  expect(failed.lines.join('\n')).toContain(
    'could not be read just now; the notes themselves are unaffected',
  );
  expect(failed.problems.filter((problem) => /signature/i.test(problem.message))).toEqual([]);
});
