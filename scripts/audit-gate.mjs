#!/usr/bin/env node
// The dependency audit gate (docs/supply-chain.md).
//
//   node scripts/audit-gate.mjs --audit audit.json [--allowlist security/audit-allowlist.json] [--today YYYY-MM-DD]
//       Reads the output of `pnpm audit --prod --json`, ignores advisories on the allowlist, and
//       exits 1 if any high or critical advisory is left. It fails closed: output it cannot read
//       is a failure, not a pass.
//   node scripts/audit-gate.mjs --check-allowlists [--today YYYY-MM-DD]
//       Checks that every entry in security/audit-allowlist.json and .trivyignore.yaml has a
//       reason and an expiry, and that none has expired.
//
// No dependency: the Trivy file is read by looking at its lines, not by a YAML library.
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const today = opt('--today') ?? new Date().toISOString().slice(0, 10);
const allowlistPath = opt('--allowlist') ?? 'security/audit-allowlist.json';
const trivyPath = opt('--trivyignore') ?? '.trivyignore.yaml';
const datePattern = /^\d{4}-\d{2}-\d{2}$/;

const problems = [];

const checkDate = (where, value) => {
  if (typeof value !== 'string' || !datePattern.test(value) || Number.isNaN(Date.parse(value))) {
    problems.push(`${where}: expiry must be a date written YYYY-MM-DD`);
  } else if (value < today) {
    problems.push(`${where}: expired on ${value}; renew it with a new reason or remove it`);
  }
};

const readAllowlist = (path) => {
  const data = JSON.parse(readFileSync(path, 'utf8'));
  if (!data || !Array.isArray(data.entries)) throw new Error(`${path}: "entries" must be a list`);
  for (const [n, entry] of data.entries.entries()) {
    const where = `${path} entry ${n + 1} (${entry?.id ?? 'no id'})`;
    if (typeof entry?.id !== 'string' || entry.id.trim() === '') problems.push(`${where}: id is required`);
    if (typeof entry?.reason !== 'string' || entry.reason.trim().length < 10)
      problems.push(`${where}: a reason of at least a sentence fragment is required`);
    checkDate(where, entry?.expires);
  }
  return data.entries;
};

// .trivyignore.yaml is a short fixed shape: a list under "vulnerabilities:" with id, statement, expired_at.
const checkTrivyIgnore = (path) => {
  const lines = readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trim().startsWith('#'));
  const entries = [];
  for (const line of lines) {
    const item = /^\s*-\s+id:\s*(\S.*)$/.exec(line);
    if (item) entries.push({ id: item[1].trim(), line });
    else {
      const field = /^\s+(statement|expired_at|paths|purls|[a-z_]+):\s*(.*)$/.exec(line);
      if (field && entries.length > 0)
        entries[entries.length - 1][field[1]] = field[2].replace(/^["']|["']$/g, '').trim();
    }
  }
  for (const entry of entries) {
    const where = `${path} entry ${entry.id}`;
    if (!entry.statement || entry.statement.length < 10)
      problems.push(`${where}: a statement (the reason) is required`);
    checkDate(where, entry.expired_at);
  }
  return entries;
};

const fail = () => {
  for (const problem of problems) console.error(`ERROR: ${problem}`);
  process.exit(1);
};

if (args.includes('--check-allowlists')) {
  const a = readAllowlist(allowlistPath);
  const t = checkTrivyIgnore(trivyPath);
  if (problems.length > 0) fail();
  console.log(`allowlists ok: ${a.length} audit entries, ${t.length} image-scan entries`);
  process.exit(0);
}

const auditFile = opt('--audit');
if (!auditFile) {
  console.error('usage: audit-gate.mjs --audit FILE | --check-allowlists');
  process.exit(2);
}

let report;
try {
  report = JSON.parse(readFileSync(auditFile, 'utf8'));
} catch (error) {
  console.error(
    `ERROR: the audit output could not be read as JSON (${error.message}). The gate fails rather than pass without an answer.`,
  );
  process.exit(1);
}
if (
  !report ||
  typeof report !== 'object' ||
  (report.advisories === undefined && report.metadata === undefined)
) {
  console.error(
    'ERROR: the audit output has neither "advisories" nor "metadata"; its shape is not the one this gate knows.',
  );
  process.exit(1);
}

const allowed = new Map(readAllowlist(allowlistPath).map((entry) => [entry.id.toLowerCase(), entry]));
if (problems.length > 0) fail();

const found = Object.values(report.advisories ?? {});
const blocking = [];
let carried = 0;
for (const advisory of found) {
  if (advisory.severity !== 'high' && advisory.severity !== 'critical') continue;
  const ids = [advisory.github_advisory_id, ...(advisory.cves ?? []), String(advisory.id ?? '')]
    .filter(Boolean)
    .map((id) => id.toLowerCase());
  if (ids.some((id) => allowed.has(id))) carried += 1;
  else blocking.push(advisory);
}
for (const advisory of blocking) {
  console.error(
    `ERROR: ${advisory.severity} ${advisory.github_advisory_id ?? advisory.id}: ${advisory.module_name} ${advisory.vulnerable_versions ?? ''} (${advisory.title}). Fixed in ${advisory.patched_versions ?? 'no release yet'}. ${advisory.url ?? ''}`,
  );
}
console.log(
  `audit: ${found.length} advisories, ${carried} high or critical on the allowlist, ${blocking.length} blocking`,
);
process.exit(blocking.length > 0 ? 1 : 0);
