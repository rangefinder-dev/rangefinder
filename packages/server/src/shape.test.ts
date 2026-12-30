import { fileURLToPath } from 'node:url';
import type { InMemoryTrackerWriter } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, loadConfig } from '@rangefinder-dev/compose';
import {
  FeatureShapeResponseSchema,
  ShapeResponseSchema,
  ShapesResponseSchema,
  SpecifyPageResponseSchema,
  type User,
} from '@rangefinder-dev/core';
import { describe, expect, test, vi } from 'vitest';
import { createApp } from './app.js';
import { readGateLog } from './gate-log.js';
import { FEATURE_SHAPE_MARKER, SHAPE_MARKER } from './shape.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const JSON_HEADERS = { 'content-type': 'application/json' };
const DESIGN = {
  type: 'set-link',
  what: 'design',
  url: 'https://design.example/claim-photo',
  label: 'Claim photo screens',
};
const SOLUTION = {
  type: 'none-needed',
  what: 'solution-design',
  why: 'It reuses the upload service as it is.',
};

function setup(options: { writes?: boolean; specify?: boolean } = {}) {
  const base = loadConfig(DEMO);
  const config = {
    ...base,
    modules: { ...base.modules, ...(options.specify === false ? {} : { specify: true }) },
  };
  const deps: Deps = compose(config);
  if (options.writes === false) deps.trackerWriter = null;
  deps.identity = {
    identify: async ({ headers }): Promise<User | null> => {
      const who = headers['x-test-user'] ?? 'ana';
      return { id: who, name: who === 'ana' ? 'Ana Lima' : `Person ${who}`, email: `${who}@example.test` };
    },
  };
  const app = createApp(deps, { logError: () => undefined });
  const path = (key: string) => `/api/slices/${key}/shape`;
  const read = async (key = 'CLAIM-2') =>
    ShapeResponseSchema.parse(await (await app.request(path(key))).json());
  const post = (at: string, body: unknown, headers: Record<string, string> = JSON_HEADERS) =>
    app.request(at, { method: 'POST', headers, body: JSON.stringify(body) });
  const act = (body: unknown, key = 'CLAIM-2', user = 'ana') =>
    post(path(key), body, { ...JSON_HEADERS, 'x-test-user': user });
  const writer = deps.trackerWriter as InMemoryTrackerWriter | null;
  const notes = (key = 'CLAIM-2', marker = SHAPE_MARKER) =>
    (writer?.notes(key) ?? []).filter((note) => note.marker === marker);
  return { deps, app, read, post, act, notes, path, writer };
}

describe('with modules.specify off', () => {
  test('none of the shape routes are there', async () => {
    const { app, act, post } = setup({ specify: false });
    expect((await app.request('/api/slices/CLAIM-2/shape')).status).toBe(404);
    expect((await act(DESIGN)).status).toBe(404);
    expect((await app.request('/api/features/QUOTE/shape')).status).toBe(404);
    expect((await post('/api/features/QUOTE/shape', { type: 'clear-journey' })).status).toBe(404);
    expect((await app.request('/api/shapes?keys=CLAIM-2')).status).toBe(404);
  });
});

describe("a slice's shape", () => {
  test('a slice with none says so, with both conditions not met and whether it can be kept', async () => {
    const { read } = setup();
    const page = await read();
    expect(page.canWrite).toBe(true);
    expect(page.shape).toBeNull();
    expect(page.conditions.map((c) => [c.id, c.met])).toEqual([
      ['design', false],
      ['solution-design', false],
    ]);
    expect(page.notices).toEqual([]);
    expect((await setup({ writes: false }).read()).canWrite).toBe(false);
  });

  test('a signed-in person links the design and says why no solution design is needed: one note a person can read, by the writer every note goes by, and a line in the gate log for each act', async () => {
    const { deps, read, act, notes } = setup();
    const first = await act(DESIGN);
    expect(first.status).toBe(200);
    const second = await act(SOLUTION, 'CLAIM-2', 'ben');
    const page = ShapeResponseSchema.parse(await second.json());
    expect(page.shape).toMatchObject({
      design: { url: 'https://design.example/claim-photo', label: 'Claim photo screens', by: 'Ana Lima' },
      solutionDesignNotNeeded: 'It reuses the upload service as it is.',
      by: 'Person ben',
    });
    expect(page.conditions.map((c) => c.met)).toEqual([true, true]);
    expect(await read()).toEqual(page);
    const kept = notes();
    expect(kept).toHaveLength(1);
    const lines = (kept[0]?.text ?? '').split('\n');
    expect(lines.slice(0, 4)).toEqual([
      'Shape of CLAIM-2. Kept by Rangefinder: change it there, not here.',
      'Design: Claim photo screens https://design.example/claim-photo',
      'Solution design: none needed. It reuses the upload service as it is.',
      'Kept by Rangefinder. It reads the next line, so please leave it as it is.',
    ]);
    expect(JSON.parse(lines.at(-1) ?? '')).toMatchObject({ version: 1, sliceKey: 'CLAIM-2' });
    expect(kept[0]?.attribution).toContain('Person ben');
    expect((await readGateLog(deps, 'CLAIM-2')).map((entry) => [entry.by, entry.what])).toEqual(
      expect.arrayContaining([
        ['Ana Lima', 'Shape: the design is linked: https://design.example/claim-photo'],
        ['Person ben', 'Shape: no solution design is needed: "It reuses the upload service as it is."'],
      ]),
    );
  });

  test('the designer and the technical lead are kept in the same note, as typed', async () => {
    const { act, notes, read } = setup();
    await act({ type: 'set-name', role: 'designer', name: 'Dee Okafor' });
    await act({ type: 'set-name', role: 'technical-lead', name: 'Raj Patel' });
    expect(notes()).toHaveLength(1);
    expect(await read()).toMatchObject({ shape: { designer: 'Dee Okafor', technicalLead: 'Raj Patel' } });
  });

  test('a link is shown and never fetched: no act and no reading makes a request to anywhere', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no request may be made'));
    try {
      const { act, read, deps } = setup();
      deps.documents = {
        fetchPage: async () => {
          throw new Error('the document store must not be asked');
        },
      } as unknown as Deps['documents'];
      expect((await act(DESIGN)).status).toBe(200);
      await read();
      expect(fetched).not.toHaveBeenCalled();
    } finally {
      fetched.mockRestore();
    }
  });

  test('what cannot be done is refused with nothing written', async () => {
    const { act, notes, post, path, app } = setup();
    const refused = async (res: Response) => [res.status, ((await res.json()) as { error: string }).error];
    expect(
      await refused(await act({ type: 'set-link', what: 'design', url: 'http://design.example/a' })),
    ).toEqual([400, 'bad_request']);
    expect(
      await refused(await act({ type: 'set-link', what: 'design', url: 'javascript:alert(1)' })),
    ).toEqual([400, 'bad_request']);
    expect(
      await refused(
        await act({ type: 'set-link', what: 'design', url: 'https://d.example/a', label: 'x'.repeat(81) }),
      ),
    ).toEqual([400, 'bad_request']);
    expect(await refused(await act({ type: 'set-name', role: 'designer', name: 'x'.repeat(81) }))).toEqual([
      400,
      'bad_request',
    ]);
    expect(
      await refused(await act({ type: 'set-link', what: 'design', url: 'https://d.example/a', extra: 1 })),
    ).toEqual([400, 'bad_request']);
    expect(await refused(await act({ type: 'clear', what: 'design' }))).toEqual([400, 'shape_refused']);
    expect(await refused(await act(DESIGN, 'CLAIM-9999'))).toEqual([404, 'slice_not_found']);
    expect(
      await refused(await post(path('CLAIM-2'), DESIGN, { ...JSON_HEADERS, 'sec-fetch-site': 'cross-site' })),
    ).toEqual([403, 'cross_site']);
    expect(await refused(await post(path('CLAIM-2'), DESIGN, { 'content-type': 'text/plain' }))).toEqual([
      415,
      'json_needed',
    ]);
    expect(notes()).toEqual([]);
    const off = setup({ writes: false });
    expect(await refused(await off.act(DESIGN))).toEqual([409, 'writes_off']);
    expect((await app.request(path('CLAIM-9999'))).status).toBe(404);
  });

  test('a shape note that cannot be read is said, shows nothing, meets neither condition, and is never written over', async () => {
    const { act, notes, read, writer } = setup();
    await act(DESIGN);
    await writer?.upsertNote('CLAIM-2', {
      marker: SHAPE_MARKER,
      text: 'someone typed over this',
      actor: { id: 'x', name: 'Someone', email: 'x@example.test' },
    });
    const page = await read();
    expect(page.shape).toBeNull();
    expect(page.notices).toEqual([
      'There is a shape note on the ticket that Rangefinder could not read: it was written by a newer version, or it is damaged. It is left as it is, and nothing is written over it.',
    ]);
    expect(page.conditions.map((c) => [c.met, c.reason])).toEqual([
      [
        false,
        'The shape note on this slice could not be read, so it is not known whether a design is linked.',
      ],
      [
        false,
        'The shape note on this slice could not be read, so it is not known whether a solution design is linked.',
      ],
    ]);
    const res = await act(SOLUTION);
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([409, 'note_unreadable']);
    expect(notes().map((note) => note.text)).toEqual(['someone typed over this']);
  });

  test('a replaced link is kept in the note, the last five; the act that lets the oldest go says so', async () => {
    const { act, read } = setup();
    const said: string[][] = [];
    for (let i = 1; i <= 7; i += 1) {
      const res = await act({ type: 'set-link', what: 'design', url: `https://design.example/v${i}` });
      said.push(ShapeResponseSchema.parse(await res.json()).notices);
    }
    expect(said.slice(0, 6).flat()).toEqual([]);
    expect(said[6]).toEqual(['The earliest of the earlier links is no longer kept.']);
    const page = await read();
    expect(page.shape?.earlier?.map((one) => one.url)).toEqual(
      [6, 5, 4, 3, 2].map((i) => `https://design.example/v${i}`),
    );
  });

  test('the two shape conditions are among the eight of the specification page, and are met from the shape note', async () => {
    const { app, act } = setup();
    const conditions = async () =>
      SpecifyPageResponseSchema.parse(await (await app.request('/api/slices/CLAIM-2/specify')).json())
        .conditions;
    expect((await conditions()).map((c) => [c.id, c.met]).slice(6)).toEqual([
      ['design', false],
      ['solution-design', false],
    ]);
    expect(await conditions()).toHaveLength(8);
    await act(DESIGN);
    await act(SOLUTION);
    expect((await conditions()).slice(6).map((c) => c.met)).toEqual([true, true]);
  });

  test('the names of several slices are read together for a board: only those asked for, only so many, and nothing for a slice with none', async () => {
    const { app, act } = setup();
    await act({ type: 'set-name', role: 'designer', name: 'Dee Okafor' });
    await act(DESIGN);
    const res = await app.request('/api/shapes?keys=CLAIM-2,CLAIM-3');
    expect(ShapesResponseSchema.parse(await res.json())).toEqual({
      shapes: { 'CLAIM-2': { designer: 'Dee Okafor', technicalLead: null } },
      notRead: 0,
    });
    const many = Array.from({ length: 40 }, (_, i) => `CLAIM-${i + 1}`).join(',');
    expect(
      ShapesResponseSchema.parse(await (await app.request(`/api/shapes?keys=${many}`)).json()).notRead,
    ).toBe(10);
    expect((await app.request('/api/shapes?keys=')).status).toBe(400);
    expect((await app.request('/api/shapes?keys=../etc')).status).toBe(400);
  });
});

describe("a feature's shape", () => {
  // The claims feature carries the sample's links; QUOTE has none, and QUOTE-2 is one of its slices.
  const FEATURE = '/api/features/QUOTE/shape';
  test('a signed-in person links the journey and decision records: one note on the feature’s own ticket, and the slice’s shape page shows them', async () => {
    const { app, post, read, notes } = setup();
    const before = FeatureShapeResponseSchema.parse(await (await app.request(FEATURE)).json());
    expect(before).toMatchObject({
      canWrite: true,
      shape: null,
      feature: { key: 'QUOTE', title: 'Get a quote and buy' },
    });
    await post(FEATURE, { type: 'set-journey', url: 'https://wiki.example/journey', label: 'Claim journey' });
    const res = await post(FEATURE, {
      type: 'add-decision-record',
      url: 'https://wiki.example/adr/7',
      label: 'ADR 7: photos are kept for a year',
    });
    const page = FeatureShapeResponseSchema.parse(await res.json());
    expect(page.shape).toMatchObject({
      journey: { url: 'https://wiki.example/journey', label: 'Claim journey', by: 'Ana Lima' },
      decisionRecords: [{ url: 'https://wiki.example/adr/7', label: 'ADR 7: photos are kept for a year' }],
    });
    const kept = notes('QUOTE', FEATURE_SHAPE_MARKER);
    expect(kept).toHaveLength(1);
    expect((kept[0]?.text ?? '').split('\n').slice(0, 3)).toEqual([
      'Shape of the feature QUOTE. Kept by Rangefinder: change it there, not here.',
      'Journey: Claim journey https://wiki.example/journey',
      'Decision record: ADR 7: photos are kept for a year https://wiki.example/adr/7',
    ]);
    // QUOTE-2 is a slice of that feature: its shape page carries the feature's links.
    expect((await read('QUOTE-2')).feature).toMatchObject({
      feature: { key: 'QUOTE' },
      shape: { journey: { url: 'https://wiki.example/journey' } },
    });
    expect(notes('QUOTE-2')).toEqual([]);
  });

  test('what cannot be done is refused with nothing written', async () => {
    const { post, notes, app } = setup();
    const refused = async (res: Response) => [res.status, ((await res.json()) as { error: string }).error];
    expect(await refused(await post(FEATURE, { type: 'set-journey', url: 'http://wiki.example/j' }))).toEqual(
      [400, 'bad_request'],
    );
    expect(await refused(await post(FEATURE, { type: 'clear-journey' }))).toEqual([400, 'shape_refused']);
    expect(
      await refused(
        await post('/api/features/NOPE/shape', { type: 'set-journey', url: 'https://wiki.example/j' }),
      ),
    ).toEqual([404, 'feature_not_found']);
    expect(
      await refused(
        await post(
          FEATURE,
          { type: 'set-journey', url: 'https://wiki.example/j' },
          { ...JSON_HEADERS, 'sec-fetch-site': 'cross-site' },
        ),
      ),
    ).toEqual([403, 'cross_site']);
    expect((await app.request('/api/features/NOPE/shape')).status).toBe(404);
    expect(notes('QUOTE', FEATURE_SHAPE_MARKER)).toEqual([]);
    const off = setup({ writes: false });
    expect(
      await refused(await off.post(FEATURE, { type: 'set-journey', url: 'https://wiki.example/j' })),
    ).toEqual([409, 'writes_off']);
  });
});

describe('the sample data', () => {
  test('has a shaped slice, a slice being shaped with its two names, and a feature with its journey and a decision record', async () => {
    const { read, app } = setup();
    const claim = await read('CLAIM-1');
    expect(claim.conditions.map((c) => c.met)).toEqual([true, true]);
    expect(claim.shape).toMatchObject({ designer: 'Dee Okafor', technicalLead: 'Raj Patel' });
    expect(claim.feature?.shape).toMatchObject({
      journey: { label: 'Make a claim: the journey' },
      decisionRecords: [{ label: 'ADR 7: every claim in the pilot is assessed by a person' }],
    });
    const names = ShapesResponseSchema.parse(await (await app.request('/api/shapes?keys=RENEW-3')).json());
    expect(names.shapes['RENEW-3']).toEqual({ designer: 'Dee Okafor', technicalLead: 'Sam Reyes' });
  });
});

// B1: decision records as a kind. The day decided and the decision in one line, kept in a note
// of its own kind beside the feature's shape note, keyed to the link's address.
describe('what is recorded of a decision record', () => {
  const FEATURE = '/api/features/QUOTE/shape';
  const ADR = (n: number) => `https://wiki.example/adr/${n}`;
  const linked = async (post: ReturnType<typeof setup>['post']) => {
    for (const n of [7, 8, 9]) {
      await post(FEATURE, { type: 'add-decision-record', url: ADR(n), label: `ADR ${n}` });
    }
  };

  test('a signed-in person records the day and the one-line decision of a linked record: a note of its own kind, readable on the ticket, with the shape note as it was; the page lists the records newest first', async () => {
    const { app, post, notes, read } = setup();
    await linked(post);
    const shapeBefore = notes('QUOTE', FEATURE_SHAPE_MARKER)[0]?.text;
    await post(FEATURE, { type: 'describe-decision-record', url: ADR(7), decidedOn: '2026-09-01' });
    const res = await post(FEATURE, {
      type: 'describe-decision-record',
      url: ADR(9),
      decidedOn: '2026-10-20',
      decision: 'A quote is priced by the pricing service and nowhere else.',
    });
    expect(res.status).toBe(200);
    const page = FeatureShapeResponseSchema.parse(await res.json());
    expect(page.decisionRecords).toEqual([
      {
        url: ADR(9),
        label: 'ADR 9',
        decidedOn: '2026-10-20',
        decision: 'A quote is priced by the pricing service and nowhere else.',
      },
      { url: ADR(7), label: 'ADR 7', decidedOn: '2026-09-01', decision: null },
      { url: ADR(8), label: 'ADR 8', decidedOn: null, decision: null },
    ]);
    // The stored shape of the existing note kind is untouched: byte for byte what it was.
    expect(notes('QUOTE', FEATURE_SHAPE_MARKER)[0]?.text).toBe(shapeBefore);
    const kept = notes('QUOTE', 'decision-records');
    expect(kept).toHaveLength(1);
    expect((kept[0]?.text ?? '').split('\n').slice(0, 3)).toEqual([
      'Decision records of the feature QUOTE: when each was decided and what it says. Kept by Rangefinder: change it there, not here.',
      '- Decided 2026-09-01. https://wiki.example/adr/7 (recorded by Ana Lima on ' +
        `${new Date().toISOString().slice(0, 10)})`,
      '- Decided 2026-10-20: A quote is priced by the pricing service and nowhere else. https://wiki.example/adr/9 (recorded by Ana Lima on ' +
        `${new Date().toISOString().slice(0, 10)})`,
    ]);
    // A plain read says the same, and so does the slice's shape page.
    const again = FeatureShapeResponseSchema.parse(await (await app.request(FEATURE)).json());
    expect(again.decisionRecords?.map((one) => one.url)).toEqual([ADR(9), ADR(7), ADR(8)]);
    expect((await read('QUOTE-2')).feature?.decisionRecords?.[0]?.decision).toBe(
      'A quote is priced by the pricing service and nowhere else.',
    );
  });

  test('recording again keeps what was there as an earlier entry; a record that is not linked, a blank line and writes off are refused with nothing written', async () => {
    const { post, notes } = setup();
    await linked(post);
    const refused = async (res: Response) => [res.status, ((await res.json()) as { error: string }).error];
    expect(
      await refused(
        await post(FEATURE, { type: 'describe-decision-record', url: ADR(1), decidedOn: '2026-09-01' }),
      ),
    ).toEqual([400, 'shape_refused']);
    expect(
      await refused(await post(FEATURE, { type: 'describe-decision-record', url: ADR(7), decision: '  ' })),
    ).toEqual([400, 'bad_request']);
    expect(notes('QUOTE', 'decision-records')).toEqual([]);
    await post(FEATURE, { type: 'describe-decision-record', url: ADR(7), decidedOn: '2026-09-01' });
    await post(FEATURE, { type: 'describe-decision-record', url: ADR(7), decidedOn: '2026-09-02' });
    const text = notes('QUOTE', 'decision-records')[0]?.text ?? '';
    expect(text).toContain('Earlier entries, newest first:');
    expect(text).toMatch(/- Until \d{4}-\d\d-\d\d: Decided 2026-09-01\. https:\/\/wiki\.example\/adr\/7/);
    const off = setup({ writes: false });
    expect(
      await refused(
        await off.post(FEATURE, { type: 'describe-decision-record', url: ADR(7), decidedOn: '2026-09-01' }),
      ),
    ).toEqual([409, 'writes_off']);
  });

  test('a note that cannot be read (damaged, or written by a newer version) is never written over: the page says so, shows the links without it, and the act is refused', async () => {
    const { app, post, notes, writer } = setup();
    await linked(post);
    for (const body of ['{"version":2,"featureKey":"QUOTE","facts":[],"newer":true}', 'not data at all']) {
      await writer?.upsertFeatureNote('QUOTE', {
        marker: 'decision-records',
        text: `Decision records of the feature QUOTE.\nKept by Rangefinder. It reads the next line, so please leave it as it is.\n${body}`,
        actor: { id: 'x', name: 'X', email: 'x@example.test' },
      });
      const before = notes('QUOTE', 'decision-records')[0]?.text;
      const page = FeatureShapeResponseSchema.parse(await (await app.request(FEATURE)).json());
      expect(page.decisionRecords?.map((one) => [one.url, one.decidedOn])).toEqual([
        [ADR(7), null],
        [ADR(8), null],
        [ADR(9), null],
      ]);
      expect(page.notices.join(' ')).toMatch(
        /note of decision records on this feature that Rangefinder could not read/,
      );
      const res = await post(FEATURE, {
        type: 'describe-decision-record',
        url: ADR(7),
        decidedOn: '2026-09-01',
      });
      expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([409, 'note_unreadable']);
      expect(notes('QUOTE', 'decision-records')[0]?.text).toBe(before);
    }
  });
});

// B2: a document people keep elsewhere cannot be read, so a person records when it was last
// checked against the code or the system: a note of its own kind beside the links.
describe('when a linked document was last checked', () => {
  const CHECKS = (key: string) => `/api/slices/${key}/link-checks`;
  const today = new Date().toISOString().slice(0, 10);

  test('a signed-in person records a check for a slice’s link: one readable note of its own kind, the shape note as it was, a line in the gate log, and the page shows it', async () => {
    const { act, post, notes, read, deps } = setup();
    await act(DESIGN);
    const shapeBefore = notes('CLAIM-2')[0]?.text;
    expect((await read()).checks).toEqual({});
    const res = await post(CHECKS('CLAIM-2'), {
      type: 'record-link-check',
      url: DESIGN.url,
      checkedOn: '2026-11-01',
      checkedBy: 'Raj Patel',
    });
    expect(res.status).toBe(200);
    const page = ShapeResponseSchema.parse(await res.json());
    expect(page.checks).toEqual({ [DESIGN.url]: { checkedOn: '2026-11-01', checkedBy: 'Raj Patel' } });
    expect(notes('CLAIM-2')[0]?.text).toBe(shapeBefore);
    const kept = notes('CLAIM-2', 'link-checks');
    expect(kept).toHaveLength(1);
    expect((kept[0]?.text ?? '').split('\n').slice(0, 2)).toEqual([
      'When the linked documents of CLAIM-2 were last checked against the code or the system. Kept by Rangefinder: change it there, not here.',
      `- Last checked on 2026-11-01 by Raj Patel: ${DESIGN.url} (recorded by Ana Lima on ${today})`,
    ]);
    const log = await readGateLog(deps, 'CLAIM-2');
    expect(
      log.some((entry) =>
        /recorded as checked against the code or the system on 2026-11-01/.test(entry.what),
      ),
    ).toBe(true);
  });

  test('a link that is not on the ticket, a day after today, a request from another site and writes off are refused with nothing written', async () => {
    const { act, post, notes } = setup();
    await act(DESIGN);
    const refused = async (res: Response) => [res.status, ((await res.json()) as { error: string }).error];
    const check = { type: 'record-link-check', url: DESIGN.url, checkedOn: '2026-11-01' };
    expect(
      await refused(await post(CHECKS('CLAIM-2'), { ...check, url: 'https://other.example/x' })),
    ).toEqual([400, 'shape_refused']);
    // A day after today is refused; a day outside 2000 to 2100 is no day at all.
    const tomorrow = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
    expect(await refused(await post(CHECKS('CLAIM-2'), { ...check, checkedOn: tomorrow }))).toEqual([
      400,
      'shape_refused',
    ]);
    expect(await refused(await post(CHECKS('CLAIM-2'), { ...check, checkedOn: '2999-01-01' }))).toEqual([
      400,
      'bad_request',
    ]);
    expect(await refused(await post(CHECKS('CLAIM-2'), { ...check, by: 'Someone else' }))).toEqual([
      400,
      'bad_request',
    ]);
    expect(
      await refused(
        await post(CHECKS('CLAIM-2'), check, { ...JSON_HEADERS, 'sec-fetch-site': 'cross-site' }),
      ),
    ).toEqual([403, 'cross_site']);
    expect(notes('CLAIM-2', 'link-checks')).toEqual([]);
    const off = setup({ writes: false });
    expect(await refused(await off.post(CHECKS('CLAIM-2'), check))).toEqual([409, 'writes_off']);
  });

  test('a note of checks that cannot be read is never written over: the page says so, shows no check, and recording is refused', async () => {
    const { act, post, notes, read, writer } = setup();
    await act(DESIGN);
    await writer?.upsertNote('CLAIM-2', {
      marker: 'link-checks',
      text: 'Checks.\nKept by Rangefinder. It reads the next line, so please leave it as it is.\n{"version":2,"on":"CLAIM-2","checks":[],"newer":1}',
      actor: { id: 'x', name: 'X', email: 'x@example.test' },
    });
    const before = notes('CLAIM-2', 'link-checks')[0]?.text;
    const page = await read();
    expect(page.checks).toEqual({});
    expect(page.notices.join(' ')).toMatch(
      /note of link checks on the ticket that Rangefinder could not read/,
    );
    const res = await post(CHECKS('CLAIM-2'), {
      type: 'record-link-check',
      url: DESIGN.url,
      checkedOn: '2026-11-01',
    });
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([409, 'note_unreadable']);
    expect(notes('CLAIM-2', 'link-checks')[0]?.text).toBe(before);
  });

  test('a feature’s journey and decision records are recorded the same way, on the feature’s own ticket', async () => {
    const { post, notes, app } = setup();
    const FEATURE = '/api/features/QUOTE/shape';
    await post(FEATURE, { type: 'set-journey', url: 'https://wiki.example/journey' });
    const res = await post('/api/features/QUOTE/link-checks', {
      type: 'record-link-check',
      url: 'https://wiki.example/journey',
      checkedOn: '2026-11-01',
    });
    expect(res.status).toBe(200);
    const page = FeatureShapeResponseSchema.parse(await res.json());
    expect(page.checks).toEqual({
      'https://wiki.example/journey': { checkedOn: '2026-11-01', checkedBy: 'Ana Lima' },
    });
    expect(notes('QUOTE', 'link-checks')).toHaveLength(1);
    const again = FeatureShapeResponseSchema.parse(await (await app.request(FEATURE)).json());
    expect(again.checks).toEqual(page.checks);
  });

  test('Walk the board lists links overdue (never checked and linked longer ago than the window, or last checked longer ago) apart from new links not yet checked, each saying how long ago it was linked; null turns it off', async () => {
    const { app, post, act } = setup();
    type Line = {
      key: string;
      on: string;
      what: string;
      name: string;
      checkedOn: string | null;
      linkedDaysAgo: number;
    };
    type Links = {
      days: number;
      lines: Line[];
      fresh: Line[];
      more: number;
      freshMore: number;
      notLookedAt: number;
    };
    const walk = async (target = app) =>
      ((await (await target.request('/api/board')).json()) as { links?: Links }).links;
    const before = (await walk()) as Links;
    expect(before.days).toBe(90);
    // The sample's links were recorded four days ago and never checked: new, not overdue.
    expect(before.lines).toEqual([]);
    expect(
      before.fresh
        .filter((line) => line.key === 'CLAIM-1')
        .map((line) => [line.what, line.checkedOn, line.linkedDaysAgo]),
    ).toEqual([
      ['design', null, 4],
      ['solution design', null, 4],
    ]);
    expect(before.fresh.some((line) => line.on === 'feature' && line.what === 'decision record')).toBe(true);
    // A check recorded today takes the link off both lists; one a year old makes it overdue.
    await act(DESIGN);
    expect((await walk())?.fresh.some((line) => line.key === 'CLAIM-2' && line.linkedDaysAgo === 0)).toBe(
      true,
    );
    await post(CHECKS('CLAIM-2'), { type: 'record-link-check', url: DESIGN.url, checkedOn: today });
    const claim1 = (await (await app.request('/api/slices/CLAIM-1/shape')).json()) as {
      shape: { design: { url: string } };
    };
    await post(CHECKS('CLAIM-1'), {
      type: 'record-link-check',
      url: claim1.shape.design.url,
      checkedOn: '2025-11-01',
    });
    const after = (await walk()) as Links;
    expect([...after.lines, ...after.fresh].some((line) => line.key === 'CLAIM-2')).toBe(false);
    expect(after.lines.map((line) => [line.key, line.what, line.checkedOn])).toEqual([
      ['CLAIM-1', 'design', '2025-11-01'],
    ]);
    expect(after.fresh.some((line) => line.key === 'CLAIM-1' && line.what === 'design')).toBe(false);
    // With a window shorter than the links are old, a link never checked is overdue.
    const base = loadConfig(DEMO);
    const make = (days: number | null) =>
      createApp(
        compose({
          ...base,
          modules: { ...base.modules, specify: true },
          specify: { ...base.specify, linksCheckedWithinDays: days } as never,
        }),
        { logError: () => undefined },
      );
    const short = (await walk(make(2))) as Links;
    expect(short.fresh).toEqual([]);
    expect(
      short.lines.some(
        (line) => line.key === 'CLAIM-1' && line.checkedOn === null && line.linkedDaysAgo === 4,
      ),
    ).toBe(true);
    // Off: nothing is read for it and nothing is said.
    expect(await walk(make(null))).toBeUndefined();
  });
});

// Fix pass: the notes never fill up for good, and letting the oldest entry go is said.
describe('the notes of checks and of decision records do not fill up', () => {
  test('fourteen design links, one after another, each checked: every check is recorded, and from the seventh the answer says the earliest earlier check is no longer kept', async () => {
    const { act, post } = setup();
    for (let n = 1; n <= 14; n += 1) {
      const url = `https://design.example/v${n}`;
      expect((await act({ type: 'set-link', what: 'design', url })).status, `link ${n}`).toBe(200);
      const res = await post('/api/slices/CLAIM-2/link-checks', {
        type: 'record-link-check',
        url,
        checkedOn: '2026-11-01',
      });
      expect(res.status, `check ${n}`).toBe(200);
      const page = ShapeResponseSchema.parse(await res.json());
      expect(page.checks).toEqual({ [url]: { checkedOn: '2026-11-01', checkedBy: 'Ana Lima' } });
      expect(
        page.notices.includes('The earliest of the earlier checks is no longer kept.'),
        `said ${n}`,
      ).toBe(n >= 7);
    }
  });

  test('ten decision records described, one unlinked, a new one linked and described: it is recorded; and what was recorded of an address no longer linked can be taken away', async () => {
    const { post } = setup();
    const FEATURE = '/api/features/QUOTE/shape';
    const url = (n: number) => `https://wiki.example/adr/${n}`;
    for (let n = 1; n <= 10; n += 1) {
      await post(FEATURE, { type: 'add-decision-record', url: url(n) });
      const res = await post(FEATURE, {
        type: 'describe-decision-record',
        url: url(n),
        decidedOn: '2026-10-01',
      });
      expect(res.status, `describe ${n}`).toBe(200);
    }
    await post(FEATURE, { type: 'remove-decision-record', url: url(1) });
    await post(FEATURE, { type: 'remove-decision-record', url: url(2) });
    // Taken away for an address that is no longer linked: allowed.
    const gone = await post(FEATURE, { type: 'describe-decision-record', url: url(2) });
    expect(gone.status).toBe(200);
    await post(FEATURE, { type: 'add-decision-record', url: url(11) });
    const res = await post(FEATURE, {
      type: 'describe-decision-record',
      url: url(11),
      decidedOn: '2026-10-02',
    });
    expect(res.status).toBe(200);
    const page = FeatureShapeResponseSchema.parse(await res.json());
    expect(page.decisionRecords?.find((one) => one.url === url(11))?.decidedOn).toBe('2026-10-02');
    // Describing an address that is not linked is still refused.
    const refused = await post(FEATURE, {
      type: 'describe-decision-record',
      url: url(1),
      decidedOn: '2026-10-01',
    });
    expect([refused.status, ((await refused.json()) as { error: string }).error]).toEqual([
      400,
      'shape_refused',
    ]);
  });
});

describe("a spike's time box", () => {
  const SPIKE = 'CLAIM-15';
  const at = (day: string) => ({ now: () => new Date(`${day}T09:00:00.000Z`) });

  test('a spike with no box says so, and a slice is not a spike', async () => {
    const { read } = setup();
    expect(await read(SPIKE)).toMatchObject({ spike: true, timeBox: null });
    expect(await read('CLAIM-2')).toMatchObject({ spike: false, timeBox: null });
  });

  test('a box is set by a person, counted from that day, and advises when it is over', async () => {
    const { deps, act, read, notes } = setup();
    deps.clock = at('2026-12-01');
    expect((await act({ type: 'set-time-box', days: 2 }, SPIKE)).status).toBe(200);
    expect(notes(SPIKE)).toHaveLength(1);
    expect((await read(SPIKE)).timeBox).toMatchObject({
      days: 2,
      startedOn: '2026-12-01',
      elapsedDays: 0,
      state: 'within',
    });
    deps.clock = at('2026-12-03');
    expect((await read(SPIKE)).timeBox).toMatchObject({ elapsedDays: 2, state: 'last-day' });
    deps.clock = at('2026-12-06');
    const over = (await read(SPIKE)).timeBox;
    expect(over).toMatchObject({ elapsedDays: 5, state: 'over' });
    expect(over?.said).toContain('3 days over the box');
    expect(over?.said).toContain('Nothing is stopped or moved');
  });

  test('changing the days keeps the day the box began, and the box can be taken away', async () => {
    const { deps, act, read } = setup();
    deps.clock = at('2026-12-01');
    await act({ type: 'set-time-box', days: 2 }, SPIKE);
    deps.clock = at('2026-12-02');
    await act({ type: 'set-time-box', days: 5 }, SPIKE);
    expect((await read(SPIKE)).timeBox).toMatchObject({ days: 5, startedOn: '2026-12-01' });
    expect((await act({ type: 'set-time-box', days: 5 }, SPIKE)).status).toBe(400);
    expect((await act({ type: 'clear-time-box' }, SPIKE)).status).toBe(200);
    expect((await read(SPIKE)).timeBox).toBeNull();
    expect((await act({ type: 'clear-time-box' }, SPIKE)).status).toBe(400);
  });

  test('a box is refused for a slice that is not a spike, and for days out of range; nothing is kept', async () => {
    const { act, notes } = setup();
    const refused = await act({ type: 'set-time-box', days: 2 }, 'CLAIM-2');
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ reason: expect.stringContaining('for a spike') });
    expect((await act({ type: 'set-time-box', days: 0 }, SPIKE)).status).toBe(400);
    expect((await act({ type: 'set-time-box', days: 31 }, SPIKE)).status).toBe(400);
    expect(notes(SPIKE)).toHaveLength(0);
    expect(notes('CLAIM-2')).toHaveLength(0);
  });

  test('with writing off the box cannot be set, and the spike still reads', async () => {
    const { act, read } = setup({ writes: false });
    expect((await act({ type: 'set-time-box', days: 2 }, SPIKE)).status).toBe(409);
    expect(await read(SPIKE)).toMatchObject({ canWrite: false, spike: true });
  });
});
