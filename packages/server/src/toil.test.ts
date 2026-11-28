import { fileURLToPath } from 'node:url';
import type { InMemoryTrackerWriter } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import {
  ReportResponseSchema,
  reportMarkdown,
  TOIL_OCCURRENCES_MARKER,
  type ToilItem,
  ToilOccurrencesNoteSchema,
  ToilPageSchema,
  type User,
} from '@rangefinder-dev/core';
import { PortUnavailableError, readStructuredNote } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { createApp } from './app.js';

// The toil list (book chapter 13): occurrences that grow, kept in a note on the toil item.

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_HEADERS = { 'content-type': 'application/json' };

function setup(options: { writes?: boolean; operate?: boolean; reporting?: boolean; now?: Date } = {}) {
  const base = loadConfig(DEMO);
  const config = RangefinderConfigSchema.parse({
    ...base,
    modules: {
      ...base.modules,
      operate: options.operate !== false,
      ...(options.reporting ? { reporting: true } : {}),
    },
  });
  // The sample is dated from the day it is made: the server's clock is that day too.
  const now = options.now ?? new Date();
  const deps: Deps = { ...compose(config, {}), clock: { now: () => now } };
  if (options.writes === false) deps.trackerWriter = null;
  deps.identity = {
    identify: async ({ headers }): Promise<User | null> => {
      const who = headers['x-test-user'] ?? 'ana';
      return { id: who, name: who === 'ana' ? 'Ana Lima' : `Person ${who}`, email: `${who}@example.test` };
    },
  };
  const app = createApp(deps, { logError: () => undefined, reporting: { now: () => now.getTime() } });
  const page = async (query = '') => {
    const res = await app.request(`/api/toil${query}`);
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const again = async (key: string, body: unknown = {}, headers: Record<string, string> = {}) => {
    const res = await app.request(`/api/toil/${key}/occurrences`, {
      method: 'POST',
      headers: { ...JSON_HEADERS, ...headers },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const writer = deps.trackerWriter as InMemoryTrackerWriter | null;
  return { app, deps, page, again, writer, now };
}

describe('the Toil page', () => {
  test('the sample: two toil items by how often each happened in the last 30 and 90 days, the most first, with the window and when it was read; no person anywhere', async () => {
    const { page, now } = setup();
    const read = await page();
    expect(read.status).toBe(200);
    const toil = ToilPageSchema.parse(read.body);
    expect(toil.asOf).toBe(now.toISOString());
    expect(toil.windows).toEqual([30, 90]);
    expect(toil.items.map((item) => [item.key, item.last30.count, item.last90.count])).toEqual([
      ['TOIL-1', 3, 5],
      ['TOIL-2', 1, 2],
    ]);
    expect(toil.items[0]).toMatchObject({
      title: 'Restart the claims queue worker by hand',
      team: 'claims',
      unreadable: false,
      last30: { count: 3, atLeast: false },
    });
    expect(toil.items[0]?.lastAt).toEqual(expect.any(String));
    expect(toil.notLookedAt).toBe(0);
    // Who recorded an occurrence is in the note on the ticket, and nowhere on the page.
    expect(JSON.stringify(read.body)).not.toMatch(/Priya|Sam Okoro|example\.com|"by"|"email"/);
  });

  test('a team’s page shows its own toil items and those with no team, and no other team’s titles', async () => {
    const { page } = setup();
    const sales = ToilPageSchema.parse((await page('?team=sales')).body);
    expect(sales.items.map((item) => item.key)).toEqual(['TOIL-2']);
    expect(sales.team).toBe('sales');
    expect(JSON.stringify(sales)).not.toMatch(/claims queue worker/);
  });

  test('at most 40 toil items have their occurrences read, the most recently changed first, and how many were not looked at is said', async () => {
    const { page, deps } = setup();
    const made: ToilItem[] = Array.from({ length: 60 }, (_, at) => ({
      key: `TOIL-${100 + at}`,
      title: `Toil ${100 + at}`,
      url: null,
      owningTeam: 'claims',
      // The higher the key, the more recently it changed.
      updatedAt: new Date(Date.UTC(2026, 9, 1) + at * 3600_000).toISOString(),
    }));
    deps.tracker.listToil = async () => ({ items: made, problems: [] });
    let notes = 0;
    deps.tracker.getItemNote = async () => {
      notes += 1;
      return null;
    };
    const toil = ToilPageSchema.parse((await page()).body);
    expect(notes).toBe(40);
    expect(toil.items).toHaveLength(40);
    expect(toil.notLookedAt).toBe(20);
    // The 40 most recently changed: TOIL-120 to TOIL-159. None has happened: listed in key order.
    expect(toil.items[0]?.key).toBe('TOIL-120');
    expect(toil.items.at(-1)?.key).toBe('TOIL-159');
    expect(toil.notes.join(' ')).toMatch(
      /20 toil items were not looked at: the occurrences of the 40 most recently changed are read\./,
    );
  });

  test('a note that cannot be read is said on its item, which is counted as not known and never as none; a tracker that fails says so', async () => {
    const { page, writer, deps } = setup();
    await writer?.upsertItemNote('TOIL-2', {
      marker: TOIL_OCCURRENCES_MARKER,
      text: 'Typed over.',
      actor: { id: 'x', name: 'X', email: 'x@example.test' },
    });
    const toil = ToilPageSchema.parse((await page()).body);
    expect(toil.items.find((item) => item.key === 'TOIL-2')).toMatchObject({ unreadable: true });
    deps.tracker.listToil = async () => {
      throw new PortUnavailableError('tracker', new Error('down'));
    };
    const failed = await page();
    expect([failed.status, failed.body.error]).toEqual([502, 'tracker_unavailable']);
  });

  test('it says how to make a new toil item: text to copy, and that Rangefinder creates none', async () => {
    const { page } = setup();
    const toil = ToilPageSchema.parse((await page()).body);
    expect(toil.create.how).toMatch(/Rangefinder does not create toil items/);
    expect(toil.create.text).toMatch(/^Toil: /);
  });

  test('with modules.operate off the page and the act are not there', async () => {
    const { page, again } = setup({ operate: false });
    expect((await page()).status).toBe(404);
    expect((await again('TOIL-1')).status).toBe(404);
  });
});

describe('"happened again"', () => {
  test('is one act that adds one dated line, with a short note of what happened where one is given; who added it is kept in the note and shown nowhere', async () => {
    const { again, writer, now } = setup();
    const done = await again('TOIL-2', { note: '  The import stalled at 02:10.  ' });
    expect(done.status).toBe(200);
    const toil = ToilPageSchema.parse(done.body);
    expect(toil.items.find((item) => item.key === 'TOIL-2')).toMatchObject({
      last30: { count: 2, atLeast: false },
      last90: { count: 3, atLeast: false },
      lastAt: now.toISOString(),
    });
    expect(JSON.stringify(done.body)).not.toMatch(/Ana Lima|example\.test/);
    const note = (writer?.notes('TOIL-2') ?? []).find((one) => one.marker === TOIL_OCCURRENCES_MARKER);
    const data = ToilOccurrencesNoteSchema.parse(readStructuredNote(note?.text ?? ''));
    expect(data.occurrences.at(-1)).toEqual({
      at: now.toISOString(),
      note: 'The import stalled at 02:10.',
      by: 'Ana Lima',
      email: 'ana@example.test',
    });
    const lines = (note?.text ?? '').split('\n');
    expect(lines[0]).toBe('Toil item TOIL-2 has happened 3 times since it was first recorded here.');
    expect(lines[1]).toBe(
      `- ${now.toISOString().slice(0, 10)}: The import stalled at 02:10. (recorded by Ana Lima)`,
    );
    // With no note of what happened it is still one dated line.
    await again('TOIL-2', {}, { 'x-test-user': 'ben' });
    const next = (writer?.notes('TOIL-2') ?? []).find((one) => one.marker === TOIL_OCCURRENCES_MARKER);
    expect(next?.text.split('\n')[1]).toMatch(/: happened again \(recorded by Person ben\)$/);
  });

  test.each([
    [{ note: 'x'.repeat(201) }, 400, 'occurrence_refused'],
    [{ note: 5 }, 400, 'bad_request'],
    [{ when: 'yesterday' }, 400, 'bad_request'],
  ])('refuses %j and writes nothing', async (body, status, error) => {
    const { again, writer } = setup();
    const before = JSON.stringify(writer?.notes('TOIL-1'));
    const refused = await again('TOIL-1', body);
    expect([refused.status, refused.body.error]).toEqual([status, error]);
    expect(JSON.stringify(writer?.notes('TOIL-1'))).toBe(before);
  });

  test('only a toil item: an incident, a slice and a key that is not there are not found', async () => {
    const { again } = setup();
    for (const key of ['OPS-1', 'CLAIM-1', 'TOIL-999']) {
      const refused = await again(key);
      expect([refused.status, refused.body.error], key).toEqual([404, 'toil_item_not_found']);
    }
  });

  test('writes off: nothing can be recorded and the page says so; a note that cannot be read is never written over; another site is refused', async () => {
    const off = setup({ writes: false });
    expect(ToilPageSchema.parse((await off.page()).body).canRecord).toBe(false);
    const refused = await off.again('TOIL-1');
    expect([refused.status, refused.body.error]).toEqual([409, 'writes_off']);
    const { again, writer, app } = setup();
    for (const text of ['Typed over.', 'Newer.\n{"v":2,"item":"TOIL-1","earlier":0,"occurrences":[]}']) {
      await writer?.upsertItemNote('TOIL-1', {
        marker: TOIL_OCCURRENCES_MARKER,
        text,
        actor: { id: 'x', name: 'X', email: 'x@example.test' },
      });
      const kept = await again('TOIL-1');
      expect([kept.status, kept.body.error]).toEqual([409, 'note_unreadable']);
      expect(writer?.notes('TOIL-1').find((one) => one.marker === TOIL_OCCURRENCES_MARKER)?.text).toBe(text);
    }
    const cross = await app.request('/api/toil/TOIL-2/occurrences', {
      method: 'POST',
      headers: { ...JSON_HEADERS, 'sec-fetch-site': 'cross-site' },
      body: '{}',
    });
    expect(cross.status).toBe(403);
  });

  test('two people at once: both occurrences are kept', async () => {
    const { again, page } = setup();
    await Promise.all([again('TOIL-2'), again('TOIL-2', {}, { 'x-test-user': 'ben' })]);
    const toil = ToilPageSchema.parse((await page()).body);
    expect(toil.items.find((item) => item.key === 'TOIL-2')?.last30.count).toBe(3);
  });
});

describe('the report', () => {
  test('gains one line: toil occurrences per week of the period, a count only, with no name and no item', async () => {
    const { app, again } = setup({ reporting: true });
    await again('TOIL-2', { note: 'Again today.' });
    const res = await app.request('/api/reporting/report');
    expect(res.status).toBe(200);
    const { report } = ReportResponseSchema.parse(await res.json());
    expect(report.toil?.weeks.length).toBeGreaterThan(0);
    for (const week of report.toil?.weeks ?? []) {
      expect(Object.keys(week).sort()).toEqual(['count', 'week']);
    }
    const markdown = reportMarkdown(report);
    const line = markdown.split('\n').find((one) => one.startsWith('- Toil occurrences per week: '));
    expect(line).toMatch(/^- Toil occurrences per week: (week of \d{4}-\d{2}-\d{2}: \d+(; |\.$))+/);
    expect(JSON.stringify(report.toil)).not.toMatch(/Ana|Priya|example|TOIL-|queue worker/);
  });

  test('with Operate off the report says nothing of toil, and reads none', async () => {
    const { app, deps } = setup({ reporting: true, operate: false });
    let read = 0;
    const real = deps.tracker.listToil?.bind(deps.tracker);
    deps.tracker.listToil = async (query) => {
      read += 1;
      return (await real?.(query)) ?? { items: [], problems: [] };
    };
    const { report } = ReportResponseSchema.parse(await (await app.request('/api/reporting/report')).json());
    expect(report.toil).toBeUndefined();
    expect(read).toBe(0);
    expect(reportMarkdown(report)).not.toMatch(/Toil/);
  });
});
