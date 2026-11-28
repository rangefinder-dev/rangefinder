import { fileURLToPath } from 'node:url';
import type { InMemoryTrackerWriter } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  BoardIncidentsSchema,
  type Incident,
  IncidentPageSchema,
  LEFT_BEHIND_MARKER,
  type User,
} from '@rangefinder-dev/core';
import { PortUnavailableError, readStructuredNote } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { createApp } from './app.js';

// The incident page and the note of what an incident left behind (book chapter 13).

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_HEADERS = { 'content-type': 'application/json' };
const NOW = new Date('2026-11-23T09:00:00.000Z');

function setup(options: { writes?: boolean; operate?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: { ...base.modules, operate: options.operate !== false },
  });
  const deps: Deps = { ...compose(config, {}), clock: { now: () => NOW } };
  if (options.writes === false) deps.trackerWriter = null;
  deps.identity = {
    identify: async ({ headers }): Promise<User | null> => {
      const who = headers['x-test-user'] ?? 'ana';
      return { id: who, name: who === 'ana' ? 'Ana Lima' : `Person ${who}`, email: `${who}@example.test` };
    },
  };
  const app = createApp(deps, { logError: () => undefined });
  const get = async (key: string) => {
    const res = await app.request(`/api/incidents/${key}`);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const post = async (key: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await app.request(`/api/incidents/${key}/left-behind`, {
      method: 'POST',
      headers: { ...JSON_HEADERS, ...headers },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const writer = deps.trackerWriter as InMemoryTrackerWriter | null;
  return { app, deps, get, post, writer };
}

describe('the incident page', () => {
  test('shows the title, the stage, when it was opened and closed, the link out and what it left behind; nothing of a person but who recorded each thing', async () => {
    const { get, post } = setup();
    const open = IncidentPageSchema.parse((await get('OPS-1')).body);
    expect(open.incident).toMatchObject({
      key: 'OPS-1',
      title: 'Claims intake queue is backing up',
      stage: 'in-build',
      open: true,
      closedAt: null,
    });
    expect(open.incident.openedAt).toEqual(expect.any(String));
    expect(open.leftBehind).toEqual({ state: 'none', entries: [] });
    expect(open.canRecord).toBe(true);
    expect(open.asOf).toBe(NOW.toISOString());
    const done = await post('OPS-1', { kind: 'test', value: 'https://github.com/insurer/claims/pull/7' });
    expect(done.status).toBe(200);
    const page = IncidentPageSchema.parse(done.body);
    expect(page.leftBehind).toEqual({
      state: 'kept',
      entries: [
        {
          kind: 'test',
          value: 'https://github.com/insurer/claims/pull/7',
          by: 'Ana Lima',
          at: NOW.toISOString(),
        },
      ],
    });
    // An address of a person is never on the page.
    expect(JSON.stringify(done.body)).not.toMatch(/example\.test/);
    expect(IncidentPageSchema.parse((await get('OPS-1')).body).leftBehind).toEqual(page.leftBehind);
  });

  test('a key that is no incident is not found: a slice, a toil item, a defect, and one that is not there', async () => {
    const { get, post } = setup();
    for (const key of ['CLAIM-1', 'TOIL-1', 'OPS-999', 'not a key']) {
      expect((await get(encodeURIComponent(key))).status, key).toBe(404);
    }
    const refused = await post('CLAIM-1', { kind: 'alert', value: 'Queue depth' });
    expect([refused.status, refused.body.error]).toEqual([404, 'incident_not_found']);
  });

  test('with modules.operate off the page and the act are not there', async () => {
    const { get, post } = setup({ operate: false });
    expect((await get('OPS-1')).status).toBe(404);
    expect((await post('OPS-1', { kind: 'alert', value: 'A' })).status).toBe(404);
  });
});

describe('recording what an incident left behind', () => {
  test('is the signed-in person’s own act, kept in a note on the incident that reads in the tracker, and only added to', async () => {
    const { post, writer } = setup();
    await post('OPS-3', { kind: 'nothing', value: 'A one-off: the supplier was down.' });
    const second = await post('OPS-3', { kind: 'toil', value: 'toil-2' }, { 'x-test-user': 'ben' });
    expect(second.status).toBe(200);
    const notes = writer?.notes('OPS-3') ?? [];
    expect(notes).toHaveLength(1);
    expect(notes[0]?.marker).toBe(LEFT_BEHIND_MARKER);
    expect(notes[0]?.text.split('\n').slice(0, 3)).toEqual([
      'What incident OPS-3 left behind: 2 things recorded.',
      '- Nothing, because: A one-off: the supplier was down. (recorded by Ana Lima on 2026-11-23)',
      '- A toil item: TOIL-2 (recorded by Person ben on 2026-11-23)',
    ]);
    expect(readStructuredNote(notes[0]?.text ?? '')).toEqual({
      v: 1,
      incident: 'OPS-3',
      entries: [
        {
          kind: 'nothing',
          value: 'A one-off: the supplier was down.',
          by: 'Ana Lima',
          email: 'ana@example.test',
          at: NOW.toISOString(),
        },
        { kind: 'toil', value: 'TOIL-2', by: 'Person ben', email: 'ben@example.test', at: NOW.toISOString() },
      ],
    });
  });

  test.each([
    [{ kind: 'test', value: 'http://insecure.example/x' }, 400, 'left_behind_refused'],
    [{ kind: 'nothing', value: ' ⠀ ' }, 400, 'left_behind_refused'],
    [{ kind: 'party', value: 'x' }, 400, 'bad_request'],
    [{ kind: 'alert' }, 400, 'bad_request'],
  ])('refuses %j and writes nothing', async (body, status, error) => {
    const { post, writer } = setup();
    const refused = await post('OPS-1', body);
    expect([refused.status, refused.body.error]).toEqual([status, error]);
    expect(writer?.notes('OPS-1')).toEqual([]);
  });

  test('where writing to the tracker is off the page says so and nothing can be recorded', async () => {
    const { get, post } = setup({ writes: false });
    const page = IncidentPageSchema.parse((await get('OPS-1')).body);
    expect(page.canRecord).toBe(false);
    const refused = await post('OPS-1', { kind: 'alert', value: 'A' });
    expect([refused.status, refused.body.error]).toEqual([409, 'writes_off']);
  });

  test('a note that cannot be read (damaged, of a newer version, or of another incident) is never written over, and the page says it is there', async () => {
    for (const text of [
      'Typed over by hand',
      'A newer one.\n{"v":2,"incident":"OPS-2","entries":[]}',
      'Another.\n{"v":1,"incident":"OPS-9","entries":[]}',
    ]) {
      const { get, post, writer } = setup();
      await writer?.upsertItemNote('OPS-2', {
        marker: LEFT_BEHIND_MARKER,
        text,
        actor: { id: 'x', name: 'X', email: 'x@example.test' },
      });
      const page = IncidentPageSchema.parse((await get('OPS-2')).body);
      expect(page.leftBehind.state).toBe('unreadable');
      expect(page.notes.join(' ')).toMatch(/could not read.*never written over/);
      const refused = await post('OPS-2', { kind: 'alert', value: 'A' });
      expect([refused.status, refused.body.error]).toEqual([409, 'note_unreadable']);
      expect(writer?.notes('OPS-2')[0]?.text).toBe(text);
    }
  });

  test('two people recording at once both keep what they recorded', async () => {
    const { post, get } = setup();
    await Promise.all([
      post('OPS-1', { kind: 'alert', value: 'Queue depth' }),
      post('OPS-1', { kind: 'slice', value: 'CLAIM-2' }, { 'x-test-user': 'ben' }),
    ]);
    const page = IncidentPageSchema.parse((await get('OPS-1')).body);
    expect(page.leftBehind.entries.map((entry) => entry.kind).sort()).toEqual(['alert', 'slice']);
  });

  test('a request from a page of another site is refused before anything is read', async () => {
    const { app, writer } = setup();
    const res = await app.request('/api/incidents/OPS-1/left-behind', {
      method: 'POST',
      headers: { ...JSON_HEADERS, 'sec-fetch-site': 'cross-site' },
      body: JSON.stringify({ kind: 'alert', value: 'A' }),
    });
    expect(res.status).toBe(403);
    expect(writer?.notes('OPS-1')).toEqual([]);
  });
});

test('the sample with Operate on: the incident closed with something recorded holds a note of it, recorded after it closed; the other closed one holds none', async () => {
  const { get } = setup();
  const kept = IncidentPageSchema.parse((await get('OPS-2')).body);
  expect(kept.leftBehind.state).toBe('kept');
  expect(kept.leftBehind.entries.map((entry) => entry.kind)).toEqual(['test', 'alert']);
  expect(Date.parse(kept.leftBehind.entries[0]?.at ?? '')).toBeGreaterThan(
    Date.parse(kept.incident.closedAt ?? ''),
  );
  expect(IncidentPageSchema.parse((await get('OPS-3')).body).leftBehind.state).toBe('none');
  expect(IncidentPageSchema.parse((await get('OPS-1')).body).leftBehind.state).toBe('none');
});

describe('walk the board: incidents closed in the last 30 days that left nothing recorded', () => {
  const walk = async (app: ReturnType<typeof setup>['app'], team = '') => {
    const res = await app.request(`/api/board${team}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { incidents?: unknown };
    return body.incidents === undefined ? undefined : BoardIncidentsSchema.parse(body.incidents);
  };
  /** The sample's incidents replaced by these, closed on the days given before now. */
  const closedOn = (
    deps: ReturnType<typeof setup>['deps'],
    daysAgo: number[],
    team: string | null = 'claims',
  ) => {
    const made: Incident[] = daysAgo.map((days, at) => ({
      key: `OPS-${100 + at}`,
      title: `Incident ${100 + at}`,
      url: null,
      stage: 'closed',
      open: false,
      closedAt: new Date(Date.now() - days * 24 * 3600_000).toISOString(),
      owningTeam: team,
      updatedAt: null,
    }));
    const tracker = deps.tracker;
    const real = tracker.listIncidents?.bind(tracker);
    tracker.listIncidents = async (query) => {
      const read = (await real?.(query)) ?? { incidents: [], problems: [], notRead: 0 };
      return { ...read, incidents: made };
    };
    return made;
  };

  test('the sample: the one closed with nothing recorded is counted and listed, the one that left a test and an alert is not, and an open one never is; recording something takes it off', async () => {
    const { app, post } = setup();
    const before = await walk(app);
    expect(before?.listed.map((one) => one.key)).toEqual(['OPS-3']);
    expect(before).toMatchObject({ count: 1, more: 0, notLookedAt: 0, days: 30 });
    expect(before?.listed[0]).toMatchObject({
      title: 'Quote page timed out during the nightly import',
      unreadable: false,
    });
    await post('OPS-3', { kind: 'nothing', value: 'A one-off.' });
    expect((await walk(app))?.count).toBe(0);
  });

  test('oldest closed first; at most 10 are listed and the rest counted; at most 20 notes are read and how many were not looked at is said', async () => {
    const { app, deps } = setup();
    const made = closedOn(
      deps,
      Array.from({ length: 25 }, (_, at) => 1 + at),
    );
    let notes = 0;
    const real = deps.tracker.getItemNote?.bind(deps.tracker);
    deps.tracker.getItemNote = async (key, marker) => {
      notes += 1;
      return (await real?.(key, marker)) ?? null;
    };
    const said = await walk(app);
    expect(notes).toBe(20);
    // The oldest closed is the one closed 25 days ago: the last made.
    expect(said?.listed.map((one) => one.key)).toEqual(
      made
        .slice()
        .reverse()
        .slice(0, 10)
        .map((one) => one.key),
    );
    expect(said).toMatchObject({ count: 20, more: 10, notLookedAt: 5 });
  });

  test('a note that cannot be read is listed as that, never as nothing and never as something; a reading that fails says so and lists none', async () => {
    const { app, deps, writer } = setup();
    await writer?.upsertItemNote('OPS-3', {
      marker: LEFT_BEHIND_MARKER,
      text: 'Typed over.',
      actor: { id: 'x', name: 'X', email: 'x@example.test' },
    });
    const said = await walk(app);
    expect(said?.listed).toEqual([expect.objectContaining({ key: 'OPS-3', unreadable: true })]);
    deps.tracker.listIncidents = async () => {
      throw new PortUnavailableError('tracker', new Error('down'));
    };
    const failed = await walk(app);
    expect(failed).toMatchObject({ count: 0, listed: [] });
    expect(failed?.notes).toEqual([
      'The incidents could not be read, so those closed with nothing recorded are not listed.',
    ]);
  });

  test('a team\u2019s walk lists its own incidents and those with no team, and no other team\u2019s titles', async () => {
    const { app } = setup();
    // OPS-3 is the sales team's.
    expect((await walk(app, '?team=sales'))?.listed.map((one) => one.key)).toEqual(['OPS-3']);
    const claims = await walk(app, '?team=claims');
    expect(claims?.listed).toEqual([]);
    expect(JSON.stringify(claims)).not.toMatch(/Quote page timed out/);
  });

  test('with Operate off the walk says nothing of incidents, and reads none', async () => {
    const { app, deps } = setup({ operate: false });
    let read = 0;
    const real = deps.tracker.listIncidents?.bind(deps.tracker);
    deps.tracker.listIncidents = async (query) => {
      read += 1;
      return (await real?.(query)) ?? { incidents: [], problems: [], notRead: 0 };
    };
    expect(await walk(app)).toBeUndefined();
    expect(read).toBe(0);
  });
});

describe('a key recorded as left behind is checked against the tracker, with one read', () => {
  test.each([
    [{ kind: 'slice', value: 'ZZZ-999' }, /ZZZ-999 is not a slice Rangefinder can see here/],
    [{ kind: 'slice', value: 'TOIL-1' }, /TOIL-1 is not a slice Rangefinder can see here/],
    [{ kind: 'slice', value: 'CLAIM-11' }, /CLAIM-11 is not a slice Rangefinder can see here/],
    [{ kind: 'toil', value: 'CLAIM-1' }, /CLAIM-1 is not a toil item recognised here/],
    [{ kind: 'toil', value: 'OPS-3' }, /OPS-3 is not a toil item recognised here/],
    [{ kind: 'toil', value: 'ops-1' }, /cannot be what it left behind itself/],
    [{ kind: 'slice', value: 'OPS-1' }, /cannot be what it left behind itself/],
  ])('refuses %j, says why, and records nothing', async (body, why) => {
    const { post, writer } = setup();
    const refused = await post('OPS-1', body);
    expect([refused.status, refused.body.error]).toEqual([400, 'left_behind_refused']);
    expect(String(refused.body.reason)).toMatch(why);
    expect(String(refused.body.reason)).toMatch(/Nothing was recorded\.$/);
    expect(writer?.notes('OPS-1')).toEqual([]);
  });

  test('a slice, a spike and enabling work that are there are taken, and so is a toil item; each costs one read of that one item', async () => {
    const { post, deps } = setup();
    const asked: string[] = [];
    const tracker = deps.tracker;
    const slice = tracker.getSlice.bind(tracker);
    const toil = tracker.getToilItem?.bind(tracker);
    tracker.getSlice = async (key) => {
      asked.push(`slice ${key}`);
      return slice(key);
    };
    tracker.getToilItem = async (key) => {
      asked.push(`toil ${key}`);
      return (await toil?.(key)) ?? null;
    };
    expect((await post('OPS-1', { kind: 'slice', value: 'claim-2' })).status).toBe(200);
    expect((await post('OPS-1', { kind: 'toil', value: 'TOIL-1' })).status).toBe(200);
    // A link, a name and a reason are not keys: nothing is read for them.
    expect((await post('OPS-1', { kind: 'alert', value: 'Queue depth' })).status).toBe(200);
    expect(asked).toEqual(['slice CLAIM-2', 'toil TOIL-1']);
  });

  test('when the read fails it says the key could not be checked and records nothing; "nothing, because" can still be recorded', async () => {
    const { post, writer, deps } = setup();
    deps.tracker.getSlice = async () => {
      throw new PortUnavailableError('tracker', new Error('down'));
    };
    const refused = await post('OPS-1', { kind: 'slice', value: 'CLAIM-2' });
    expect([refused.status, refused.body.error]).toEqual([502, 'key_not_checked']);
    expect(refused.body.reason).toBe(
      'CLAIM-2 could not be checked just now: the tracker could not be read. Nothing was recorded. Try again, or record "nothing, because ..." with the reason.',
    );
    expect(writer?.notes('OPS-1')).toEqual([]);
    expect((await post('OPS-1', { kind: 'nothing', value: 'The tracker was down too.' })).status).toBe(200);
  });
});
