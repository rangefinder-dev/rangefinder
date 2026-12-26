import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

// Loaded by a computed path: the script is plain Node outside any package's tsconfig.
const path = fileURLToPath(new URL('../../../scripts/coverage.mjs', import.meta.url));
const script = (await import(/* @vite-ignore */ path)) as {
  aggregate(
    summary: unknown,
    root: string,
  ): {
    packages: Record<string, { pct: number; covered: number; total: number }>;
    overall: { pct: number; covered: number; total: number };
  };
  compare(
    current: { overall: { pct: number } },
    baseline: { overall: { linePct: number } },
  ): { ok: boolean; floor: number };
  render(result: unknown): string;
};

const lines = (covered: number, total: number) => ({
  lines: { covered, total, pct: total ? (covered / total) * 100 : 100 },
});

test('lines are summed per package from the files under packages/, and anything else is ignored', () => {
  const root = '/repo';
  const got = script.aggregate(
    {
      total: lines(1, 1),
      '/repo/packages/core/src/a.ts': lines(8, 10),
      '/repo/packages/core/src/b.ts': lines(2, 10),
      '/repo/packages/web/src/c.tsx': lines(10, 10),
      '/repo/scripts/coverage.mjs': lines(0, 50),
      '/elsewhere/packages/x/src/d.ts': lines(0, 50),
    },
    root,
  );
  expect(got.packages.core).toMatchObject({ covered: 10, total: 20, pct: 50 });
  expect(got.packages.web?.pct).toBe(100);
  expect(got.overall).toMatchObject({ covered: 20, total: 30, pct: 66.67 });
});

test('an empty report is 100 per cent of nothing, not a division by zero', () => {
  expect(script.aggregate({}, '/repo').overall.pct).toBe(100);
});

test.each([
  [90, 88, true],
  [90, 87.99, false],
  [90, 95, true],
  [90, 0, false],
])('a baseline of %s accepts %s as %s: the floor is two points down', (baseline, current, ok) => {
  const got = script.compare({ overall: { pct: current } }, { overall: { linePct: baseline } });
  expect(got.floor).toBe(baseline - 2);
  expect(got.ok).toBe(ok);
});

test('the report lists the weakest package first and names the largest uncovered files', () => {
  const result = script.aggregate(
    {
      '/r/packages/a/src/x.ts': lines(10, 100),
      '/r/packages/b/src/y.ts': lines(99, 100),
    },
    '/r',
  );
  const text = script.render({ ...result, files: (result as unknown as { files: unknown[] }).files });
  expect(text.indexOf('| a |')).toBeLessThan(text.indexOf('| b |'));
  expect(text).toContain('packages/a/src/x.ts');
});
