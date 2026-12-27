import { fileURLToPath } from 'node:url';
import {
  InMemorySourceControl,
  InMemoryTracker,
  sampleData,
  sampleSourceControl,
} from '@rangefinder-dev/adapter-memory';
import { ConfigError, type RangefinderConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { ReadyConditionSchema, SpecificationSchema } from '@rangefinder-dev/core';
import { describe, expect, test } from 'vitest';
import { type CheckParts, checkSetup, formatCheck } from './check.js';
import { type Io, run } from './main.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const SPECIFY = fileURLToPath(new URL('../../../config/demo.specify.yaml', import.meta.url));

function io(config = SPECIFY) {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = { out: (l) => out.push(l), err: (l) => err.push(l), env: { RANGEFINDER_CONFIG: config } };
  return { out, err, value };
}

describe('rangefinder specify show', () => {
  test('prints the specification as people read it, and the ready conditions', async () => {
    const t = io();
    expect(await run(['specify', 'show', 'CLAIM-1'], t.value)).toBe(0);
    const text = t.out.join('\n');
    expect(text).toMatch(/^Specification of CLAIM-1/);
    expect(text).toMatch(
      /CLAIM-1-E1 {2}\(from the ticket's description\)\n {4}Given a policy holder with an active policy\n {4}When .*\n {4}Then /,
    );
    expect(text).toMatch(/Out of scope\n {2}- Automatic approval of small claims.*\(later: CLAIM-2\)/);
    expect(text).toMatch(
      /Open questions\n {2}- Q1 What is the largest amount.*\n {4}Who would know: Head of claims\. Its answer would change what gets built\./,
    );
    expect(text).toMatch(/Ready to build\?\n {2}Not met {2}No three-perspectives session has been held\./);
    expect(text).toMatch(/ {2}Met {6}1 line says what this slice will not do\./);
    // The sample says why on some lines and not on others: a why is printed under its line.
    expect(text).toMatch(
      /CLAIM-1-E1 .*\n {4}Given .*\n {4}When .*\n {4}Then .*\n {4}Why: A claim nobody can find again/,
    );
    expect(text).toMatch(/\(later: CLAIM-2\)\n {4}Why: Approving without a person needs/);
    expect(text.match(/^ {4}Why: /gm)).toHaveLength(2);
    expect(text).toMatch(/ {2}Met {6}2 of 3 lines say why they are there\./);
    // Nothing that is empty is printed.
    expect(text).not.toMatch(/Decision log|Sessions/);
  });

  test('a session says who was named for each view and who recorded it', async () => {
    const { applySpecOperation, SpecOperationSchema, startSpecification } = await import(
      '@rangefinder-dev/core'
    );
    const { specLines } = await import('./specify-commands.js');
    const started = startSpecification({ key: 'CLAIM-9', examples: [] });
    if (!started.ok) throw new Error(started.reason);
    let spec = started.spec;
    for (const op of [
      { type: 'start-session', business: 'Ana', technical: 'Ben', testing: 'Cy' },
      { type: 'end-session' },
    ]) {
      const done = applySpecOperation(spec, SpecOperationSchema.parse(op), {
        actor: 'Dee',
        now: new Date('2026-11-25T00:00:00Z'),
      });
      if (!done.ok) throw new Error(done.reason);
      spec = done.spec;
    }
    expect(specLines(spec).join('\n')).toContain(
      '2026-11-25  business Ana, technical Ben, testing Cy (names as typed; recorded by Dee): no changes to the draft',
    );
  });

  test('a decision that was replaced is still printed as it was written, and says it was replaced', async () => {
    const { applySpecOperation, SpecOperationSchema, startSpecification } = await import(
      '@rangefinder-dev/core'
    );
    const { specLines } = await import('./specify-commands.js');
    const started = startSpecification({ key: 'CLAIM-9', examples: [] });
    if (!started.ok) throw new Error(started.reason);
    let spec = started.spec;
    const ops = [
      ['2026-11-24T00:00:00Z', { type: 'add-decision', what: 'Cap at 500', why: 'Pilot' }],
      ['2026-11-26T00:00:00Z', { type: 'add-decision', what: 'No cap', why: '', replaces: 'D1' }],
    ] as const;
    for (const [at, op] of ops) {
      const done = applySpecOperation(spec, SpecOperationSchema.parse(op), {
        actor: 'Dee',
        now: new Date(at),
      });
      if (!done.ok) throw new Error(done.reason);
      spec = done.spec;
    }
    const lines = specLines(spec);
    expect(lines.slice(lines.indexOf('Decision log') + 1, lines.indexOf('Decision log') + 3)).toEqual([
      '  2026-11-24  Cap at 500 Why: Pilot (Dee) [replaced on 2026-11-26 by a later decision]',
      '  2026-11-26  No cap No reason given. (Dee)',
    ]);
  });

  test('--json gives the specification and the conditions in the API’s shapes', async () => {
    const t = io();
    expect(await run(['specify', 'show', 'CLAIM-1', '--json'], t.value)).toBe(0);
    const body = JSON.parse(t.out.join('\n')) as { specification: unknown; conditions: unknown[] };
    expect(SpecificationSchema.parse(body.specification).sliceKey).toBe('CLAIM-1');
    expect(body.conditions.map((c) => ReadyConditionSchema.parse(c).id)).toEqual([
      'perspectives',
      'examples',
      'out-of-scope',
      'open-questions',
      'scenarios',
      'why',
      'design',
      'solution-design',
    ]);
  });

  test('a slice with none says so and where its examples are read from', async () => {
    const t = io();
    expect(await run(['specify', 'show', 'CLAIM-2'], t.value)).toBe(0);
    expect(t.out.join('\n')).toMatch(
      /CLAIM-2 has no specification\. Its examples are the 1 in the ticket's description\./,
    );
  });
});

describe('rangefinder specify check', () => {
  test('prints the eight conditions with their reasons, and exits 0: it advises', async () => {
    const t = io();
    expect(await run(['specify', 'check', 'CLAIM-1'], t.value)).toBe(0);
    expect(t.out).toHaveLength(10);
    expect(t.out[0]).toBe('CLAIM-1 is not ready to build: 3 of the 8 ready conditions are not met.');
    expect(t.out.filter((line) => /^ {2}Not met {2}/.test(line))).toHaveLength(3);
    // The last two come from the slice's shape note: the sample slice has a design and a solution design.
    expect(t.out.slice(7, 9)).toEqual([
      '  Met      A design is linked: Receipt photo screens.',
      '  Met      A solution design is linked: Photo upload, solution design.',
    ]);
    expect(t.out.at(-1)).toBe('This advises. Nothing is blocked or moved by it.');
  });

  test('says when the item is a spike or enabling work, and that the ready conditions do not apply', async () => {
    const spike = io();
    expect(await run(['specify', 'check', 'CLAIM-15'], spike.value)).toBe(0);
    expect(spike.out[0]).toBe(
      'CLAIM-15 is a spike, not a slice: the ready conditions do not apply to it. They are listed for reference.',
    );
    expect(spike.out.join('\n')).not.toMatch(/is not ready to build/);
    expect(spike.out.at(-1)).toBe('This advises. Nothing is blocked or moved by it.');
    const enabling = io();
    expect(await run(['specify', 'check', 'CLAIM-16'], enabling.value)).toBe(0);
    expect(enabling.out[0]).toBe(
      'CLAIM-16 is enabling work, not a slice: the ready conditions do not apply to it. They are listed for reference.',
    );
    const json = io();
    expect(await run(['specify', 'check', 'CLAIM-15', '--json'], json.value)).toBe(0);
    expect(JSON.parse(json.out.join('\n'))).toMatchObject({
      sliceKey: 'CLAIM-15',
      kind: 'spike',
      applies: false,
    });
    const slice = io();
    expect(await run(['specify', 'check', 'CLAIM-1', '--json'], slice.value)).toBe(0);
    expect(JSON.parse(slice.out.join('\n'))).toMatchObject({ kind: 'slice', applies: true });
  });

  test('--json prints the conditions', async () => {
    const t = io();
    expect(await run(['specify', 'check', 'CLAIM-1', '--json'], t.value)).toBe(0);
    const body = JSON.parse(t.out.join('\n')) as { sliceKey: string; ready: boolean; conditions: unknown[] };
    expect(body).toMatchObject({ sliceKey: 'CLAIM-1', ready: false });
    expect(body.conditions).toHaveLength(8);
  });

  test('works with the module off too: it only reads', async () => {
    const t = io(DEMO);
    expect(await run(['specify', 'check', 'CLAIM-2'], t.value)).toBe(0);
    expect(t.out[0]).toBe('CLAIM-2 is not ready to build: 8 of the 8 ready conditions are not met.');
  });

  test('exit codes are those of plan check: 5 for a slice that is not there, 2 for bad usage', async () => {
    const missing = io();
    expect(await run(['specify', 'check', 'NOPE-1'], missing.value)).toBe(5);
    expect(missing.err).toEqual(['Slice NOPE-1 was not found.']);
    expect(await run(['specify'], io().value)).toBe(2);
    expect(await run(['specify', 'approve', 'CLAIM-1'], io().value)).toBe(2);
    expect(await run(['specify', 'check'], io().value)).toBe(2);
    expect(await run(['specify', 'check', 'A', 'B'], io().value)).toBe(2);
  });
});

describe('rangefinder check, of Specify', () => {
  const config = (overrides: Record<string, unknown> = {}): RangefinderConfig =>
    RangefinderConfigSchema.parse({
      modules: { plan: true, review: false, boardSummary: true, specify: true },
      tracker: { kind: 'memory' },
      identity: { kind: 'local', user: { id: 'u', name: 'Ada', email: 'ada@example.test' } },
      ...overrides,
    });
  const parts = (given: RangefinderConfig, overrides: Partial<CheckParts> = {}): CheckParts => ({
    config: given,
    configPath: '/etc/rangefinder/config.yaml',
    tracker: () => ({ tracker: new InMemoryTracker(sampleData()), trackerWriter: null }),
    sourceControl: () => new InMemorySourceControl(sampleSourceControl()),
    agent: () => null,
    notifier: () => null,
    ...overrides,
  });
  const documents = {
    kind: 'confluence',
    baseUrl: 'https://docs.example.test',
    emailEnv: 'DOCS_EMAIL',
    tokenEnv: 'DOCS_TOKEN',
    allowedSpaces: ['CLAIMS', 'ARCH'],
  };
  const configLines = async (given: RangefinderConfig, overrides: Partial<CheckParts> = {}) => {
    const report = await checkSetup(parts(given, overrides));
    const found = report.sections.find((s) => s.name === 'config');
    return {
      report,
      lines: found?.lines ?? [],
      problems: found?.problems ?? [],
      text: formatCheck(report).join('\n'),
    };
  };

  test('says nothing of it when the config says nothing of it', async () => {
    const { text } = await configLines(
      RangefinderConfigSchema.parse({
        modules: { plan: true, review: false, boardSummary: true },
        tracker: { kind: 'memory' },
        identity: { kind: 'local', user: { id: 'u', name: 'Ada', email: 'ada@example.test' } },
      }),
    );
    // The one line that names Specifying is the shaping limit's: a stage of the board, not the module.
    const rest = text.replace(/^.*Shaping limit:.*$/m, '');
    expect(rest).not.toMatch(/[Ss]pecif|documents|Confluence/);
  });

  test('reports the module, that nothing is counted without a store, and that links are not read', async () => {
    const { lines, text } = await configLines(config());
    expect(text).toMatch(/Modules on: plan, boardSummary, specify\./);
    expect(lines).toContain(
      "Specify: on. A specification is kept as a note on the slice's ticket (two when one will not hold it), and a slice read on its own carries its examples where it has one.",
    );
    expect(lines).toContain(
      'Specify: no agent is configured, so "Gather from sources" is not offered. Everything else works.',
    );
    expect(lines).toContain(
      'Specify: no documents are configured, so links to pages are not read. Pasted text and uploads are.',
    );
  });

  test('reports the documents config, whose account it is, and the limits and where they are counted', async () => {
    const { lines, problems } = await configLines(
      config({
        documents,
        specify: { limits: { perPersonPerDay: 5, perDay: 40 } },
        agent: { kind: 'api', provider: 'anthropic', model: 'some-model', apiKeyEnv: 'KEY' },
        admins: ['ada@example.test'],
        store: { path: '/data/store.db', keyEnv: 'STORE_KEY' },
        demo: false,
      }),
      { documents: () => ({ fetchPage: async () => ({ title: '', text: '', url: '' }) }) },
    );
    expect(problems).toEqual([]);
    expect(lines).toContain(
      'Specify: pages are read from Confluence at https://docs.example.test, spaces CLAIMS, ARCH, with the one account named by documents.emailEnv and documents.tokenEnv. Anyone who can use Specify can have text pulled from those spaces: list only spaces every user may read. The Documents section of this check asks which of them the account can see.',
    );
    expect(lines).toContain(
      'Specify: gathering is limited to 5 a day for one person and 40 a day for everyone (specify.limits), counted in the store.',
    );
  });

  test('a documents secret that is not set is a problem that names the variable', async () => {
    const { report, problems } = await configLines(config({ documents }), {
      documents: () => {
        throw new ConfigError(
          'The environment variable DOCS_TOKEN (named by documents.tokenEnv) is not set.',
        );
      },
    });
    expect(report.ok).toBe(false);
    expect(problems).toEqual([
      {
        message: 'The environment variable DOCS_TOKEN (named by documents.tokenEnv) is not set.',
        fix: 'Set it in the environment Rangefinder runs in, then run the check again.',
      },
    ]);
  });

  test('says when limits or documents are set and cannot take effect', async () => {
    const off = await configLines(
      RangefinderConfigSchema.parse({
        modules: { plan: true, review: false, boardSummary: true },
        tracker: { kind: 'memory' },
        identity: { kind: 'local', user: { id: 'u', name: 'Ada', email: 'ada@example.test' } },
        documents,
      }),
    );
    expect(off.lines).toContain('Note: documents is set but modules.specify is off, so no page is read.');
    const uncounted = await configLines(config({ specify: { limits: { perDay: 9 } } }));
    expect(uncounted.lines).toContain(
      'Note: specify.limits is set but there is no store, so gatherings are not counted and the limits have no effect. Set "store" (docs/settings.md).',
    );
  });

  test('through the command: the sample config for Specify checks clean', async () => {
    const t = io();
    expect(await run(['check'], t.value)).toBe(0);
    expect(t.out.join('\n')).toMatch(/Specify: on\./);
  });
});
