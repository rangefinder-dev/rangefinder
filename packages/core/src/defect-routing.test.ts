import { describe, expect, it } from 'vitest';
import {
  DEFECT_SHARE_ADVICE,
  DefectSuggestionSchema,
  defectShareAdvice,
  repoOwners,
  suggestTeam,
} from './defect-routing.js';

const slice = (key: string, owningTeam: string | null) => ({ key, owningTeam });
const task = (sliceKey: string, repo: string | null) => ({ sliceKey, repo });

const owners = repoOwners(
  [slice('S-1', 'claims'), slice('S-2', 'claims'), slice('S-3', 'sales'), slice('S-4', null)],
  [
    task('S-1', 'acme/quote-service'),
    task('S-2', 'claims-web'),
    task('S-3', 'acme/pricing-engine'),
    task('S-3', 'shared-lib'),
    task('S-1', 'shared-lib'),
    task('S-4', 'orphan-repo'),
    task('S-1', null),
  ],
);

describe('the routing suggestion for a defect with no owning team', () => {
  it('suggests the team whose slices have tasks in the repo the title names, and says why', () => {
    const made = suggestTeam('Quote total wrong in quote-service when a rider is added', owners);
    expect(made).toEqual({
      team: 'claims',
      repo: 'acme/quote-service',
      why: 'The title names the repo acme/quote-service, which only claims has tasks in.',
    });
    expect(DefectSuggestionSchema.safeParse(made).success).toBe(true);
  });

  it('matches a repo by its full name too, whatever the case, and by whole words only', () => {
    expect(suggestTeam('Crash in ACME/Pricing-Engine on load', owners)?.team).toBe('sales');
    expect(suggestTeam('Crash in pricing-engines', owners)).toBeNull();
    expect(suggestTeam('The pricing engine is slow', owners)).toBeNull();
  });

  it('never suggests when two teams work in the repo, or the title names repos of two teams', () => {
    expect(suggestTeam('Broken in shared-lib', owners)).toBeNull();
    expect(suggestTeam('quote-service and pricing-engine disagree', owners)).toBeNull();
  });

  it('suggests when a title names two repos of the same team', () => {
    expect(suggestTeam('quote-service calls claims-web wrongly', owners)?.team).toBe('claims');
  });

  it('ignores a repo that no team owns, a title that names none, and a repo name too short to tell from a word', () => {
    expect(suggestTeam('Fails in orphan-repo', owners)).toBeNull();
    expect(suggestTeam('Nothing named here', owners)).toBeNull();
    const short = repoOwners([slice('S-1', 'claims')], [task('S-1', 'web')]);
    expect(suggestTeam('The web page is blank', short)).toBeNull();
  });

  it('runs no pattern on the title: a title full of pattern characters is only text', () => {
    expect(suggestTeam('(((.*+?[ quote-service ]{9999}\\', owners)?.team).toBe('claims');
    expect(suggestTeam('x'.repeat(100_000), owners)).toBeNull();
  });

  it('is never by person: the suggestion has a team and a repo and nothing else', () => {
    expect(
      DefectSuggestionSchema.safeParse({ team: 'claims', repo: 'r', why: 'w', who: 'Ada' }).success,
    ).toBe(false);
  });
});

describe('false positives', () => {
  const plain = repoOwners(
    [slice('S-1', 'claims')],
    [task('S-1', 'acme/core'), task('S-1', 'acme/quote-service')],
  );

  it('does not take an ordinary word for a short repo name', () => {
    expect(suggestTeam('Fix core logic', plain)).toBeNull();
  });

  it('still takes the full owner/repo form, even for a short name', () => {
    expect(suggestTeam('Fix acme/core logic', plain)?.repo).toBe('acme/core');
  });

  it('finds a repo named inside a longer path', () => {
    expect(suggestTeam('NPE in acme/quote-service/src/main.ts', plain)?.repo).toBe('acme/quote-service');
    expect(suggestTeam('NPE in quote-service/src/main.ts', plain)?.repo).toBe('acme/quote-service');
  });
});

describe('the defect-share advice', () => {
  it('says defects in progress exceed slices in progress, with both counts, when they do', () => {
    expect(defectShareAdvice({ defects: 3, slices: 2 })).toEqual({
      defects: 3,
      slices: 2,
      advice: DEFECT_SHARE_ADVICE(3, 2),
    });
    expect(DEFECT_SHARE_ADVICE(3, 2)).toMatch(/^Defects in progress \(3\) exceed slices in progress \(2\)/);
  });

  it('says nothing when they are equal or fewer, or there are no defects', () => {
    expect(defectShareAdvice({ defects: 2, slices: 2 })?.advice ?? null).toBeNull();
    expect(defectShareAdvice({ defects: 1, slices: 2 })?.advice ?? null).toBeNull();
    expect(defectShareAdvice({ defects: 0, slices: 0 })?.advice ?? null).toBeNull();
  });

  it('is advice and not a rule: it never says stop or must', () => {
    expect(DEFECT_SHARE_ADVICE(5, 1)).not.toMatch(/\b(must|stop|forbid|block)/i);
  });
});
