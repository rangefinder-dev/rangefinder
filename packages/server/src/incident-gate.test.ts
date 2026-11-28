import type { InMemoryTrackerMoves, InMemoryTrackerWriter } from '@rangefinder-dev/adapter-memory';
import { composeLive, type Live, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { LEFT_BEHIND_MARKER, moveAllowed, moveTargets, type Slice, STAGES } from '@rangefinder-dev/core';
import { PortUnavailableError } from '@rangefinder-dev/ports';
import { describe, expect, test } from 'vitest';
import { createApp } from './app.js';
import { brokenGates, GATES, gatesGuarding, gatesThere, incidentGatesGuarding } from './gates.js';

// The eighth gate, `incident-leaves-something`, and the kinds every gate applies to.

const JSON_HEADERS = { 'content-type': 'application/json' };
const local = { kind: 'local', user: { id: 'u', name: 'Local Person', email: 'me@example.com' } };
// biome-ignore lint/suspicious/noExplicitAny: a response body as it arrived; each test says what it expects of it
type Body = any;
const WHY = `It was the supplier’s outage, and their own review is still to come. ${'More. '.repeat(80)}END`;

function make(
  over: { modules?: Record<string, boolean>; board?: Record<string, unknown>; perMinute?: number } = {},
) {
  const config = RangefinderConfigSchema.parse({
    modules: { plan: false, review: false, boardSummary: true, operate: true, ...over.modules },
    tracker: {
      kind: 'memory',
      moves: {
        enabled: true,
        useConfiguredAccount: true,
        ...(over.perMinute ? { perMinute: over.perMinute } : {}),
      },
    },
    identity: local,
    demo: true,
    board: { countBy: 'slice', limits: { ready: null, 'in-build': 1 }, ...over.board },
  });
  const live: Live = composeLive(config, {});
  const app = createApp(live.deps(), { live });
  const move = async (key: string, body: unknown): Promise<{ status: number; body: Body }> => {
    const res = await app.request(`/api/issues/${key}/move`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const incident = async (key: string) => live.deps().tracker.getIncident?.(key);
  const moves = live.deps().trackerMoves as InMemoryTrackerMoves;
  const writer = live.deps().trackerWriter as InMemoryTrackerWriter;
  const record = async (key: string, body: unknown) =>
    app.request(`/api/incidents/${key}/left-behind`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(body),
    });
  return { app, live, config, move, incident, moves, writer, record };
}

describe('every gate declares the kinds it applies to', () => {
  test('the seven gates for slices apply to exactly the kinds they did, and the eighth to incidents only', () => {
    expect(GATES.map((gate) => [gate.id, [...gate.appliesTo]])).toEqual([
      ['ready-conditions', ['slice']],
      ['column-limit', ['slice', 'spike', 'enabling']],
      ['two-active-slices', ['slice']],
      ['too-big', ['slice']],
      ['health-signals-before-release', ['slice']],
      ['expectation-before-on', ['slice', 'spike', 'enabling']],
      ['learn-decision', ['slice', 'spike', 'enabling']],
      ['incident-leaves-something', ['incident']],
    ]);
  });

  test('what each of the seven says of a slice, a spike and enabling work is what it declares: nothing changed for slices', async () => {
    const { live } = make({
      modules: { specify: true, release: true },
      board: { limits: { ready: null, 'in-build': 1 }, activeSlicesLimit: 1 },
    });
    const deps = live.deps();
    // A slice of the claims team is put in build: its In build is then at its limit of one,
    // and the team has its one active slice.
    await deps.trackerMoves?.moveToStage('CLAIM-2', { stage: 'in-build' }, {
      authorization: async () => 'Basic c2FtcGxlOmRhdGE=',
    } as never);
    deps.tracker.forget?.();
    const all = (await deps.tracker.listSlices({})).slices;
    // A slice with nothing on it: no specification, no card, no expectation, no decision.
    const bare = all.find((slice) => slice.key === 'OPS-7') as Slice;
    const team = all.find((slice) => slice.key === 'CLAIM-2')?.owningTeam ?? null;
    expect(all.find((slice) => slice.key === 'CLAIM-2')?.stage).toBe('in-build');
    for (const stage of ['ready', 'in-build', 'released', 'closed'] as const) {
      for (const kind of ['slice', 'spike', 'enabling'] as const) {
        const slice: Slice = {
          ...bare,
          stage: 'committed',
          owningTeam: 'claims',
          ...(kind === 'slice' ? {} : { kind }),
        };
        const broken = (await brokenGates(deps, { slice, stage, team, sitting: false })).map(
          (gate) => gate.id,
        );
        const declared = gatesGuarding(deps.config, stage)
          .filter((gate) => (gate.appliesTo as readonly string[]).includes(kind))
          .map((gate) => gate.id)
          // Too big asks only of a slice with a card that says so: this one has no card.
          .filter((id) => id !== 'too-big');
        expect(broken, `${kind} to ${stage}`).toEqual(declared);
      }
    }
  });

  test('the incident gate is no slice’s: it guards no stage for a slice, is not among the gates a report names, and is there for an incident’s done stages only where Operate is on', () => {
    const { config } = make({ modules: { release: true, specify: true } });
    for (const stage of STAGES) {
      expect(gatesGuarding(config, stage).map((gate) => gate.id)).not.toContain('incident-leaves-something');
      expect(incidentGatesGuarding(config, stage).map((gate) => gate.id)).toEqual(
        stage === 'released' || stage === 'closed' ? ['incident-leaves-something'] : [],
      );
    }
    expect(gatesThere(config).map((gate) => gate.id)).not.toContain('incident-leaves-something');
    const off = make({ modules: { operate: false } });
    expect(incidentGatesGuarding(off.config, 'closed')).toEqual([]);
  });
});

describe('an incident may be moved from its page to any stage, and is on no board', () => {
  test('any stage to any other; no board has a column for it', () => {
    expect(moveAllowed('in-build', 'closed', 'incident')).toBe(true);
    expect(moveAllowed('closed', 'in-build', 'incident')).toBe(true);
    expect(moveAllowed('closed', 'closed', 'incident')).toBe(false);
    expect(moveTargets('team', 'in-build', 'incident')).toEqual([]);
    // A slice is as it was.
    expect(moveAllowed('in-build', 'closed', 'slice')).toBe(false);
  });
});

describe('moving an incident to its done stage through Rangefinder', () => {
  test('with nothing recorded it asks for a comment, in one confirmation, and never the right-size question or a slice gate; with the comment it moves, and the whole comment is on the ticket', async () => {
    const { move, incident, moves } = make({ modules: { release: true, specify: true } });
    const asked = await move('OPS-1', { toStage: 'closed' });
    expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
    expect(asked.body.gates).toEqual([
      {
        id: 'incident-leaves-something',
        name: 'Incident closed with nothing left behind',
        reason:
          'Nothing is recorded of what this incident left behind: no test, alert, changed instruction, toil item or slice, and no reason why nothing.',
      },
    ]);
    expect(asked.body.rightSize).toBeUndefined();
    expect(asked.body.changed).toBe(false);
    expect((await incident('OPS-1'))?.open).toBe(true);
    const done = await move('OPS-1', {
      toStage: 'closed',
      comment: WHY,
      gates: ['incident-leaves-something'],
    });
    expect(done.status).toBe(200);
    expect(done.body.now).toMatchObject({ key: 'OPS-1', stage: 'closed' });
    expect(await incident('OPS-1')).toMatchObject({ open: false, stage: 'closed' });
    expect((await incident('OPS-1'))?.closedAt).toEqual(expect.any(String));
    // Every word of the comment, as the person's own comment on the incident.
    expect(WHY.length).toBeGreaterThan(400);
    const comments = moves.comments('OPS-1');
    expect(comments).toHaveLength(1);
    expect(comments[0]).toContain('Gate: Incident closed with nothing left behind.');
    expect(comments[0]?.endsWith(`Why: ${WHY}`)).toBe(true);
  });

  test('to Released as well; into In build it is asked nothing at all: no column limit, no size question', async () => {
    const { move, incident } = make({
      modules: { release: true, specify: true },
      board: { askRightSize: true },
    });
    const released = await move('OPS-1', { toStage: 'released' });
    expect(released.body.gates?.map((gate: Body) => gate.id)).toEqual(['incident-leaves-something']);
    // OPS-2 is closed in the sample: back into In build, which is at its limit for slices.
    const back = await move('OPS-2', { toStage: 'in-build' });
    expect(back.status).toBe(200);
    expect((await incident('OPS-2'))?.open).toBe(true);
    expect((await incident('OPS-2'))?.closedAt).toBeNull();
  });

  test('with something recorded, "nothing, because ..." included, it moves with nothing asked; a comment sent all the same is said not to be recorded', async () => {
    const { move, record, incident } = make();
    await record('OPS-1', { kind: 'nothing', value: 'A one-off.' });
    const done = await move('OPS-1', {
      toStage: 'closed',
      comment: 'Why not.',
      gates: ['incident-leaves-something'],
    });
    expect(done.status).toBe(200);
    expect(done.body.beside).toEqual([
      'No gate was broken when the move was made, so your comment was not recorded.',
    ]);
    expect((await incident('OPS-1'))?.open).toBe(false);
  });

  test('a note that cannot be read makes it ask, and says so; a reading that fails makes it ask too', async () => {
    const { move, writer, live } = make();
    await writer.upsertItemNote('OPS-1', {
      marker: LEFT_BEHIND_MARKER,
      text: 'Typed over.',
      actor: { id: 'x', name: 'X', email: 'x@example.test' },
    });
    const asked = await move('OPS-1', { toStage: 'closed' });
    expect(asked.body.gates).toEqual([
      {
        id: 'incident-leaves-something',
        name: 'Incident closed with nothing left behind',
        reason:
          'The note of what this incident left behind cannot be read, so it is not known to have left anything.',
      },
    ]);
    const tracker = live.deps().tracker;
    const real = tracker.getItemNote?.bind(tracker);
    tracker.getItemNote = async () => {
      throw new PortUnavailableError('tracker', new Error('down'));
    };
    const failed = await move('OPS-1', { toStage: 'closed' });
    expect(failed.body.gates).toEqual([
      {
        id: 'incident-leaves-something',
        name: 'Incident closed with nothing left behind',
        reason:
          'Incident closed with nothing left behind could not be checked just now: the tracker could not be read.',
      },
    ]);
    if (real) tracker.getItemNote = real;
  });

  test('a slice moved to Closed is not asked the incident gate, and an incident is not asked a slice’s', async () => {
    const { move } = make({ modules: { release: true } });
    const slice = await move('QUOTE-3', { toStage: 'closed' });
    const ids = (slice.body.gates ?? []).map((gate: Body) => gate.id);
    expect(ids).not.toContain('incident-leaves-something');
    const incident = await move('OPS-1', { toStage: 'closed' });
    expect(incident.body.gates.map((gate: Body) => gate.id)).toEqual(['incident-leaves-something']);
  });

  test('with Operate off the gate does not exist: the incident moves with nothing asked', async () => {
    const { move, incident } = make({ modules: { operate: false } });
    expect((await move('OPS-1', { toStage: 'closed' })).status).toBe(200);
    expect((await incident('OPS-1'))?.open).toBe(false);
  });

  test.each([
    [{}, 'no slice gate guards Closed'],
    [{ release: true }, 'a slice gate guards Closed too'],
  ])(
    'past the bound on readings for gates (%j: %s) an incident is still asked its own gate and no slice\u2019s, and a slice is never asked the incident\u2019s',
    async (modules) => {
      const { move, incident } = make({ modules, perMinute: 3 });
      // Fifteen readings a minute for one person: the next ask reads nothing for the gates.
      for (let n = 0; n < 15; n += 1) await move('OPS-1', { toStage: 'closed' });
      const asked = await move('OPS-1', { toStage: 'closed' });
      expect([asked.status, asked.body.error]).toEqual([409, 'comment_needed']);
      expect(asked.body.gates).toEqual([
        {
          id: 'incident-leaves-something',
          name: 'Incident closed with nothing left behind',
          reason: 'Incident closed with nothing left behind could not be checked just now.',
        },
      ]);
      expect(asked.body.rightSize).toBeUndefined();
      // A slice answering the incident's gate is not let past its own for it.
      const slice = await move('QUOTE-6', {
        toStage: 'closed',
        comment: 'x',
        gates: ['incident-leaves-something'],
      });
      const ids = (slice.body.gates ?? []).map((gate: Body) => gate.id);
      expect(ids).not.toContain('incident-leaves-something');
      if (modules.release) expect([slice.status, ids]).toEqual([409, ['learn-decision']]);
      const done = await move('OPS-1', {
        toStage: 'closed',
        comment: 'Why.',
        gates: ['incident-leaves-something'],
      });
      expect(done.status).toBe(200);
      expect((await incident('OPS-1'))?.open).toBe(false);
    },
  );

  test('a toil item is not moved from here', async () => {
    const { move } = make();
    const refused = await move('TOIL-1', { toStage: 'closed' });
    expect(refused.status).not.toBe(200);
  });
});
