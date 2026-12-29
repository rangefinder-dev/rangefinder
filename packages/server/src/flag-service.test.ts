import { fileURLToPath } from 'node:url';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  ChangesResponseSchema,
  LearnResponseSchema,
  ReleasePackResponseSchema,
  SliceProofResponseSchema,
  type User,
} from '@rangefinder-dev/core';
import {
  type FlagService,
  type FlagServiceChange,
  type FlagServiceFlag,
  PortUnavailableError,
} from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

// What a flag service says of a flag, read BESIDE what people recorded, and never in place of it.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_TYPE = { 'content-type': 'application/json' };
const NOW = new Date('2026-11-28T09:00:00.000Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

/** A stand-in for the flag service: what it holds, and what it was asked. Nothing here can switch a flag. */
function standIn(flags: Record<string, FlagServiceFlag>, changes: Record<string, FlagServiceChange[]> = {}) {
  const asked: string[] = [];
  const service: FlagService & { down: boolean } = {
    name: 'LaunchDarkly',
    environment: 'production',
    down: false,
    read: async (key) => {
      asked.push(`read ${key}`);
      if (service.down) throw new PortUnavailableError('flag-service');
      return flags[key] ?? { existence: 'not-found', environments: [], removedAt: null };
    },
    history: async (key) => {
      asked.push(`history ${key}`);
      if (service.down) throw new PortUnavailableError('flag-service');
      return changes[key] ?? [];
    },
  };
  return { service, asked };
}

const there = (
  rung: 'off' | 'testers' | 'group' | 'everyone',
  audience: string | null = null,
): FlagServiceFlag => ({
  existence: 'there',
  removedAt: null,
  environments: [
    { key: 'test', on: true, rung: 'everyone', audience: null, changedAt: null },
    { key: 'production', on: rung !== 'off', rung, audience, changedAt: '2026-11-27T10:00:00.000Z' },
  ],
});

function setup(service: FlagService | null, options: { flagService?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true, operate: true, plan: true },
    release: { flagLevel: 'gradual' },
  });
  const deps: Deps = compose(config, {});
  deps.clock = { now: () => NOW };
  if (service && options.flagService !== false) deps.flagService = service;
  deps.identity = {
    identify: async (): Promise<User | null> => ({ id: 'ana', name: 'Ana Lima', email: 'ana@example.test' }),
  };
  const app = createApp(deps, { logError: () => undefined, releasePack: { keptMs: 0 } });
  const post = (path: string, body: unknown) =>
    app.request(path, { method: 'POST', headers: JSON_TYPE, body: JSON.stringify(body) });
  const proof = async (key: string) =>
    SliceProofResponseSchema.parse(await (await app.request(`/api/slices/${key}/proof`)).json());
  const name = (key: string, flag: string) => post(`/api/slices/${key}/proof/flag-name`, { name: flag });
  return { deps, app, post, proof, name };
}

test('with no flag service there is nothing of one on the page, and the ladder says as before that none is asked', async () => {
  const { proof } = setup(null);
  const page = await proof('CLAIM-3');
  expect(page.flag.service).toBeUndefined();
  expect(page.flag.source).toBe('recorded');
});

test('beside the record: what the service says is shown as read from there, a difference is advice, and the record is exactly as it was', async () => {
  const { service, asked } = standIn({ 'claims.photo': there('everyone') });
  const { proof, name } = setup(service);
  await name('CLAIM-3', 'claims.photo');
  const before = await proof('CLAIM-3');
  // The sample records the flag of CLAIM-3 as off: the service says everyone has it.
  expect(before.flag.steps.at(-1)?.rung).toBe('off');
  expect(before.flag.service).toMatchObject({
    service: 'LaunchDarkly',
    flagKey: 'claims.photo',
    status: 'read',
    existence: 'there',
    environment: 'production',
    rung: 'everyone',
    changedAt: '2026-11-27T10:00:00.000Z',
  });
  expect(before.flag.service?.advice[0]).toBe(
    'The ladder records the flag as off, and LaunchDarkly shows it as on for everyone in production. Whichever is behind is for its owner to put right: nothing is changed.',
  );
  // Asking again changes nothing in the record, and the record still says what a person said.
  const after = await proof('CLAIM-3');
  expect(after.flag.steps).toEqual(before.flag.steps);
  expect(after.flag.source).toBe('recorded');
  expect(after.flag.mismatch).toBe(before.flag.mismatch);
  expect(asked.every((one) => one.startsWith('read ') || one.startsWith('history '))).toBe(true);
});

test('where they agree nothing is pointed out; where nothing is recorded and the flag is on, the record is said to be behind', async () => {
  const { service } = standIn({
    'claims.photo': there('off'),
    'quote.saved': there('group', '25% of users'),
  });
  const { proof, name } = setup(service);
  await name('CLAIM-3', 'claims.photo');
  expect((await proof('CLAIM-3')).flag.service?.advice).toEqual([]);
  await name('CLAIM-2', 'quote.saved');
  const behind = (await proof('CLAIM-2')).flag.service;
  expect(behind).toMatchObject({ rung: 'group', audience: '25% of users' });
  expect(behind?.advice[0]).toContain('no step is recorded on this slice. The record is behind.');
});

test('with no name for the flag nothing is asked, and the service could not be asked is said without taking the page down', async () => {
  const { service, asked } = standIn({});
  const { proof, name } = setup(service);
  const unnamed = await proof('CLAIM-3');
  expect(unnamed.flag.service).toMatchObject({ status: 'no-name', flagKey: null, existence: null });
  expect(asked).toEqual([]);
  await name('CLAIM-3', 'claims.photo');
  service.down = true;
  const down = await proof('CLAIM-3');
  expect(down.flag.service).toMatchObject({ status: 'unavailable', advice: [] });
  expect(down.flag.steps.length).toBeGreaterThan(0);
  expect(down.notes.join(' ')).toContain('LaunchDarkly could not be asked');
  // Nothing of the failure's own words reaches the page.
  expect(JSON.stringify(down)).not.toContain('is unavailable');
});

test('a release page says what the service says of each slice’s flag, beside the record, and the hash is not changed by it', async () => {
  const { service } = standIn({ 'claims.photo': there('everyone') });
  const withService = setup(service);
  await withService.name('CLAIM-3', 'claims.photo');
  const without = setup(null);
  await without.name('CLAIM-3', 'claims.photo');
  const pack = async (app: { request: (path: string) => Response | Promise<Response> }) =>
    ReleasePackResponseSchema.parse(await (await app.request('/api/releases/rel-2026-11')).json());
  const a = await pack(withService.app);
  const b = await pack(without.app);
  expect(a.hash).toBe(b.hash);
  expect(a.documents).toEqual(b.documents);
  expect(b.items.some((one) => one.flagService !== undefined)).toBe(false);
  const shown = a.items.filter((one) => one.flagService !== undefined);
  expect(a.items.filter((one) => one.kind === 'slice').length).toBeGreaterThan(0);
  // Every slice of the release has an answer from the service, and the named one is read.
  expect(shown.length).toBe(a.items.filter((one) => one.kind === 'slice').length);
  expect(shown.map((one) => one.flagService?.status)).toContain(
    a.items.some((one) => one.key === 'CLAIM-3') ? 'read' : 'no-name',
  );
});

test('Operate lists the changes the service’s history holds for the flags slices name: a time, a kind, an environment, never who; and says what it cannot see', async () => {
  const { service } = standIn(
    {},
    {
      'claims.photo': [
        { at: hoursAgo(2), kind: 'switched', environment: 'production', direction: 'on' },
        { at: hoursAgo(5), kind: 'targeting', environment: 'test', direction: null },
        { at: hoursAgo(900), kind: 'created', environment: null, direction: null },
      ],
    },
  );
  const { app, name } = setup(service);
  await name('CLAIM-3', 'claims.photo');
  const changes = ChangesResponseSchema.parse(await (await app.request('/api/changes?window=3d')).json());
  const flagLines = changes.lines.filter((line) => line.kind === 'flag-change');
  expect(flagLines.map((line) => line.what)).toEqual([
    'Flag claims.photo was switched on in production (read from LaunchDarkly)',
    'Flag claims.photo had its targeting changed in test (read from LaunchDarkly)',
  ]);
  expect(flagLines[0]?.url).toBe('/slices/CLAIM-3');
  expect(changes.cannotSee[1]).toContain(
    'A flag switched in LaunchDarkly is listed only for a flag named on a slice here',
  );
  expect(JSON.stringify(changes)).not.toContain('Ana Lima');
});

test('Operate with the service down keeps every other kind of line, and says some flag changes may be missing', async () => {
  const { service } = standIn({}, {});
  const { app, name } = setup(service);
  await name('CLAIM-3', 'claims.photo');
  service.down = true;
  const changes = ChangesResponseSchema.parse(await (await app.request('/api/changes?window=7d')).json());
  expect(changes.lines.some((line) => line.kind === 'flag-change')).toBe(false);
  expect(changes.notes.join(' ')).toMatch(/LaunchDarkly could not be asked about \d+ of \d+ flags/);
  expect(changes.lines.length).toBeGreaterThan(0);
});

test('Operate without a flag service says what it always said: a flag switched in a flag service is not seen', async () => {
  const { app } = setup(null);
  const changes = ChangesResponseSchema.parse(await (await app.request('/api/changes?window=3d')).json());
  expect(changes.cannotSee[1]).toContain('a feature flag switched in a flag service');
  expect(changes.lines.some((line) => line.kind === 'flag-change')).toBe(false);
});

test('Learn: once a decision is recorded, the prompt says whether the service still has the flag, or when it was removed, beside the record', async () => {
  const { service } = standIn({
    'claims.photo': { existence: 'removed', environments: [], removedAt: '2026-11-26T08:00:00.000Z' },
  });
  const { post, name } = setup(service);
  await name('CLAIM-3', 'claims.photo');
  const decided = await post('/api/slices/CLAIM-3/learn/decision', {
    decision: 'continue',
    why: 'It did what we expected.',
    seen: [],
  });
  const page = LearnResponseSchema.parse(await decided.json());
  // The record is still what a person recorded: off.
  expect(page.flagRemoval).toMatchObject({ rung: 'off', rungFrom: 'recorded' });
  expect(page.flagRemoval?.service).toMatchObject({
    existence: 'removed',
    changedAt: '2026-11-26T08:00:00.000Z',
  });
});

test('Learn: with no step recorded, the prompt rests on the service’s reading while it has the flag, and says so; with the flag not there it stays away', async () => {
  const { service } = standIn({ 'quote.saved': there('everyone') });
  const { post, name, app } = setup(service);
  await name('CLAIM-2', 'quote.saved');
  await post('/api/slices/CLAIM-2/learn/decision', { decision: 'continue', why: 'Fine.', seen: [] });
  const page = LearnResponseSchema.parse(await (await app.request('/api/slices/CLAIM-2/learn')).json());
  expect(page.flagRemoval).toMatchObject({ rung: 'everyone', rungFrom: 'service' });
  expect(page.flagRemoval?.service?.existence).toBe('there');
  const gone = standIn({});
  const other = setup(gone.service);
  await other.name('CLAIM-2', 'quote.saved');
  await other.post('/api/slices/CLAIM-2/learn/decision', { decision: 'continue', why: 'Fine.', seen: [] });
  const none = LearnResponseSchema.parse(await (await other.app.request('/api/slices/CLAIM-2/learn')).json());
  expect(none.flagRemoval).toBeNull();
});
