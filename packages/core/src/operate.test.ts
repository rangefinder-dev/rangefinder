import { describe, expect, it } from 'vitest';
import {
  CHANGES_CANNOT_SEE,
  type ChangeLine,
  type ChangesResponse,
  ChangesResponseSchema,
  changesCannotSee,
  changesMarkdown,
  changeWindowStart,
  MAX_CHANGE_LINES,
  orderChanges,
} from './operate.js';

const line = (at: string, over: Partial<ChangeLine> = {}): ChangeLine => ({
  at,
  kind: 'merge',
  what: 'Merged pull request #1 in insurer/claims',
  about: 'Claim for one item (CLAIM-1)',
  url: null,
  ...over,
});

describe('what changed recently', () => {
  it('the window is 24 hours, 3 days or 7 days back from now, and nothing else', () => {
    const now = new Date('2026-11-23T12:00:00.000Z');
    expect(changeWindowStart('24h', now).toISOString()).toBe('2026-11-22T12:00:00.000Z');
    expect(changeWindowStart('3d', now).toISOString()).toBe('2026-11-20T12:00:00.000Z');
    expect(changeWindowStart('7d', now).toISOString()).toBe('2026-11-16T12:00:00.000Z');
  });

  it('lines are listed newest first, only those inside the window, and what does not fit is counted, never dropped silently', () => {
    const since = new Date('2026-11-20T00:00:00.000Z');
    const until = new Date('2026-11-23T00:00:00.000Z');
    const some = [
      line('2026-11-21T10:00:00.000Z', { what: 'b' }),
      line('2026-11-22T10:00:00.000Z', { what: 'a' }),
      line('2026-11-19T23:59:59.000Z', { what: 'too old' }),
      line('2026-11-23T00:00:01.000Z', { what: 'in the future' }),
      line('2026-11-21T10:00:00.000Z', { what: 'c', kind: 'release' }),
    ];
    expect(orderChanges(some, { since, until }).lines.map((one) => one.what)).toEqual(['a', 'b', 'c']);
    const many = Array.from({ length: MAX_CHANGE_LINES + 7 }, (_, n) =>
      line(new Date(since.getTime() + n * 1000).toISOString(), { what: `n${n}` }),
    );
    const cut = orderChanges(many, { since, until });
    expect(cut.lines).toHaveLength(MAX_CHANGE_LINES);
    expect(cut.notShown).toBe(7);
    // The newest are kept: what is not shown is the oldest.
    expect(cut.lines[0]?.what).toBe(`n${MAX_CHANGE_LINES + 6}`);
  });

  it('two releases placed at the same moment (both held at the start of the window) list the newer release day first', () => {
    const since = new Date('2026-11-22T12:00:00.000Z');
    const until = new Date('2026-11-23T12:00:00.000Z');
    const release = (day: string): ChangeLine => ({
      at: since.toISOString(),
      dayOnly: true,
      day,
      kind: 'release',
      what: `Release on ${day}`,
      about: null,
      url: null,
    });
    const ordered = orderChanges([release('2026-11-21'), release('2026-11-22'), release('2026-11-20')], {
      since,
      until,
    });
    expect(ordered.lines.map((line) => line.day)).toEqual(['2026-11-22', '2026-11-21', '2026-11-20']);
  });

  it('a line holds no person: the schema has no field for one, and refuses one that is sent', () => {
    const response: ChangesResponse = {
      team: null,
      window: '24h',
      since: '2026-11-22T12:00:00.000Z',
      generatedAt: '2026-11-23T12:00:00.000Z',
      oldestReadingAt: '2026-11-23T12:00:00.000Z',
      historyHeldMinutes: null,
      lines: [line('2026-11-23T10:00:00.000Z')],
      notShown: 0,
      cannotSee: [...CHANGES_CANNOT_SEE],
      notes: [],
    };
    expect(ChangesResponseSchema.safeParse(response).success).toBe(true);
    const withBy = { ...response, lines: [{ ...response.lines[0], by: 'Ana Lima' }] };
    expect(ChangesResponseSchema.safeParse(withBy).success).toBe(false);
  });

  it('says plainly what it cannot see', () => {
    expect(CHANGES_CANNOT_SEE).toEqual([
      'Deployments: Rangefinder is told of none, so a deployment that changed nothing in the tracker or in source control is not here.',
      'Configuration changed outside these systems: a setting changed by hand, a feature flag switched in a flag service, infrastructure, a secret, a database changed directly.',
      'Merges that mention no slice or task of the board: a merge is found by the ticket key it names.',
    ]);
  });

  it('with a flag service read, no longer says a flag switched in one is not seen, and says what is seen of it; nothing else changes', () => {
    expect(changesCannotSee(null)).toEqual([...CHANGES_CANNOT_SEE]);
    const said = changesCannotSee(null, 'LaunchDarkly');
    expect(said).toHaveLength(3);
    expect(said[0]).toBe(CHANGES_CANNOT_SEE[0]);
    expect(said[2]).toBe(CHANGES_CANNOT_SEE[2]);
    expect(said[1]).not.toContain('a feature flag switched in a flag service');
    expect(said[1]).toContain(
      'A flag switched in LaunchDarkly is listed only for a flag named on a slice here',
    );
  });

  it('a flag change is a line of its own kind, ordered after a recorded step at the same moment', () => {
    const at = '2026-11-23T10:00:00.000Z';
    const line = (kind: ChangeLine['kind'], what: string): ChangeLine => ({
      at,
      kind,
      what,
      about: null,
      url: null,
    });
    const ordered = orderChanges([line('released', 'c'), line('flag-change', 'b'), line('flag-step', 'a')], {
      since: new Date('2026-11-23T00:00:00.000Z'),
      until: new Date('2026-11-24T00:00:00.000Z'),
    });
    expect(ordered.lines.map((one) => one.what)).toEqual(['a', 'b', 'c']);
  });

  it('copies as Markdown: the window, each line with its time, what and what it is about, the link written out, and what cannot be seen', () => {
    const text = changesMarkdown({
      team: 'claims',
      window: '3d',
      since: '2026-11-20T12:00:00.000Z',
      generatedAt: '2026-11-23T12:00:00.000Z',
      oldestReadingAt: '2026-11-23T12:00:00.000Z',
      historyHeldMinutes: null,
      lines: [
        line('2026-11-23T10:05:00.000Z', { url: 'https://github.example.com/insurer/claims/pull/1' }),
        line('2026-11-22T00:00:00.000Z', {
          kind: 'release',
          what: 'Release 2026.11 [x](y) released',
          about: null,
          dayOnly: true,
        }),
      ],
      notShown: 3,
      cannotSee: ['Deployments.'],
      notes: ['Source control is not connected, so merges are not listed.'],
    });
    expect(text).toBe(
      [
        '# What changed recently: the last 3 days, claims',
        '',
        'From 2026-11-20 12:00 UTC to 2026-11-23 12:00 UTC. Newest first.',
        '',
        '- 2026-11-23 10:05 UTC: Merged pull request #1 in insurer/claims. Claim for one item \\(CLAIM-1\\). <https://github.example.com/insurer/claims/pull/1>',
        '- 2026-11-22: Release 2026.11 \\[x\\]\\(y\\) released.',
        '',
        '3 older changes are not shown.',
        '',
        'Notes:',
        '- Source control is not connected, so merges are not listed.',
        '',
        'What this cannot see:',
        '- Deployments.',
        '',
      ].join('\n'),
    );
  });
});
