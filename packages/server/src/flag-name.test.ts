import { fileURLToPath } from 'node:url';
import type { InMemoryTrackerWriter } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { ChangesResponseSchema, SliceProofResponseSchema } from '@rangefinder-dev/core';
import { expect, test } from 'vitest';
import { createApp } from './app.js';

// C1: the flag's one name, from the approved plan or recorded by a person as a small note.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_TYPE = { 'content-type': 'application/json' };

function setup(options: { writes?: boolean; deploymentMeaning?: 'deployment' | 'release' } = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, release: true, operate: true, plan: true },
    release: {
      flagLevel: 'gradual',
      ...(options.deploymentMeaning ? { deploymentMeaning: options.deploymentMeaning } : {}),
    },
  });
  const deps: Deps = compose(config, {});
  if (options.writes === false) deps.trackerWriter = null;
  const app = createApp(deps, { logError: () => undefined, releasePack: { keptMs: 0 } });
  const post = (path: string, body: unknown, headers: Record<string, string> = JSON_TYPE) =>
    app.request(path, { method: 'POST', headers, body: JSON.stringify(body) });
  const proof = async (key: string) =>
    SliceProofResponseSchema.parse(await (await app.request(`/api/slices/${key}/proof`)).json());
  const writer = deps.trackerWriter as InMemoryTrackerWriter | null;
  const notes = (key: string) => (writer?.notes(key) ?? []).filter((note) => note.marker === 'flag-name');
  return { deps, app, post, proof, notes, writer };
}

test('a slice with no plan and no note has no flag name; a person records one as a small note, readable on the ticket, and the ladder then shows it', async () => {
  const { proof, post, notes } = setup();
  expect((await proof('QUOTE-3')).flag.name).toEqual({ name: null, from: null, pointedOut: [] });
  const res = await post('/api/slices/QUOTE-3/proof/flag-name', { name: 'quote.saved-quotes' });
  expect(res.status).toBe(200);
  const page = SliceProofResponseSchema.parse(await res.json());
  expect(page.flag.name).toEqual({ name: 'quote.saved-quotes', from: 'person', pointedOut: [] });
  const kept = notes('QUOTE-3');
  expect(kept).toHaveLength(1);
  expect((kept[0]?.text ?? '').split('\n')[0]).toBe(
    'The flag of QUOTE-3 is named quote.saved-quotes. Kept by Rangefinder: change it there, not here.',
  );
  // Recording another keeps the earlier one in the note.
  await post('/api/slices/QUOTE-3/proof/flag-name', { name: 'quote.save-a-quote' });
  expect(notes('QUOTE-3')[0]?.text).toContain('- quote.saved-quotes, until ');
});

test('what cannot be recorded is refused with nothing written: a blank name, a field for who, another site, writes off, and a note that cannot be read', async () => {
  const { post, notes, writer, proof } = setup();
  const refused = async (res: Response) => [res.status, ((await res.json()) as { error: string }).error];
  const PATH = '/api/slices/QUOTE-3/proof/flag-name';
  expect(await refused(await post(PATH, { name: '  ' }))).toEqual([400, 'bad_request']);
  expect(await refused(await post(PATH, { name: 'a.b', by: 'Someone' }))).toEqual([400, 'bad_request']);
  expect(
    await refused(await post(PATH, { name: 'a.b' }, { ...JSON_TYPE, 'sec-fetch-site': 'cross-site' })),
  ).toEqual([403, 'cross_site']);
  expect(notes('QUOTE-3')).toEqual([]);
  expect(await refused(await setup({ writes: false }).post(PATH, { name: 'a.b' }))).toEqual([
    409,
    'writes_off',
  ]);
  await writer?.upsertNote('QUOTE-3', {
    marker: 'flag-name',
    text: 'The flag.\nKept by Rangefinder. It reads the next line, so please leave it as it is.\n{"version":2,"sliceKey":"QUOTE-3","name":"x","newer":true}',
    actor: { id: 'x', name: 'X', email: 'x@example.test' },
  });
  const before = notes('QUOTE-3')[0]?.text;
  expect(await refused(await post(PATH, { name: 'a.b' }))).toEqual([409, 'note_unreadable']);
  expect(notes('QUOTE-3')[0]?.text).toBe(before);
  const page = await proof('QUOTE-3');
  expect(page.flag.name?.name).toBeNull();
  expect(page.notes.join(' ')).toMatch(
    /note of the flag’s name on the ticket that Rangefinder could not read/,
  );
});

test('the name is on the release page beside the slice and on the flag-step lines of what changed; with no name the lines are what they were', async () => {
  const { app, post } = setup();
  const release = async () =>
    (await (await app.request('/api/releases/rel-2026-11')).json()) as {
      hash: string;
      items: Array<{ key: string; flagName?: { name: string | null } }>;
    };
  const before = await release();
  expect(before.items.find((item) => item.key === 'QUOTE-3')?.flagName?.name).toBeNull();
  await post('/api/slices/QUOTE-3/proof/flag-name', { name: 'quote.saved-quotes' });
  const after = await release();
  expect(after.items.find((item) => item.key === 'QUOTE-3')?.flagName?.name).toBe('quote.saved-quotes');
  // A name is no part of the documents: the pack's hash is what it was.
  expect(after.hash).toBe(before.hash);
  const stepped = await post('/api/slices/QUOTE-3/proof/flag', {
    rung: 'off',
    audience: null,
    note: 'Deployed dark.',
    rehearsed: null,
    rehearsalNote: '',
    reason: null,
  });
  expect([stepped.status, stepped.status === 200 ? '' : await stepped.text()]).toEqual([200, '']);
  const changes = ChangesResponseSchema.parse(await (await app.request('/api/changes?window=24h')).json());
  const steps = changes.lines.filter((line) => line.kind === 'flag-step');
  expect(steps.find((line) => line.about?.includes('(QUOTE-3)'))?.what).toBe(
    'Flag quote.saved-quotes recorded as off',
  );
  expect(
    steps
      .filter((line) => !line.about?.includes('(QUOTE-3)'))
      .every((line) => /^Flag recorded as /.test(line.what)),
  ).toBe(true);
});

// C2: the move to Released is offered when the flag is recorded on for everyone. Never made.
test('with the flag recorded on for everyone and the slice not in Released, the slice\u2019s proof and the release\u2019s page offer the move; nothing is moved, and with the flag anywhere else nothing is offered', async () => {
  // Held against the slice's own flag, as it always was where a fix version still means a release.
  const { app, post, proof, deps } = setup({ deploymentMeaning: 'release' });
  const release = async () =>
    (await (await app.request('/api/releases/rel-2026-11')).json()) as {
      items: Array<{ key: string; offerReleased?: boolean }>;
    };
  const stageBefore = (await deps.tracker.getSlice('CLAIM-1'))?.stage;
  // A slice whose flag is on for a group is offered nothing.
  const claim = await proof('CLAIM-1');
  expect(claim.flag.steps.at(-1)?.rung).toBe('group');
  expect('offerReleased' in claim).toBe(false);
  expect((await release()).items.some((item) => 'offerReleased' in item)).toBe(false);
  // A slice of the release whose flag a person then records as on for everyone is offered the move there.
  const step = (rung: string) =>
    post('/api/slices/CLAIM-1/proof/flag', {
      rung,
      audience: null,
      note: 'On for everyone.',
      rehearsed: true,
      rehearsalNote: 'Turned off in pre-production.',
      reason: 'The pilot went well.',
      // A gate asks for a comment and never prevents: with it the step is recorded.
      comment: 'The expectation is in the pilot plan.',
      gates: ['expectation-before-on'],
    });
  const stepped = await step('everyone');
  expect([stepped.status, stepped.status === 200 ? '' : await stepped.text()]).toEqual([200, '']);
  expect(
    (await release()).items.filter((item) => item.offerReleased === true).map((item) => item.key),
  ).toEqual(['CLAIM-1']);
  expect((await proof('CLAIM-1')).offerReleased).toBe(true);
  // Offering moves nothing: the stage is what it was.
  expect((await deps.tracker.getSlice('CLAIM-1'))?.stage).toBe(stageBefore);
  expect(stageBefore).not.toBe('released');
});

// Fix pass: the sixth earlier name is not let go without saying so.
test('recording a seventh name says, in the answer, that the earliest of the earlier names is no longer kept', async () => {
  const { post } = setup();
  for (let n = 1; n <= 7; n += 1) {
    const res = await post('/api/slices/QUOTE-3/proof/flag-name', { name: `quote.name-${n}` });
    expect(res.status).toBe(200);
    const page = SliceProofResponseSchema.parse(await res.json());
    expect(
      page.notes.includes('The earliest of the earlier names of the flag is no longer kept.'),
      `${n}`,
    ).toBe(n === 7);
  }
});
