import type { TrackerSeed } from '@rangefinder-dev/adapter-memory';
import type { Stage } from '@rangefinder-dev/core';

/**
 * A stand-in for Jira Cloud's REST API, built from the same seed the contract tests use.
 * It understands only the queries the adapter sends, and fails loudly on anything else,
 * so a change to those queries has to be made here on purpose.
 */

export const STAGE_TO_STATUS: Record<Stage, string> = {
  backlog: 'Backlog',
  proposed: 'Proposed',
  'being-sliced': 'Being Sliced',
  sliced: 'Sliced',
  committed: 'Committed',
  shaping: 'Shaping',
  specifying: 'Specifying',
  planning: 'Planning',
  ready: 'Ready for Dev',
  'in-build': 'In Dev',
  'in-review': 'Code Review',
  handover: 'Handover',
  'in-testing': 'In QA',
  proved: 'Proved',
  deployed: 'Deployed',
  released: 'Released',
  closed: 'Closed',
};

export const TEAM_FIELD = 'customfield_10001';
/** The field a slice owner is written to, where the site has one: a plain text field. */
export const OWNER_FIELD = 'customfield_10077';

/** Jira's "Flagged" field has a different id on every site; this one is made up. */
export const FLAG_FIELD = 'customfield_10021';

/** Jira Software's rank field has a different id on every site too; this one is made up. */
export const RANK_FIELD = 'customfield_10019';

/** The custom type of the field Jira Software keeps its board ranking in. From memory; not verified. */
export const LEXO_RANK = 'com.pyxis.greenhopper.jira:gh-lexo-rank';

/** One entry of the fields list for a rank field. */
export const rankFieldEntry = (id = RANK_FIELD, name = 'Rank'): Record<string, unknown> => ({
  id,
  key: id,
  name,
  custom: true,
  schema: { type: 'any', custom: LEXO_RANK, customId: Number(id.replace(/\D/g, '')) },
});

/** What the fake answers the fields list with unless told otherwise: a few fields, one of them the rank. */
export const DEFAULT_FIELD_LIST: unknown[] = [
  {
    id: 'summary',
    key: 'summary',
    name: 'Summary',
    custom: false,
    schema: { type: 'string', system: 'summary' },
  },
  { id: TEAM_FIELD, key: TEAM_FIELD, name: 'Team', custom: true, schema: { type: 'team', custom: 'x:team' } },
  rankFieldEntry(),
  {
    id: FLAG_FIELD,
    key: FLAG_FIELD,
    name: 'Flagged',
    custom: true,
    schema: { type: 'array', custom: 'x:flag' },
  },
];

/**
 * One entry of an issue's `issuelinks`, as it appears on the issue that is blocked. Like the adapter
 * that reads it, this shape is written from memory of Jira Cloud and is NOT verified against a real site.
 */
export function blockedByLink(
  key: string,
  summary: string,
  statusCategory: 'new' | 'indeterminate' | 'done' = 'indeterminate',
  inward = 'is blocked by',
): Record<string, unknown> {
  return {
    id: `link-${key}`,
    type: { id: '10000', name: 'Blocks', inward, outward: 'blocks' },
    inwardIssue: {
      id: `id-${key}`,
      key,
      fields: { summary, status: { name: 'Some status', statusCategory: { key: statusCategory } } },
    },
  };
}

/** A seed's blockers as Jira holds them: tickets as links, and a blocker with no ticket as the flag. */
function blockerFields(blockers: readonly { key: string | null; title: string }[]): Record<string, unknown> {
  const links = blockers.flatMap((b) => (b.key === null ? [] : [blockedByLink(b.key, b.title)]));
  const flagged = blockers.some((b) => b.key === null);
  return { issuelinks: links, [FLAG_FIELD]: flagged ? [{ id: '10019', value: 'Impediment' }] : null };
}

export interface JiraIssue {
  key: string;
  fields: Record<string, unknown>;
}

/** One entry of an issue's changelog, as the bulk fetch is believed to give it. From memory; not verified. */
export interface FakeChange {
  /** Milliseconds, seconds or an ISO time: the adapter reads all three. */
  created: number | string;
  author?: Record<string, unknown>;
  items: Array<{
    field: string;
    fieldId?: string;
    /** The ids of the two values, as Jira gives them for a status. */
    from?: string | null;
    to?: string | null;
    fromString: string | null;
    toString: string | null;
  }>;
}

export interface FakeJiraOptions {
  pageSize?: number;
  /** Which of the permissions the account lacks, for GET /rest/api/3/mypermissions (default: it has all). */
  deniedPermissions?: string[];
  /** What mypermissions answers with instead, whatever its shape. */
  permissionsAnswer?: unknown;
  /** The issue type names the seed is laid out with (default: Epic, Story, Sub-task). */
  typeNames?: FakeTypeNames;
  /**
   * The project's issue types, for GET /rest/api/3/project/{key}?expand=issueTypes (default: Epic at
   * level 1, Story, Task and Bug at level 0, Sub-task at level -1). From memory; not verified.
   */
  projectIssueTypes?: Array<{ name: string; subtask?: boolean; hierarchyLevel?: number }>;
  /** Each issue's changelog, by key, for POST /rest/api/3/changelog/bulkfetch. */
  changelogs?: Record<string, FakeChange[]>;
  /** How many changes one page of the bulk fetch holds. Default: 1000. */
  changelogPageSize?: number;
  /** What the bulk fetch answers with instead, whatever its shape. */
  changelogAnswer?: unknown;
  /** Extra raw issues, for cases the seed cannot express (odd statuses, odd shapes). */
  extraIssues?: JiraIssue[];
  /** A task type that is not a sub-task needs no parent when created (the tie to its slice is an issue link). */
  tasksWithoutParent?: boolean;
  /** The status Jira gives a newly created issue. Default: Backlog. */
  initialStatus?: string;
  /** Search never shows an issue created through this fake, as Jira's index trails its data for a while. */
  searchLag?: boolean;
  /**
   * What the fake understands of a scope clause (the text between the parentheses of a trailing
   * `AND (...)`): the exact clause, and which issues it lets through. Any other clause is refused
   * with a 400, as Jira refuses JQL it cannot read.
   */
  scopeClauses?: Record<string, (issue: JiraIssue) => boolean>;
  /** The time Jira takes it to be, for a query that asks for what was updated lately. Default: the clock. */
  now?: () => number;
  /** What the fields list answers with, whatever its shape. Default: DEFAULT_FIELD_LIST. */
  fieldList?: unknown;
  /**
   * Boards and their sprints, by board id, as the agile API lists them. Like the adapter that reads
   * them, these shapes are written from memory of Jira Software Cloud and are NOT verified.
   */
  boards?: Record<number, { name?: string; sprints: Array<Record<string, unknown>> }>;
  /** The ids of the sprints an issue is in, by issue key: what `sprint in (...)` is answered from. */
  sprintsOf?: Record<string, number[]>;
  /**
   * Refuse a query that names a sprint id no board lists, as Jira is believed to (a 400, "Sprint
   * with id ... does not exist"): what a query sees when a sprint was deleted after it was read.
   * The boards are looked at when the query arrives, so a test may take a sprint away between two.
   */
  refuseUnknownSprints?: boolean;
  /**
   * The accounts that may sign in, by the text the Basic header carries ("email:token"). With
   * this set, any other credential gets a 401; without it every credential is the one account,
   * as before.
   */
  accounts?: Record<string, FakeAccount>;
  /**
   * The workflow's transitions, for the routes that move an issue. Like the adapter that calls
   * them, the shapes are written from memory of Jira Cloud and are NOT verified.
   */
  transitions?: FakeTransition[];
  /** The priority names an issue's edit metadata allows. Absent, the field cannot be edited. */
  priorities?: string[];
  /** The teams the owning team field offers to be set to. Absent, the field is not editable. */
  teams?: Array<{ id: string; name: string }>;
  /** The field is Jira's own Team field: it lists no values, and is written with a team's id as a string. */
  teamsUnlisted?: boolean;
  /** Statuses the site has beyond those of its issues and transitions. */
  statuses?: string[];
  /**
   * Issues the rank route does not reorder when asked to with others: it reorders the rest and
   * answers 207 with an entry for each, as the agile API is believed to. From memory; not verified.
   */
  rankRefuses?: string[];
  /**
   * Fields a new issue of this type must carry, by issue type name: creating one without them is
   * answered 400 with the field named, as Jira answers a project that requires more than a title.
   */
  requiredOnCreate?: Record<string, string[]>;
  /** Jira's category for a status, by its name: new, indeterminate or done. A status not named has none given. */
  statusCategories?: Record<string, string>;
}

export interface FakeAccount {
  accountId: string;
  displayName: string;
  /** Left out, Jira does not say (an account that hides its address). */
  emailAddress?: string;
  /** Writes (a transition, an edit, a rank) are answered 403. */
  readOnly?: boolean;
  /** Issues this account cannot see: every request for one is answered 404. */
  cannotSee?: string[];
  /**
   * The names of statuses, issue types, priorities and transitions as Jira shows them to this
   * account, by their names in the site's own language: an account set to another language is
   * sent other words for the same things, with the same ids.
   */
  speaks?: Record<string, string>;
}

/** The id the fake gives a status, an issue type and a priority: fixed by its name in the site's language. */
// Weighted by place, so that two names with the same letters (Planning, Handover) get two ids.
export const statusId = (name: string): string =>
  `1${[...name].reduce((sum, c, at) => sum + c.charCodeAt(0) * (at + 1), 0)}`;
export const typeId = (name: string): string => `2${[...name].reduce((sum, c) => sum + c.charCodeAt(0), 0)}`;
export const priorityId = (name: string): string =>
  `3${[...name].reduce((sum, c) => sum + c.charCodeAt(0), 0)}`;

export interface FakeTransition {
  id: string;
  name: string;
  /** The status it leads to. */
  to: string;
  /** The statuses it leads from. Left out, any. */
  from?: string[];
  hasScreen?: boolean;
  /** Fields the transition asks for, as Jira lists them when asked to expand. */
  fields?: Record<string, { required: boolean }>;
  /** Only these accounts are offered it. Left out, everyone. */
  onlyFor?: string[];
  /** Listed with neither `hasScreen` nor `fields`: Jira not saying whether it needs anything. */
  bare?: boolean;
  /** Only these issues' workflow has it. Left out, every issue's. */
  onlyIssues?: string[];
}

/** The query is one Jira would answer with a 400. */
class RefusedJql extends Error {}

export interface JiraComment {
  id: string;
  body: unknown;
}

export interface FakeJira {
  fetch: typeof fetch;
  calls: Array<{ method: string; path: string; body: unknown; headers: Record<string, string> }>;
  /** Make the next request answer with this status (or throw, for 'network'). */
  failNext(with_: number | 'network', body?: unknown): void;
  /** The comments on an issue, oldest first: the live objects, so a test can see exactly what was stored. */
  comments(issueKey: string): JiraComment[];
  /**
   * Puts a comment on an issue with any body at all, as some other person would, or as the account
   * named (FAKE_ACCOUNT for a comment of our own). Returns its id. Every comment is given a time
   * of last update one second after the one before it, or `updated` when that is given.
   */
  addComment(issueKey: string, body: unknown, author?: string, updated?: string): string;
  /** An issue as stored, or undefined. */
  issue(key: string): JiraIssue | undefined;
  /** Every request's whole address and fetch options, in order: for tests of where a credential went. */
  requests: Array<{ url: string; init: RequestInit }>;
  /** Make the next rank request answer with this status and exactly this body, changing nothing. */
  failNextRank(status: number, body: unknown): void;
  /** Make the next request that matches fail with this status, leaving the ones before it alone. */
  /** `body`: what was sent, as text ('' for none), so that a test can fail the write of one kind of note. */
  failWhen(
    /** `headers` says whose request it is: a failure can be for one account's requests alone. */
    matches: (call: {
      method: string;
      path: string;
      body: string;
      headers: Record<string, string>;
    }) => boolean,
    status: number | 'network',
  ): void;
}

/**
 * The sample data rewritten the way one Jira project holds it: every key in the same project,
 * epics included, and example ids following the slice's new key.
 */
export function singleProjectSeed(seed: TrackerSeed, project = 'CLAIM'): TrackerSeed {
  const renamed = new Map<string, string>();
  let next = 301;
  const move = (key: string) => {
    renamed.set(key, key.startsWith(`${project}-`) ? key : `${project}-${next++}`);
  };
  for (const [i, f] of seed.features.entries()) renamed.set(f.key, `${project}-${101 + i}`);
  for (const s of seed.slices) move(s.key);
  for (const t of seed.tasks) move(t.key);
  // After everything else, so that no slice or task changes its number for a defect being there.
  for (const d of seed.defects ?? []) move(d.key);
  const to = (key: string) => renamed.get(key) ?? key;
  // A blocker inside the seed moves with it; one in another project keeps its key.
  const moved = <T extends { key: string | null }>(blockers: readonly T[]): T[] =>
    blockers.map((b) => ({ ...b, key: b.key === null ? null : to(b.key) }));
  return {
    features: seed.features.map((f) => ({ ...f, key: to(f.key) })),
    slices: seed.slices.map((s) => ({
      ...s,
      key: to(s.key),
      featureKey: s.featureKey ? to(s.featureKey) : null,
      examples: s.examples.map((e, i) => ({ ...e, id: `${to(s.key)}-E${i + 1}` })),
      blockers: moved(s.blockers),
    })),
    tasks: seed.tasks.map((t) => ({
      ...t,
      key: to(t.key),
      sliceKey: to(t.sliceKey),
      blockers: moved(t.blockers),
    })),
    ...(seed.defects
      ? {
          defects: seed.defects.map((d) => ({
            ...d,
            key: to(d.key),
            featureKey: d.featureKey ? to(d.featureKey) : null,
            blockers: moved(d.blockers),
          })),
        }
      : {}),
  };
}

const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

/** UTC ISO time rendered the way Jira does, in a +1100 offset. */
function jiraTime(iso: string): string {
  const shifted = new Date(new Date(iso).getTime() + 11 * 3600_000).toISOString();
  return shifted.replace('Z', '+1100');
}

/** The issue type names a project is laid out with: the classic ones, or the book's (slice = epic). */
export interface FakeTypeNames {
  feature: string;
  slice: string;
  task: string;
}
export const CLASSIC_TYPE_NAMES: FakeTypeNames = { feature: 'Epic', slice: 'Story', task: 'Sub-task' };
export const BOOK_TYPE_NAMES: FakeTypeNames = { feature: 'Initiative', slice: 'Epic', task: 'Task' };

export function seedToIssues(seed: TrackerSeed, names: FakeTypeNames = CLASSIC_TYPE_NAMES): JiraIssue[] {
  const issues: JiraIssue[] = [];
  for (const f of seed.features) {
    issues.push({
      key: f.key,
      fields: {
        summary: f.title,
        issuetype: { name: names.feature },
        status: { name: f.stage ? STAGE_TO_STATUS[f.stage] : 'In Progress' },
      },
    });
  }
  for (const s of seed.slices) {
    const lines = s.intent ? [paragraph(s.intent)] : [];
    for (const e of s.examples) {
      lines.push(paragraph(`Given ${e.given}`), paragraph(`When ${e.when}`), paragraph(`Then ${e.then}`));
    }
    issues.push({
      key: s.key,
      fields: {
        summary: s.title,
        issuetype: { name: names.slice },
        status: { name: STAGE_TO_STATUS[s.stage] },
        parent: s.featureKey
          ? { key: s.featureKey, fields: { issuetype: { name: names.feature } } }
          : undefined,
        description: lines.length ? { type: 'doc', version: 1, content: lines } : null,
        updated: jiraTime(s.updatedAt ?? '2026-11-20T00:00:00.000Z'),
        labels: [],
        [TEAM_FIELD]: s.owningTeam ? { id: 'team-id', name: s.owningTeam } : null,
        [RANK_FIELD]: s.rank,
        ...blockerFields(s.blockers),
      },
    });
  }
  for (const t of seed.tasks) {
    issues.push({
      key: t.key,
      fields: {
        summary: t.title,
        issuetype: { name: names.task },
        status: { name: STAGE_TO_STATUS[t.stage] },
        parent: { key: t.sliceKey, fields: { issuetype: { name: names.slice } } },
        labels: [...(t.repo ? ['backend', `repo:${t.repo}`] : []), ...(t.risk ? [`risk-${t.risk}`] : [])],
        updated: jiraTime('2026-11-20T00:00:00.000Z'),
        ...blockerFields(t.blockers),
      },
    });
  }
  for (const d of seed.defects ?? []) {
    issues.push({
      key: d.key,
      fields: {
        summary: d.title,
        issuetype: { name: 'Bug', subtask: false },
        status: { name: STAGE_TO_STATUS[d.stage] },
        parent: d.featureKey
          ? { key: d.featureKey, fields: { issuetype: { name: names.feature } } }
          : undefined,
        // Written from memory of Jira Cloud and not verified: the priority is an object with a name.
        priority: d.priority ? { id: '2', name: d.priority } : null,
        updated: d.updatedAt ? jiraTime(d.updatedAt) : undefined,
        labels: [],
        [TEAM_FIELD]: d.owningTeam ? { id: 'team-id', name: d.owningTeam } : null,
        // The releases it was raised against: Jira's affected versions.
        ...(d.releases && d.releases.length > 0 ? { versions: d.releases.map((name) => ({ name })) } : {}),
        ...blockerFields(d.blockers),
      },
    });
  }
  return issues;
}

const quoted = (list: string) =>
  [...list.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => (m[1] ?? '').replace(/\\(.)/g, '$1'));

/** Evaluates exactly the JQL shapes the adapter produces. */
function runJql(
  jql: string,
  issues: JiraIssue[],
  scopeClauses: Record<string, (issue: JiraIssue) => boolean> = {},
  now: () => number = Date.now,
  sprintsOf: Record<string, number[]> = {},
  /** The sprint ids that exist, when a query naming any other is to be refused. */
  knownSprints: ReadonlySet<number> | null = null,
): JiraIssue[] {
  const byUpdated = / ORDER BY updated DESC, key ASC$/.test(jql);
  const descending = / ORDER BY key DESC$/.test(jql);
  let rest = jql.replace(/\s+ORDER BY (?:(?:updated DESC, )?key ASC|key DESC)$/, '');
  if (rest === jql) throw new Error(`fake Jira: query has no known "ORDER BY": ${jql}`);
  const filters: Array<(i: JiraIssue) => boolean> = [];
  const known = (clause: string): ((issue: JiraIssue) => boolean) => {
    const allows = Object.hasOwn(scopeClauses, clause) ? scopeClauses[clause] : undefined;
    if (!allows) throw new RefusedJql(`Error in the JQL Query: the fake cannot read '${clause}'.`);
    return allows;
  };
  const inSprint = (ids: string) => {
    const wanted = ids.split(', ').map(Number);
    const gone = knownSprints ? wanted.find((id) => !knownSprints.has(id)) : undefined;
    if (gone !== undefined) {
      throw new RefusedJql(
        `Sprint with id '${gone}' does not exist or you do not have permission to view it.`,
      );
    }
    return (i: JiraIssue) => (sprintsOf[i.key] ?? []).some((id) => wanted.includes(id));
  };
  // The sprints of a scope, with or without the operator's alternative. The alternative is read to
  // the parenthesis that closes it, so a clause with parentheses of its own is taken whole.
  const either = rest.match(/ AND \(sprint in \((\d+(?:, \d+)*)\) OR \(/);
  if (either && either.index !== undefined) {
    const from = either.index + either[0].length;
    let depth = 1;
    let to = from;
    for (; to < rest.length && depth > 0; to += 1) {
      if (rest[to] === '(') depth += 1;
      if (rest[to] === ')') depth -= 1;
    }
    if (depth !== 0 || rest[to] !== ')') throw new Error(`fake Jira: unsupported JQL: ${jql}`);
    const alternative = known(rest.slice(from, to - 1));
    const sprint = inSprint(either[1] ?? '');
    filters.push((i) => sprint(i) || alternative(i));
    rest = rest.slice(0, either.index) + rest.slice(to + 1);
  }
  // A scope clause is the one condition that stands in parentheses of its own, and it comes last.
  const scopeAt = rest.indexOf(' AND (');
  if (scopeAt !== -1) {
    if (!rest.endsWith(')')) throw new Error(`fake Jira: unsupported JQL: ${jql}`);
    const clause = rest.slice(scopeAt + ' AND ('.length, -1);
    filters.push(known(clause));
    rest = rest.slice(0, scopeAt);
  }
  const take = (pattern: RegExp, make: (m: RegExpMatchArray) => (i: JiraIssue) => boolean) => {
    const m = rest.match(pattern);
    if (m) {
      filters.push(make(m));
      rest = rest.replace(pattern, '');
    }
  };
  const typeOf = (i: JiraIssue) => (i.fields.issuetype as { name: string }).name;
  const statusOf = (i: JiraIssue) => (i.fields.status as { name: string }).name;
  const parentOf = (i: JiraIssue) => (i.fields.parent as { key: string } | undefined)?.key;
  const updatedOf = (i: JiraIssue) =>
    Date.parse(String(i.fields.updated ?? '').replace(/([+-]\d{2})(\d{2})$/, '$1:$2')) || 0;
  take(/sprint in \((\d+(?:, \d+)*)\)/, (m) => inSprint(m[1] ?? ''));
  take(/project = "([A-Z][A-Z0-9_]*)"/, (m) => (i) => i.key.startsWith(`${m[1]}-`));
  take(/issuetype = ("(?:[^"\\]|\\.)*")/, (m) => (i) => typeOf(i) === quoted(m[1] ?? '')[0]);
  take(/issuetype IN \(([^)]*)\)/, (m) => {
    const types = quoted(m[1] ?? '');
    return (i) => types.includes(typeOf(i));
  });
  // Open issues only: what the adapter asks of features. A status with no category is not done.
  take(
    /statusCategory != Done/,
    () => (i) =>
      (i.fields.status as { statusCategory?: { key?: string } } | undefined)?.statusCategory?.key !== 'done',
  );
  // Done issues only, and when the status came to be so: what the adapter asks of closed incidents.
  // Believed to be how Jira reads these; not verified against a live site.
  take(
    /statusCategory = Done/,
    () => (i) =>
      (i.fields.status as { statusCategory?: { key?: string } } | undefined)?.statusCategory?.key === 'done',
  );
  take(/statusCategoryChangedDate >= "-(\d+)d"/, (m) => {
    const since = now() - Number(m[1]) * 24 * 3600_000;
    const at = (i: JiraIssue) =>
      Date.parse(
        String(i.fields.statuscategorychangedate ?? i.fields.resolutiondate ?? '').replace(
          /([+-]\d{2})(\d{2})$/,
          '$1:$2',
        ),
      ) || 0;
    return (i) => at(i) >= since;
  });
  // A custom field with any value: what the adapter asks of the tickets that have an owning team.
  take(/cf\[(\d+)\] is not EMPTY/, (m) => (i) => {
    const value = i.fields[`customfield_${m[1]}`];
    return value !== undefined && value !== null && value !== '';
  });
  take(/key IN \(([^)]*)\)/, (m) => {
    const keys = quoted(m[1] ?? '');
    return (i) => keys.includes(i.key);
  });
  take(/status IN \(([^)]*)\)/, (m) => {
    const included = quoted(m[1] ?? '').map((s) => s.toLowerCase());
    return (i) => included.includes(statusOf(i).toLowerCase());
  });
  // Days back from now, to the millisecond. Believed to be how Jira reads "-14d"; not verified.
  take(/updated >= "-(\d+)d"/, (m) => {
    const since = now() - Number(m[1]) * 24 * 3600_000;
    return (i) => updatedOf(i) >= since;
  });
  take(/status NOT IN \(([^)]*)\)/, (m) => {
    const excluded = quoted(m[1] ?? '').map((s) => s.toLowerCase());
    return (i) => !excluded.includes(statusOf(i).toLowerCase());
  });
  take(/parent IN \(([^)]*)\)/, (m) => {
    const parents = quoted(m[1] ?? '');
    return (i) => parents.includes(parentOf(i) ?? '');
  });
  take(/parent = ("(?:[^"\\]|\\.)*")/, (m) => (i) => parentOf(i) === quoted(m[1] ?? '')[0]);
  take(/labels = ("(?:[^"\\]|\\.)*")/, (m) => {
    const label = (quoted(m[1] ?? '')[0] ?? '').toLowerCase();
    return (i) =>
      (Array.isArray(i.fields.labels) ? i.fields.labels : []).some(
        (l) => typeof l === 'string' && l.toLowerCase() === label,
      );
  });
  // Jira matches a label whatever its letter case; the adapter must not rely on an exact match here.
  take(/labels IN \(((?:"(?:[^"\\]|\\.)*"|[^)"])*)\)/, (m) => {
    const labels = quoted(m[1] ?? '').map((l) => l.toLowerCase());
    return (i) =>
      (Array.isArray(i.fields.labels) ? i.fields.labels : []).some(
        (l) => typeof l === 'string' && labels.includes(l.toLowerCase()),
      );
  });
  if (rest.replace(/\bAND\b/g, '').trim() !== '') throw new Error(`fake Jira: unsupported JQL: ${jql}`);
  return issues
    .filter((i) => filters.every((f) => f(i)))
    .sort((a, b) => {
      const byKey = a.key.localeCompare(b.key, 'en', { numeric: true });
      if (descending) return -byKey;
      if (!byUpdated) return byKey;
      return updatedOf(b) - updatedOf(a) || byKey;
    });
}

/** Why Jira would refuse this as a document, or null. Only the outline is checked. */
function adfProblem(doc: unknown): string | null {
  const d = doc as { type?: unknown; version?: unknown; content?: unknown } | null;
  if (!d || typeof d !== 'object' || d.type !== 'doc' || d.version !== 1 || !Array.isArray(d.content)) {
    return 'Comment body is not valid!';
  }
  const emptyText = JSON.stringify(doc).includes('"text":""');
  return emptyText ? 'Comment body is not valid!' : null;
}

function commentProblem(body: unknown): string | null {
  const keys = Object.keys((body as object | undefined) ?? {});
  if (keys.length !== 1 || keys[0] !== 'body')
    throw new Error(`fake Jira: unexpected comment fields: ${keys}`);
  return adfProblem((body as { body: unknown }).body);
}

/** The account the fake treats every request as coming from. */
export const FAKE_ACCOUNT = 'rangefinder-account';

export function fakeJira(seed: TrackerSeed, options: FakeJiraOptions = {}): FakeJira {
  const issues = [...seedToIssues(seed, options.typeNames), ...(options.extraIssues ?? [])];
  const pageSize = options.pageSize ?? 2;
  const createdHere = new Set<string>();
  const comments = new Map<string, JiraComment[]>();
  let nextCommentId = 10_001;
  /** Who wrote each comment. Kept apart from the comment so that `comments()` shows only what was stored. */
  const authors = new Map<string, string>();
  /** When each comment was last written, as Jira says it: a second later for each write. */
  const updatedAt = new Map<string, string>();
  const createdAt = new Map<string, string>();
  let writes = 0;
  const tick = (): string => new Date(Date.UTC(2026, 10, 20) + 1000 * writes++).toISOString();
  const addComment = (issueKey: string, body: unknown, author = 'someone-else', updated?: string): string => {
    const id = String(nextCommentId++);
    authors.set(id, author);
    updatedAt.set(id, updated ?? tick());
    // When it was made is what it was first written at, and no later write changes it.
    createdAt.set(id, updatedAt.get(id) as string);
    comments.set(issueKey, [...(comments.get(issueKey) ?? []), { id, body }]);
    return id;
  };
  const calls: FakeJira['calls'] = [];
  const requests: FakeJira['requests'] = [];
  let failure: { with_: number | 'network'; body?: unknown } | null = null;
  let rankFailure: { status: number; body: unknown } | null = null;
  let failureWhen: {
    matches: (call: {
      method: string;
      path: string;
      body: string;
      headers: Record<string, string>;
    }) => boolean;
    status: number | 'network';
  } | null = null;
  const statusOf = (issue: JiraIssue): string =>
    String((issue.fields.status as { name?: string })?.name ?? '');
  const offered = (issue: JiraIssue, account: FakeAccount | null): FakeTransition[] =>
    (options.transitions ?? []).filter(
      (t) =>
        (t.onlyIssues === undefined || t.onlyIssues.includes(issue.key)) &&
        (t.from === undefined ||
          t.from.some((name) => name.toLowerCase() === statusOf(issue).toLowerCase())) &&
        (t.onlyFor === undefined || (account !== null && t.onlyFor.includes(account.accountId))),
    );
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    calls.push({ method, path: url.pathname + url.search, body, headers });
    requests.push({ url: String(input), init: init ?? {} });

    if (
      failureWhen?.matches({
        method,
        path: url.pathname + url.search,
        body: typeof init?.body === 'string' ? init.body : '',
        headers,
      })
    ) {
      const f = failureWhen;
      failureWhen = null;
      if (f.status === 'network') throw new TypeError('fetch failed');
      return json(f.status, { errorMessages: ['simulated failure with a secret detail'] });
    }
    if (failure) {
      const f = failure;
      failure = null;
      if (f.with_ === 'network') throw new TypeError('fetch failed');
      return json(f.with_, f.body ?? { errorMessages: ['simulated failure with a secret detail'] });
    }
    if (url.origin !== 'https://example.atlassian.net')
      throw new Error(`fake Jira: unexpected origin ${url.origin}`);
    if (!headers.authorization?.startsWith('Basic ')) return json(401, { errorMessages: ['no credentials'] });
    let account: FakeAccount | null = null;
    if (options.accounts) {
      const said = Buffer.from(headers.authorization.slice('Basic '.length), 'base64').toString('utf8');
      account = Object.hasOwn(options.accounts, said) ? (options.accounts[said] ?? null) : null;
      if (!account)
        return json(401, { errorMessages: ['Client must be authenticated to access this resource.'] });
    }
    const hidden = (key: string): boolean => account?.cannotSee?.includes(key) === true;
    /** A name as this account is shown it. */
    const said = (name: string): string =>
      account?.speaks && Object.hasOwn(account.speaks, name) ? (account.speaks[name] ?? name) : name;
    const nameOf = (value: unknown): string | null => {
      const name = (value as { name?: unknown } | null | undefined)?.name;
      return typeof name === 'string' ? name : null;
    };
    /** An issue's fields as Jira sends them: a status, a type and a priority each with an id, in the asker's words. */
    const withIds = (fields: Record<string, unknown>): Record<string, unknown> => {
      const out = { ...fields };
      const status = nameOf(fields.status);
      if (status !== null)
        out.status = { ...(fields.status as object), id: statusId(status), name: said(status) };
      const type = nameOf(fields.issuetype);
      if (type !== null)
        out.issuetype = { ...(fields.issuetype as object), id: typeId(type), name: said(type) };
      const priority = nameOf(fields.priority);
      if (priority !== null) out.priority = { id: priorityId(priority), name: said(priority) };
      return out;
    };
    // What the site has, for whoever asks with the names in the site's own language: the
    // configured account's view. From memory of Jira Cloud's REST API v3; not verified.
    if (method === 'GET' && /^\/rest\/api\/3\/project\/[^/]+$/.test(url.pathname)) {
      const listed = options.projectIssueTypes ?? [
        { name: 'Epic', subtask: false, hierarchyLevel: 1 },
        { name: 'Story', subtask: false, hierarchyLevel: 0 },
        { name: 'Task', subtask: false, hierarchyLevel: 0 },
        { name: 'Bug', subtask: false, hierarchyLevel: 0 },
        { name: 'Sub-task', subtask: true, hierarchyLevel: -1 },
      ];
      return json(200, {
        id: '10000',
        key: url.pathname.split('/').pop(),
        issueTypes: listed.map((type) => ({ id: typeId(type.name), ...type })),
      });
    }
    const projectStatuses = url.pathname.match(/^\/rest\/api\/3\/project\/([^/]+)\/statuses$/);
    if (method === 'GET' && projectStatuses) {
      const statuses = [
        ...new Set([
          ...Object.values(STAGE_TO_STATUS),
          ...(options.statuses ?? []),
          ...(options.transitions ?? []).map((t) => t.to),
          ...issues.flatMap((i) => nameOf(i.fields.status) ?? []),
        ]),
      ];
      const types = [
        ...new Set([
          'Epic',
          'Story',
          'Sub-task',
          'Bug',
          ...issues.flatMap((i) => nameOf(i.fields.issuetype) ?? []),
        ]),
      ];
      return json(
        200,
        types.map((type) => ({
          id: typeId(type),
          name: said(type),
          subtask: type === 'Sub-task',
          self: 'https://elsewhere.example/type',
          statuses: statuses.map((name) => ({
            id: statusId(name),
            name: said(name),
            ...(options.statusCategories?.[name]
              ? { statusCategory: { key: options.statusCategories[name] } }
              : {}),
          })),
        })),
      );
    }
    if (method === 'GET' && url.pathname === '/rest/api/3/priority') {
      const names = [
        ...new Set([
          ...(options.priorities ?? []),
          ...issues.flatMap((i) => nameOf(i.fields.priority) ?? []),
        ]),
      ];
      return json(
        200,
        names.map((name) => ({ id: priorityId(name), name: said(name) })),
      );
    }
    const mayNotWrite = (): Response | null =>
      account?.readOnly ? json(403, { errorMessages: ['You do not have permission. secret detail'] }) : null;

    /*
     * The routes a person's move uses. Like the adapter that calls them, these shapes are written
     * from memory of Jira Cloud's REST and agile APIs and are NOT verified against a real site.
     */
    const transitionsOf = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)\/transitions$/);
    if (transitionsOf) {
      const key = decodeURIComponent(transitionsOf[1] ?? '');
      const issue = issues.find((i) => i.key === key);
      if (!issue || hidden(key)) return json(404, { errorMessages: ['Issue does not exist'] });
      if (method === 'GET') {
        if (url.search !== '?expand=transitions.fields')
          throw new Error(`fake Jira: unexpected transitions query ${url.search}`);
        return json(200, {
          expand: 'transitions',
          transitions: offered(issue, account).map((t) => ({
            id: t.id,
            name: said(t.name),
            to: { id: statusId(t.to), name: said(t.to), self: 'https://elsewhere.example/status' },
            // Left out altogether when a test says so: a site that does not say either way.
            ...(t.bare ? {} : { hasScreen: t.hasScreen ?? false, fields: t.fields ?? {} }),
            isAvailable: true,
          })),
        });
      }
      if (method === 'POST') {
        const refused = mayNotWrite();
        if (refused) return refused;
        const keys = Object.keys(body ?? {});
        const inner = Object.keys((body as { transition?: object })?.transition ?? {});
        if (keys.join() !== 'transition' || inner.join() !== 'id')
          throw new Error(`fake Jira: unexpected transition body ${JSON.stringify(body)}`);
        const chosen = offered(issue, account).find((t) => t.id === body.transition.id);
        if (!chosen)
          return json(400, { errorMessages: ['Transition is not valid for this issue. secret detail'] });
        if (Object.values(chosen.fields ?? {}).some((field) => field.required))
          return json(400, { errorMessages: [], errors: { resolution: 'Resolution is required.' } });
        issue.fields.status = { name: chosen.to };
        return new Response(null, { status: 204 });
      }
    }
    const editMeta = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)\/editmeta$/);
    if (method === 'GET' && editMeta) {
      const key = decodeURIComponent(editMeta[1] ?? '');
      if (!issues.some((i) => i.key === key) || hidden(key))
        return json(404, { errorMessages: ['Issue does not exist'] });
      if (url.search) throw new Error(`fake Jira: unexpected editmeta query ${url.search}`);
      return json(200, {
        fields: {
          summary: { required: true, name: 'Summary', operations: ['set'] },
          ...(options.priorities && !account?.readOnly
            ? {
                priority: {
                  required: false,
                  name: 'Priority',
                  operations: ['set'],
                  allowedValues: options.priorities.map((name) => ({
                    id: priorityId(name),
                    name: said(name),
                    self: 'https://elsewhere.example/priority',
                  })),
                },
              }
            : {}),
          ...(options.teams && !account?.readOnly
            ? {
                [TEAM_FIELD]: {
                  required: false,
                  name: 'Team',
                  operations: ['set'],
                  ...(options.teamsUnlisted
                    ? {}
                    : { allowedValues: options.teams.map((team) => ({ id: team.id, name: team.name })) }),
                },
                [OWNER_FIELD]: { required: false, name: 'Slice owner', operations: ['set'] },
              }
            : {}),
        },
      });
    }
    const edited = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)$/);
    if (method === 'PUT' && edited) {
      const key = decodeURIComponent(edited[1] ?? '');
      const issue = issues.find((i) => i.key === key);
      if (!issue || hidden(key)) return json(404, { errorMessages: ['Issue does not exist'] });
      const refused = mayNotWrite();
      if (refused) return refused;
      const shape = JSON.stringify(Object.keys(body ?? {}));
      if (shape === '["update"]' && JSON.stringify(Object.keys(body.update)) === '["labels"]') {
        let labels = Array.isArray(issue.fields.labels) ? [...(issue.fields.labels as string[])] : [];
        for (const op of body.update.labels as Array<{ add?: string; remove?: string }>) {
          const names = Object.keys(op);
          if (names.length !== 1 || !['add', 'remove'].includes(names[0] ?? ''))
            throw new Error(`fake Jira: unexpected label operation ${JSON.stringify(op)}`);
          if (op.add !== undefined && !labels.includes(op.add)) labels.push(op.add);
          if (op.remove !== undefined) labels = labels.filter((label) => label !== op.remove);
        }
        issue.fields.labels = labels;
        return new Response(null, { status: 204 });
      }
      if (shape === '["fields"]' && JSON.stringify(Object.keys(body.fields)) === '["priority"]') {
        const id = (body.fields.priority as { id?: string }).id;
        if (JSON.stringify(Object.keys(body.fields.priority)) !== '["id"]')
          throw new Error(`fake Jira: unexpected priority ${JSON.stringify(body.fields.priority)}`);
        const name = (options.priorities ?? []).find((held) => priorityId(held) === id);
        if (name === undefined)
          return json(400, { errorMessages: [], errors: { priority: 'Priority is invalid' } });
        issue.fields.priority = { id, name };
        return new Response(null, { status: 204 });
      }
      if (
        shape === '["fields"]' &&
        Object.keys(body.fields).every((k) => k === TEAM_FIELD || k === OWNER_FIELD)
      ) {
        if (body.fields[TEAM_FIELD] !== undefined) {
          const given = body.fields[TEAM_FIELD];
          const asked = (options.teamsUnlisted ? { id: given } : given) as { id?: string };
          const team = (options.teams ?? []).find((held) => held.id === asked.id);
          if (!team || (!options.teamsUnlisted && JSON.stringify(Object.keys(asked)) !== '["id"]'))
            return json(400, { errorMessages: [], errors: { [TEAM_FIELD]: 'Team is invalid' } });
          issue.fields[TEAM_FIELD] = { id: team.id, name: team.name };
        }
        if (body.fields[OWNER_FIELD] !== undefined) {
          if (typeof body.fields[OWNER_FIELD] !== 'string')
            return json(400, { errors: { [OWNER_FIELD]: 'Text' } });
          issue.fields[OWNER_FIELD] = body.fields[OWNER_FIELD];
        }
        return new Response(null, { status: 204 });
      }
      if (
        shape === '["fields"]' &&
        Object.keys(body.fields).length > 0 &&
        Object.keys(body.fields).every((k) => k === 'summary' || k === 'description')
      ) {
        const errors: Record<string, string> = {};
        if ('summary' in body.fields) {
          const summary = body.fields.summary;
          if (typeof summary !== 'string' || summary.trim() === '' || summary.length > 255)
            errors.summary = 'The summary is invalid.';
        }
        if ('description' in body.fields && adfProblem(body.fields.description))
          errors.description = 'Invalid document.';
        if (Object.keys(errors).length) return json(400, { errorMessages: [], errors });
        Object.assign(issue.fields, body.fields);
        return new Response(null, { status: 204 });
      }
      // An assignee, a status: the adapter must never send one.
      throw new Error(`fake Jira: unexpected edit of an issue: ${JSON.stringify(body)}`);
    }
    if (method === 'DELETE' && edited) {
      const key = decodeURIComponent(edited[1] ?? '');
      const at = issues.findIndex((i) => i.key === key);
      if (at === -1 || hidden(key)) return json(404, { errorMessages: ['Issue does not exist'] });
      const refused = mayNotWrite();
      if (refused) return refused;
      if (url.search) throw new Error(`fake Jira: unexpected delete query ${url.search}`);
      // Jira refuses to delete an issue that has sub-tasks unless told to take them too.
      if (issues.some((i) => (i.fields.parent as { key?: string } | undefined)?.key === key))
        return json(400, { errorMessages: ['The issue has subtasks. secret detail'] });
      issues.splice(at, 1);
      return new Response(null, { status: 204 });
    }
    if (method === 'PUT' && url.pathname === '/rest/agile/1.0/issue/rank') {
      const refused = mayNotWrite();
      if (refused) return refused;
      if (rankFailure) {
        const f = rankFailure;
        rankFailure = null;
        return json(f.status, f.body);
      }
      const names = Object.keys(body ?? {})
        .sort()
        .join();
      if (
        names !== 'issues,rankAfterIssue,rankCustomFieldId' &&
        names !== 'issues,rankBeforeIssue,rankCustomFieldId'
      )
        throw new Error(`fake Jira: unexpected rank body ${JSON.stringify(body)}`);
      // One issue, or the stories of one slice as a block: never more than Jira takes in one call.
      if (!Array.isArray(body.issues) || body.issues.length < 1 || body.issues.length > 50)
        throw new Error(`fake Jira: unexpected issues to rank ${JSON.stringify(body.issues)}`);
      const field = `customfield_${body.rankCustomFieldId}`;
      const moving = (body.issues as string[]).map((key) => issues.find((i) => i.key === key));
      const other = issues.find((i) => i.key === (body.rankBeforeIssue ?? body.rankAfterIssue));
      if (!other || hidden(other.key) || moving.some((issue) => !issue || hidden(issue.key)))
        return json(404, { errorMessages: ['Issue does not exist'] });
      const asked = moving as JiraIssue[];
      const refusing = options.rankRefuses ?? [];
      const block = asked.filter((issue) => !refusing.includes(issue.key));
      if (block.includes(other))
        return json(400, { errorMessages: ['An issue cannot be ranked against itself'] });
      // Every ranked issue in order, those moved put in their new place in the order given, and
      // the ranks dealt out again at one length: not how Jira does it, but the order afterwards
      // is what Jira's would be.
      const order = issues
        .filter((i) => typeof i.fields[field] === 'string' && !block.includes(i))
        .sort((a, b) => (String(a.fields[field]) < String(b.fields[field]) ? -1 : 1));
      const at = order.indexOf(other) + (body.rankBeforeIssue ? 0 : 1);
      order.splice(at < 0 ? order.length : at, 0, ...block);
      order.forEach((issue, index) => {
        issue.fields[field] = `0|i${String(index + 1).padStart(5, '0')}:`;
      });
      if (block.length < asked.length) {
        return json(207, {
          entries: asked.map((issue, index) => ({
            issueId: 10_000 + index,
            issueKey: issue.key,
            status: block.includes(issue) ? 200 : 403,
            ...(block.includes(issue) ? {} : { errors: ['You may not rank this issue. secret detail'] }),
          })),
        });
      }
      return new Response(null, { status: 204 });
    }

    if (method === 'POST' && url.pathname === '/rest/api/3/search/jql') {
      let matches: JiraIssue[];
      try {
        matches = runJql(
          body.jql,
          options.searchLag ? issues.filter((i) => !createdHere.has(i.key)) : issues,
          options.scopeClauses,
          options.now,
          options.sprintsOf,
          options.refuseUnknownSprints
            ? new Set(
                Object.values(options.boards ?? {}).flatMap((board) =>
                  board.sprints.map((sprint) => Number(sprint.id)),
                ),
              )
            : null,
        );
      } catch (error) {
        if (error instanceof RefusedJql) return json(400, { errorMessages: [error.message] });
        throw error;
      }
      const start = body.nextPageToken ? Number(body.nextPageToken) : 0;
      const size = Math.min(pageSize, body.maxResults ?? pageSize);
      const page = matches.slice(start, start + size);
      const next = start + size;
      const wanted: string[] = body.fields ?? [];
      return json(200, {
        issues: page.map((i) => ({
          id: String(10_000 + issues.indexOf(i)),
          key: i.key,
          fields: Object.fromEntries(Object.entries(i.fields).filter(([name]) => wanted.includes(name))),
        })),
        ...(next < matches.length ? { nextPageToken: String(next) } : { isLast: true }),
      });
    }
    // The changes of many issues at once. From memory of Jira Cloud's REST API v3; not verified.
    if (method === 'POST' && url.pathname === '/rest/api/3/changelog/bulkfetch') {
      const unknown = Object.keys(body).filter(
        (name) => !['issueIdsOrKeys', 'fieldIds', 'maxResults', 'nextPageToken'].includes(name),
      );
      if (unknown.length) throw new Error(`fake Jira: unexpected changelog request ${unknown.join(', ')}`);
      if (options.changelogAnswer !== undefined) return json(200, options.changelogAnswer);
      const asked: string[] = body.issueIdsOrKeys ?? [];
      if (asked.length === 0 || asked.length > 1000)
        return json(400, { errorMessages: ['issueIdsOrKeys must hold 1 to 1000 issues'] });
      const wanted: string[] = (body.fieldIds ?? []).map((id: string) => id.toLowerCase());
      const flat: Array<{ issueId: string; change: FakeChange }> = [];
      for (const idOrKey of asked) {
        const issue = issues.find((i, at) => i.key === idOrKey || String(10_000 + at) === idOrKey);
        if (!issue) continue;
        for (const change of options.changelogs?.[issue.key] ?? []) {
          const items = change.items.filter(
            (item) => wanted.length === 0 || wanted.includes((item.fieldId ?? item.field).toLowerCase()),
          );
          if (items.length > 0)
            flat.push({ issueId: String(10_000 + issues.indexOf(issue)), change: { ...change, items } });
        }
      }
      const start = body.nextPageToken ? Number(body.nextPageToken) : 0;
      const size = Math.min(options.changelogPageSize ?? 1000, body.maxResults ?? 1000);
      const grouped = new Map<string, FakeChange[]>();
      for (const { issueId, change } of flat.slice(start, start + size)) {
        grouped.set(issueId, [...(grouped.get(issueId) ?? []), change]);
      }
      return json(200, {
        issueChangeLogs: [...grouped].map(([issueId, changeHistories]) => ({ issueId, changeHistories })),
        ...(start + size < flat.length ? { nextPageToken: String(start + size) } : {}),
      });
    }
    const board = url.pathname.match(/^\/rest\/agile\/1\.0\/board\/(\d+)(\/sprint)?$/);
    if (method === 'GET' && board) {
      const found = options.boards?.[Number(board[1])];
      if (!found) return json(404, { errorMessages: ['The requested board cannot be viewed'] });
      if (!board[2]) return json(200, { id: Number(board[1]), name: found.name, type: 'scrum' });
      const unknown = [...url.searchParams.keys()].filter(
        (name) => !['state', 'startAt', 'maxResults'].includes(name),
      );
      if (unknown.length) throw new Error(`fake Jira: unexpected sprint query ${url.search}`);
      const states = (url.searchParams.get('state') ?? 'active,future,closed').split(',');
      const all = found.sprints.filter((sprint) => states.includes(String(sprint.state)));
      const startAt = Number(url.searchParams.get('startAt') ?? 0);
      const size = Math.min(pageSize, Number(url.searchParams.get('maxResults') ?? pageSize));
      return json(200, {
        maxResults: size,
        startAt,
        isLast: startAt + size >= all.length,
        values: all.slice(startAt, startAt + size),
      });
    }
    const one = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)$/);
    if (method === 'GET' && one) {
      const issue = issues.find((i) => i.key === decodeURIComponent(one[1] ?? ''));
      if (!issue || hidden(issue.key)) return json(404, { errorMessages: ['Issue does not exist'] });
      const wanted = (url.searchParams.get('fields') ?? '').split(',');
      // Jira works out an issue's sub-tasks from its data, not from the search index.
      const subtasks = issues
        .filter((i) => (i.fields.parent as { key?: string } | undefined)?.key === issue.key)
        .map((i) => ({ key: i.key, fields: { summary: i.fields.summary } }));
      return json(200, {
        key: issue.key,
        fields: Object.fromEntries(
          Object.entries(withIds({ ...issue.fields, subtasks })).filter(([name]) => wanted.includes(name)),
        ),
      });
    }

    /*
     * The write endpoints. Like the adapter that calls them, these shapes are written from memory of
     * Jira Cloud's REST API v3 and are NOT verified against a real Jira site.
     */
    // Every field of the site, in one answer. From memory of Jira Cloud's REST API v3; not verified.
    if (method === 'GET' && url.pathname === '/rest/api/3/field') {
      if (url.search) throw new Error(`fake Jira: unexpected fields query ${url.search}`);
      return json(200, options.fieldList ?? DEFAULT_FIELD_LIST);
    }
    // The people in the site-admins group, for the Settings page's list of who could be an admin.
    // From memory of Jira Cloud's REST API v3; not verified.
    if (method === 'GET' && url.pathname === '/rest/api/3/group/member') {
      return json(200, {
        values: [
          {
            displayName: 'Site Admin',
            emailAddress: 'site.admin@example.test',
            accountType: 'atlassian',
            active: true,
          },
        ],
      });
    }
    if (method === 'GET' && url.pathname === '/rest/api/3/mypermissions') {
      if (options.permissionsAnswer !== undefined) return json(200, options.permissionsAnswer);
      const asked = (url.searchParams.get('permissions') ?? '').split(',').filter(Boolean);
      return json(200, {
        permissions: Object.fromEntries(
          asked.map((key) => [
            key,
            { key, havePermission: !(options.deniedPermissions ?? []).includes(key) },
          ]),
        ),
      });
    }
    if (method === 'GET' && url.pathname === '/rest/api/3/myself') {
      if (account) {
        return json(200, {
          accountId: account.accountId,
          displayName: account.displayName,
          ...(account.emailAddress === undefined ? {} : { emailAddress: account.emailAddress }),
          self: 'https://elsewhere.example/user',
        });
      }
      return json(200, { accountId: FAKE_ACCOUNT, displayName: 'Rangefinder' });
    }
    const commentList = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)\/comment$/);
    if (commentList) {
      const key = decodeURIComponent(commentList[1] ?? '');
      if (!issues.some((i) => i.key === key)) return json(404, { errorMessages: ['Issue does not exist'] });
      const all = comments.get(key) ?? [];
      if (method === 'GET') {
        const unknown = [...url.searchParams.keys()].filter(
          (name) => !['startAt', 'maxResults', 'orderBy'].includes(name),
        );
        if (unknown.length) throw new Error(`fake Jira: unexpected comment query ${url.search}`);
        const startAt = Number(url.searchParams.get('startAt') ?? 0);
        const size = Math.min(pageSize, Number(url.searchParams.get('maxResults') ?? pageSize));
        return json(200, {
          startAt,
          maxResults: size,
          total: all.length,
          comments: all.slice(startAt, startAt + size).map((c) => ({
            ...c,
            author: {
              accountId: authors.get(c.id) ?? 'someone-else',
              // Jira names the account that wrote a comment, where it is one the site knows.
              ...((): { displayName?: string } => {
                const known = Object.values(options.accounts ?? {}).find(
                  (held) => held.accountId === authors.get(c.id),
                );
                return known ? { displayName: known.displayName } : {};
              })(),
            },
            updated: updatedAt.get(c.id),
            created: createdAt.get(c.id),
          })),
        });
      }
      if (method === 'POST') {
        // A person who may not write may not comment either.
        if (account?.readOnly)
          return json(403, { errorMessages: ['You do not have permission. secret detail'] });
        const refused = commentProblem(body);
        if (refused) return json(400, { errorMessages: [refused] });
        const id = addComment(key, body.body, account?.accountId ?? FAKE_ACCOUNT);
        return json(201, { id, body: body.body });
      }
    }
    const oneComment = url.pathname.match(/^\/rest\/api\/3\/issue\/([^/]+)\/comment\/([^/]+)$/);
    if (method === 'PUT' && oneComment) {
      const key = decodeURIComponent(oneComment[1] ?? '');
      const comment = (comments.get(key) ?? []).find((c) => c.id === oneComment[2]);
      if (!comment) return json(404, { errorMessages: ['Comment does not exist'] });
      const refused = commentProblem(body);
      if (refused) return json(400, { errorMessages: [refused] });
      comment.body = body.body;
      updatedAt.set(comment.id, tick());
      return json(200, { id: comment.id, body: comment.body });
    }
    if (method === 'POST' && url.pathname === '/rest/api/3/issue') {
      const denied = mayNotWrite();
      if (denied) return denied;
      const fields: Record<string, unknown> = body?.fields ?? {};
      const allowed = ['project', 'parent', 'issuetype', 'summary', 'description', 'labels', TEAM_FIELD];
      const extra = [...Object.keys(body ?? {}).filter((k) => k !== 'fields'), ...Object.keys(fields)].filter(
        (k) => !allowed.includes(k),
      );
      // A status, an assignee, a transition: the adapter must never send one, so the fake does not take one.
      if (extra.length) throw new Error(`fake Jira: unexpected field on a new issue: ${extra.join(', ')}`);
      const project = (fields.project as { key?: string } | undefined)?.key ?? '';
      const parent = (fields.parent as { key?: string } | undefined)?.key ?? '';
      const type = (fields.issuetype as { name?: string } | undefined)?.name ?? '';
      const summary = fields.summary;
      const labels = fields.labels ?? [];
      const errors: Record<string, string> = {};
      if (typeof summary !== 'string' || summary.trim() === '')
        errors.summary = 'You must specify a summary.';
      else if (summary.length > 255) errors.summary = 'Summary must be less than 255 characters.';
      else if (/[\r\n]/.test(summary))
        errors.summary = 'The summary is invalid because it contains newline characters.';
      // A feature has no parent; a story or sub-task made under something must name one that exists.
      if (
        (fields.parent !== undefined ||
          (type === (options.typeNames ?? CLASSIC_TYPE_NAMES).task && options.tasksWithoutParent !== true)) &&
        !issues.some((i) => i.key === parent)
      )
        errors.parent = 'Could not find issue by id or key.';
      for (const required of options.requiredOnCreate?.[type] ?? []) {
        if (fields[required] === undefined || fields[required] === null)
          errors[required] = `${required} is required.`;
      }
      if (!type) errors.issuetype = 'Specify an issue type.';
      if (
        !Array.isArray(labels) ||
        labels.some((l) => typeof l !== 'string' || l === '' || /\s/.test(l) || l.length > 255)
      )
        errors.labels = 'The label is invalid: it must not contain spaces.';
      if (fields.description !== undefined && adfProblem(fields.description))
        errors.description = 'Invalid document.';
      if (Object.keys(errors).length) return json(400, { errorMessages: [], errors });
      const highest = Math.max(
        0,
        ...issues.filter((i) => i.key.startsWith(`${project}-`)).map((i) => Number(i.key.split('-')[1])),
      );
      const key = `${project}-${highest + 1}`;
      createdHere.add(key);
      issues.push({
        key,
        fields: {
          summary,
          issuetype: { name: type },
          // Jira decides where a new issue starts; the request has no say.
          status: { name: options.initialStatus ?? 'Backlog' },
          ...(fields.parent === undefined
            ? {}
            : {
                parent: {
                  key: parent,
                  fields: {
                    issuetype: issues.find((i) => i.key === parent)?.fields.issuetype ?? { name: 'Story' },
                  },
                },
              }),
          labels,
          description: fields.description ?? null,
          ...(fields[TEAM_FIELD] === undefined ? {} : { [TEAM_FIELD]: fields[TEAM_FIELD] }),
        },
      });
      return json(201, { id: String(20_000 + highest), key, self: `${url.origin}/rest/api/3/issue/${key}` });
    }
    if (method === 'POST' && url.pathname === '/rest/api/3/issueLink') {
      const denied = mayNotWrite();
      if (denied) return denied;
      const typeName = (body?.type as { name?: string } | undefined)?.name ?? '';
      const inward = issues.find((i) => i.key === (body?.inwardIssue as { key?: string } | undefined)?.key);
      const outward = issues.find((i) => i.key === (body?.outwardIssue as { key?: string } | undefined)?.key);
      if (!typeName || !inward || !outward)
        return json(404, { errorMessages: ['No issue link type or issue.'] });
      const hold = (issue: JiraIssue, link: Record<string, unknown>) => {
        const held = Array.isArray(issue.fields.issuelinks) ? issue.fields.issuelinks : [];
        issue.fields.issuelinks = [...held, link];
      };
      // Each end sees the other, as in Jira: the inward issue lists the outward one, and the reverse.
      hold(inward, { type: { name: typeName }, outwardIssue: { key: outward.key } });
      hold(outward, { type: { name: typeName }, inwardIssue: { key: inward.key } });
      return new Response(null, { status: 201 });
    }
    throw new Error(`fake Jira: unexpected request ${method} ${url.pathname}`);
  };

  return {
    fetch: fetchImpl as typeof fetch,
    calls,
    failNext: (with_, body) => {
      failure = { with_, body };
    },
    comments: (issueKey) => comments.get(issueKey) ?? [],
    addComment,
    issue: (key) => issues.find((i) => i.key === key),
    requests,
    failNextRank: (status, body) => {
      rankFailure = { status, body };
    },
    failWhen: (matches, status) => {
      failureWhen = { matches, status };
    },
  };
}
