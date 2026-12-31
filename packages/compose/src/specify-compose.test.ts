import { fileURLToPath } from 'node:url';
import { ConfluenceDocuments } from '@rangefinder-dev/adapter-confluence';
import { InMemoryTracker } from '@rangefinder-dev/adapter-memory';
import { readSpecification } from '@rangefinder-dev/specify';
import { describe, expect, it } from 'vitest';
import { compose } from './compose.js';
import { ConfigError, loadConfig, RangefinderConfigSchema } from './config.js';

const DEMO = fileURLToPath(new URL('../../../config/demo.yaml', import.meta.url));
const SPECIFY_DEMO = fileURLToPath(new URL('../../../config/demo.specify.yaml', import.meta.url));
const demo = () => loadConfig(DEMO);
const documents = {
  kind: 'confluence',
  baseUrl: 'https://docs.example.test',
  emailEnv: 'DOCS_EMAIL',
  tokenEnv: 'DOCS_TOKEN',
  allowedSpaces: ['CLAIMS'],
};
const parse = (extra: Record<string, unknown>) =>
  RangefinderConfigSchema.safeParse({
    modules: { plan: true, review: false, boardSummary: true },
    tracker: { kind: 'memory' },
    identity: { kind: 'local', user: { id: 'a', name: 'A', email: 'a@example.test' } },
    ...extra,
  });

describe('the config for Specify', () => {
  it('leaves a config that says nothing of it exactly as it was', () => {
    const config = demo();
    expect(config.modules).toEqual({ plan: false, review: true, boardSummary: true });
    expect(config).not.toHaveProperty('documents');
    expect(config).not.toHaveProperty('specify');
  });

  it('takes modules.specify, documents and specify.limits, each strict', () => {
    const ok = parse({
      modules: { plan: true, review: false, boardSummary: true, specify: true },
      documents,
      specify: { limits: { perPersonPerDay: 5 } },
    });
    expect(ok.success).toBe(true);
    expect(ok.data?.modules.specify).toBe(true);
    expect(ok.data?.documents).toMatchObject({
      kind: 'confluence',
      allowedSpaces: ['CLAIMS'],
      timeoutSeconds: 15,
    });
    expect(ok.data?.specify).toEqual({
      limits: { perPersonPerDay: 5, perDay: 200 },
      linksCheckedWithinDays: 90,
      questionWaitDays: null,
      authorityAtCommitment: false,
      terms: [],
      termsModelPass: false,
    });
    expect(parse({ specify: {} }).data?.specify).toEqual({
      limits: { perPersonPerDay: 30, perDay: 200 },
      linksCheckedWithinDays: 90,
      questionWaitDays: null,
      authorityAtCommitment: false,
      terms: [],
      termsModelPass: false,
    });
    // R7: both new settings are off unless set, and are checked like the others.
    expect(parse({ specify: { questionWaitDays: 7 } }).data?.specify?.questionWaitDays).toBe(7);
    expect(parse({ specify: { questionWaitDays: 0 } }).success).toBe(false);
    expect(parse({ specify: { authorityAtCommitment: true } }).data?.specify?.authorityAtCommitment).toBe(
      true,
    );
    expect(parse({ specify: { authorityAtCommitment: 'yes' } }).success).toBe(false);
    // The business terms: each a term, one meaning and the words not to use; the model pass is off unless set.
    const termed = parse({
      specify: {
        terms: [{ term: 'claim', meaning: 'A request to be paid.', notThese: ['case'] }],
        termsModelPass: true,
      },
    });
    expect(termed.data?.specify?.terms).toEqual([
      { term: 'claim', meaning: 'A request to be paid.', notThese: ['case'] },
    ]);
    expect(termed.data?.specify?.termsModelPass).toBe(true);
    expect(parse({ specify: { terms: [{ term: 'claim\nmore', meaning: 'x' }] } }).success).toBe(false);
    expect(parse({ specify: { terms: [{ term: 'claim', meaning: 'x', extra: 1 }] } }).success).toBe(false);
    expect(
      parse({ specify: { terms: [{ term: 'claim', meaning: 'x' }] } }).data?.specify?.terms[0]?.notThese,
    ).toEqual([]);
    // B2: the number of days a linked document may go unchecked; null turns the advice off.
    expect(
      parse({ specify: { linksCheckedWithinDays: null } }).data?.specify?.linksCheckedWithinDays,
    ).toBeNull();
    expect(parse({ specify: { linksCheckedWithinDays: 0 } }).success).toBe(false);
    // Reading links: off unless hosts are listed, only exact host names, bounded.
    expect(parse({ specify: {} }).data?.specify?.linkReading).toBeUndefined();
    expect(
      parse({ specify: { linkReading: { hosts: ['Wiki.Example.COM'] } } }).data?.specify?.linkReading,
    ).toEqual({
      hosts: ['wiki.example.com'],
      timeoutSeconds: 5,
      maxBytes: 65_536,
      maxLinks: 20,
      cacheMinutes: 60,
    });
    for (const bad of [
      { hosts: ['wiki.example.com:8443'] },
      { hosts: ['https://wiki.example.com'] },
      { hosts: ['wiki.example.com/page'] },
      { hosts: ['*.example.com'] },
      { hosts: ['localhost'] },
      { hosts: ['wiki.example.com'], timeoutSeconds: 0 },
      { hosts: ['wiki.example.com'], timeoutSeconds: 31 },
      { hosts: ['wiki.example.com'], maxBytes: 10_000_000 },
      { hosts: ['wiki.example.com'], maxLinks: 500 },
      { hosts: ['wiki.example.com'], follow: true },
    ]) {
      expect(parse({ specify: { linkReading: bad } }).success, JSON.stringify(bad)).toBe(false);
    }
    for (const bad of [
      { documents: { ...documents, kind: 'sharepoint' } },
      { documents: { ...documents, allowedSpaces: [] } },
      { documents: { ...documents, tokenEnv: 'a-pasted-token!' } },
      { documents: { ...documents, follow: true } },
      { specify: { limits: { perDay: 0 } } },
      { specify: { limit: {} } },
      { modules: { plan: true, review: false, boardSummary: true, specify: 'yes' } },
    ]) {
      expect(parse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('the sample config for it loads, with the module on', () => {
    expect(loadConfig(SPECIFY_DEMO).modules.specify).toBe(true);
  });

  it('the example config for a real deployment loads: Confluence, limits, a store', () => {
    const example = loadConfig(
      fileURLToPath(new URL('../../../config/example.specify.yaml', import.meta.url)),
    );
    expect(example.modules.specify).toBe(true);
    expect(example.documents).toMatchObject({ kind: 'confluence', emailEnv: 'RANGEFINDER_CONFLUENCE_EMAIL' });
    expect(example.documents?.allowedSpaces.length).toBeGreaterThan(0);
    expect(example.specify?.limits).toEqual({ perPersonPerDay: 20, perDay: 100 });
    expect(example.store).toBeDefined();
    expect(example.demo).toBe(false);
  });
});

describe('compose with Specify', () => {
  it('with the module off: the tracker is the tracker, nothing is seeded, and there are no documents', async () => {
    const deps = compose(demo());
    expect(deps.tracker).toBeInstanceOf(InMemoryTracker);
    expect(await readSpecification(deps.tracker, 'CLAIM-1')).toEqual({ state: 'none' });
    expect(deps.documents ?? null).toBeNull();
  });

  it('with the module on and sample data: claims slice 1 has the book’s specification', async () => {
    const deps = compose({ ...demo(), modules: { ...demo().modules, specify: true } });
    const kept = await readSpecification(deps.tracker, 'CLAIM-1');
    if (kept.state !== 'kept') throw new Error('expected the sample specification');
    expect(kept.spec.examples.map((e) => e.id)).toEqual(['CLAIM-1-E1', 'CLAIM-1-E2']);
    expect(kept.spec.openQuestions).toHaveLength(1);
    expect(kept.spec.openQuestions[0]).toMatchObject({ state: 'open', changesBuild: true });
    expect(kept.spec.outOfScope.map((o) => o.text).join(' ')).toMatch(/[Aa]utomatic approval/);
    // And the slice is read with those examples, by everything that reads a slice.
    const slice = await deps.tracker.getSlice('CLAIM-1');
    expect(slice?.examples.map((e) => e.id)).toEqual(['CLAIM-1-E1', 'CLAIM-1-E2']);
    // Other slices have none.
    expect(await readSpecification(deps.tracker, 'CLAIM-2')).toEqual({ state: 'none' });
  });

  it('builds the documents adapter from the config, with secrets from the environment by name', () => {
    const config = { ...demo(), documents: parse({ documents }).data?.documents };
    const deps = compose(config as ReturnType<typeof demo>, {
      DOCS_EMAIL: 'bot@example.test',
      DOCS_TOKEN: 'tok-secret',
    });
    expect(deps.documents).toBeInstanceOf(ConfluenceDocuments);
    let thrown: unknown;
    try {
      compose(config as ReturnType<typeof demo>, { DOCS_EMAIL: 'bot@example.test' });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ConfigError);
    expect((thrown as Error).message).toBe(
      'The environment variable DOCS_TOKEN (named by documents.tokenEnv) is not set.',
    );
  });
});
