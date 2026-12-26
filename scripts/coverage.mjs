#!/usr/bin/env node
// Coverage report. `pnpm coverage` runs vitest with v8 coverage, prints line coverage per package and the
// weakest files, writes coverage/summary.md (and the job summary on CI), and compares the overall line
// coverage with coverage-baseline.json.
//
//   pnpm coverage                 whole suite, report only
//   pnpm coverage --check         also fail if overall lines drop more than 2 points below the baseline
//   pnpm coverage --update        write the current numbers to coverage-baseline.json
//   pnpm coverage core server     only those packages (their own tests); slower runs are skipped
//
// Per-package runs measure what that package's own tests cover, so they are lower than the whole-suite number.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const TOLERANCE_POINTS = 2;

/** Aggregate a coverage-summary.json object into per-package line totals. Pure, so it is unit tested. */
export function aggregate(summary, root) {
  const packages = {};
  const files = [];
  for (const [file, data] of Object.entries(summary)) {
    if (file === 'total') continue;
    const rel = relative(root, file).split(sep).join('/');
    const m = /^packages\/([^/]+)\//.exec(rel);
    if (!m) continue;
    const name = m[1];
    const p = packages[name] ?? { covered: 0, total: 0 };
    packages[name] = p;
    p.covered += data.lines.covered;
    p.total += data.lines.total;
    files.push({
      file: rel,
      pct: data.lines.pct,
      uncovered: data.lines.total - data.lines.covered,
      total: data.lines.total,
    });
  }
  let covered = 0;
  let total = 0;
  for (const p of Object.values(packages)) {
    covered += p.covered;
    total += p.total;
    p.pct = p.total === 0 ? 100 : round((p.covered / p.total) * 100);
  }
  return {
    packages,
    files,
    overall: { covered, total, pct: total === 0 ? 100 : round((covered / total) * 100) },
  };
}

/** Decide whether the overall line coverage is acceptable against the committed baseline. */
export function compare(current, baseline, tolerance = TOLERANCE_POINTS) {
  const floor = round(baseline.overall.linePct - tolerance);
  return {
    ok: current.overall.pct >= floor,
    floor,
    baseline: baseline.overall.linePct,
    current: current.overall.pct,
  };
}

export function render(result) {
  const rows = Object.entries(result.packages).sort((a, b) => a[1].pct - b[1].pct);
  const lines = ['| package | lines | covered/total |', '| --- | ---: | ---: |'];
  for (const [name, p] of rows) lines.push(`| ${name} | ${p.pct}% | ${p.covered}/${p.total} |`);
  lines.push(
    `| **overall** | **${result.overall.pct}%** | ${result.overall.covered}/${result.overall.total} |`,
  );
  const weak = result.files
    .filter((f) => f.uncovered >= 15)
    .sort((a, b) => b.uncovered - a.uncovered)
    .slice(0, 15);
  lines.push(
    '',
    'Largest uncovered line counts:',
    '',
    '| file | lines | uncovered |',
    '| --- | ---: | ---: |',
  );
  for (const f of weak) lines.push(`| ${f.file} | ${f.pct}% | ${f.uncovered} |`);
  return lines.join('\n');
}

function round(n) {
  return Math.round(n * 100) / 100;
}

function main(argv) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const flags = argv.filter((a) => a.startsWith('--'));
  const pkgs = argv.filter((a) => !a.startsWith('--'));
  const dir = join(root, 'coverage');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const args = [
    'vitest',
    'run',
    '--coverage',
    '--coverage.reporter=json-summary',
    '--coverage.reporter=text-summary',
  ];
  if (pkgs.length > 0) {
    args.push(
      `--coverage.include=packages/${pkgs.length > 1 ? `{${pkgs.join(',')}}` : pkgs[0]}/src/**/*.{ts,tsx}`,
      ...pkgs.map((p) => `packages/${p}/`),
    );
  }
  const run = spawnSync('npx', args, { cwd: root, stdio: 'inherit' });
  if (run.status !== 0) {
    console.error('coverage: the test run failed');
    process.exit(run.status ?? 1);
  }
  const summaryPath = join(dir, 'coverage-summary.json');
  if (!existsSync(summaryPath)) {
    console.error('coverage: no coverage-summary.json was written');
    process.exit(1);
  }
  const result = aggregate(JSON.parse(readFileSync(summaryPath, 'utf8')), root);
  const md = render(result);
  writeFileSync(join(dir, 'summary.md'), `${md}\n`);
  console.log(`\n${md}`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Line coverage\n\n${md}\n`);

  const baselinePath = join(root, 'coverage-baseline.json');
  if (flags.includes('--update')) {
    const out = {
      note: 'Overall line coverage of the whole suite. CI fails when it drops more than 2 points below overall.linePct. Refresh with: pnpm coverage --update',
      overall: { linePct: result.overall.pct },
      packages: Object.fromEntries(Object.entries(result.packages).map(([k, v]) => [k, v.pct])),
    };
    writeFileSync(baselinePath, `${JSON.stringify(out, null, 2)}\n`);
    console.log(`coverage: wrote ${baselinePath}`);
  }
  if (flags.includes('--check')) {
    if (pkgs.length > 0) {
      console.error('coverage: --check needs the whole suite, not a package list');
      process.exit(2);
    }
    const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
    const c = compare(result, baseline);
    console.log(`coverage: overall ${c.current}% against a baseline of ${c.baseline}% (floor ${c.floor}%)`);
    if (!c.ok) {
      console.error('coverage: overall line coverage dropped more than 2 points below the baseline');
      process.exit(1);
    }
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main(process.argv.slice(2));
