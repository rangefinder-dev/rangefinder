import { z } from 'zod';
import type { Args } from './args.js';
import { type Client, type Reply, Unreachable } from './client.js';
import { DEFAULT_BLOCKED_BY, type Facts } from './fragment.js';
import { type Category, matchStatuses, STAGES } from './stages.js';
import { oneLine } from './text.js';

/** The most pages of any list this script reads. */
export const MAX_PAGES = 20;
const SAMPLE_LABEL = 'rangefinder-sample';

export interface Ctx {
  client: Client;
  args: Args;
  say: (line: string) => void;
  facts: Facts;
  project: { id: string; key: string; teamManaged: boolean | null };
  counts: { created: number; wouldCreate: number; manual: number };
}

/** A step that cannot go on. What it says is already safe to print. */
class Stop extends Error {}

const stopRead = (reply: Reply, what: string): Stop =>
  new Stop(`tried: HTTP ${reply.status}, could not read ${what}; this step was not done`);

function shape<T>(schema: z.ZodType<T>, body: unknown, what: string): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new Stop(
      `not understood: Jira answered ${what} in a shape this script does not know; this step was not done`,
    );
  }
  return parsed.data;
}

function needOk(reply: Reply, what: string): void {
  if (!reply.ok) throw stopRead(reply, what);
}

/** Runs one step: a refusal or a shape it does not know ends that step, never the run. */
export async function guard(ctx: Ctx, title: string, step: () => Promise<void>): Promise<void> {
  ctx.say('');
  ctx.say(title);
  try {
    await step();
  } catch (error) {
    if (error instanceof Stop || error instanceof Unreachable) ctx.say(`   ${error.message}`);
    else throw error;
  }
}

const sentence = (ctx: Ctx, line: string) => ctx.say(`   ${oneLine(line)}`);

function wouldCreate(ctx: Ctx, what: string) {
  ctx.counts.wouldCreate += 1;
  sentence(ctx, `would create: ${what}`);
}
function created(ctx: Ctx, what: string) {
  ctx.counts.created += 1;
  sentence(ctx, `created: ${what}`);
}
const already = (ctx: Ctx, what: string) => sentence(ctx, `already there: ${what}`);
const readBack = (ctx: Ctx, what: string) => sentence(ctx, `read back: ${what}`);
/** What to say of a write that did not work. A refusal is certain; no answer, or a 5xx, is not. */
function tried(reply: Reply): string {
  if (reply.status === 0) {
    return 'tried: no answer came (it timed out or could not be reached); not confirmed created, check Jira by hand before trying again';
  }
  if (reply.status >= 500) {
    return `tried: HTTP ${reply.status}; not confirmed created, check Jira by hand before trying again`;
  }
  return `tried: HTTP ${reply.status} (nothing was created)`;
}

/** A write. A request that gets no answer is a reply with status 0, so the caller can say it is not confirmed. */
async function send(ctx: Ctx, path: string, body: unknown): Promise<Reply> {
  try {
    return await ctx.client.post(path, body);
  } catch (error) {
    if (error instanceof Unreachable) return { status: 0, ok: false, body: undefined };
    throw error;
  }
}

function byHand(ctx: Ctx, words: string, short: string, failed?: Reply) {
  ctx.counts.manual += 1;
  ctx.facts.manual.push(short);
  const lead = failed ? `${tried(failed)}; ` : '';
  sentence(ctx, `${lead}not possible by the API, do this by hand: ${words}`);
}

const line = oneLine;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const idOf = (body: unknown): string | null => {
  const parsed = z.object({ id: z.union([z.string(), z.number()]) }).safeParse(body);
  return parsed.success ? String(parsed.data.id) : null;
};

// ---------------------------------------------------------------------------------------------
// 1. The account and the project
// ---------------------------------------------------------------------------------------------

const ProjectSchema = z.object({
  id: z.string(),
  key: z.string(),
  name: z.string().optional(),
  style: z.string().optional(),
  issueTypes: z
    .array(z.object({ id: z.string(), name: z.string(), subtask: z.boolean().optional() }))
    .optional(),
});
const IssueTypesSchema = z.array(
  z.object({ id: z.string(), name: z.string(), subtask: z.boolean().optional() }),
);

export interface Opening {
  teamManaged: boolean | null;
  projectId: string;
  types: Array<{ id: string; name: string; subtask: boolean }>;
}

/** Step 1. A failure here ends the run: nothing else makes sense without the account and the project. */
export async function openingStep(ctx: Ctx): Promise<Opening | null> {
  ctx.say('1. The account and the project');
  const { client, args } = ctx;
  let me: Reply;
  let project: Reply;
  try {
    me = await client.get('/rest/api/3/myself');
    if (!me.ok) {
      sentence(
        ctx,
        `tried: HTTP ${me.status} asking who the account is: the email or token was not accepted, or the account may not use the API. Nothing else was asked.`,
      );
      return null;
    }
    project = await client.get(`/rest/api/3/project/${args.project}?expand=issueTypes`);
  } catch (error) {
    if (error instanceof Unreachable) {
      sentence(ctx, `${error.message}. Nothing else was asked.`);
      return null;
    }
    throw error;
  }
  // Nothing Jira says about the account is printed: a name is whatever its owner typed.
  sentence(ctx, 'account: read');
  if (!project.ok) {
    sentence(
      ctx,
      `tried: HTTP ${project.status} reading project ${args.project}: it does not exist, or this account cannot see it. Nothing else was asked.`,
    );
    return null;
  }
  const parsed = ProjectSchema.safeParse(project.body);
  if (!parsed.success) {
    sentence(
      ctx,
      'not understood: Jira answered about the project in a shape this script does not know. Nothing else was asked.',
    );
    return null;
  }
  const p = parsed.data;
  // UNVERIFIED API SHAPE: `style` is "next-gen" for a team-managed project and "classic" for a company-managed one.
  const teamManaged = p.style === 'next-gen' ? true : p.style === 'classic' ? false : null;
  sentence(ctx, `project: ${p.key}${p.name ? ` "${line(p.name)}"` : ''} (id ${p.id})`);
  if (teamManaged === true) {
    sentence(
      ctx,
      'It is team-managed (style next-gen). What that means below: the public API cannot add issue types, fields or statuses to a',
    );
    sentence(
      ctx,
      'team-managed project, so those are listed for you to do by hand in Project settings. Link types and versions can be made by the API.',
    );
  } else if (teamManaged === false) {
    sentence(
      ctx,
      'It is company-managed (style classic). What that means below: its issue types, fields, screens and statuses belong to schemes and',
    );
    sentence(
      ctx,
      "workflows that this script never changes. It can create a field or an issue type on the site, but putting either on this project's",
    );
    sentence(
      ctx,
      'screens and issue type scheme, and every status, is for you to do by hand in Jira settings.',
    );
  } else {
    sentence(
      ctx,
      'The project did not say whether it is team-managed or company-managed. It is treated as team-managed: nothing is created for it by the API except link types, versions and sample issues.',
    );
  }
  ctx.project = { id: p.id, key: p.key, teamManaged };
  let types = p.issueTypes;
  if (types === undefined) {
    // UNVERIFIED API SHAPE: GET /rest/api/3/issuetype/project?projectId= lists the types a project can use.
    const listed = await client.get(`/rest/api/3/issuetype/project?projectId=${encodeURIComponent(p.id)}`);
    needOk(listed, "the project's issue types");
    types = shape(IssueTypesSchema, listed.body, 'the issue types');
  }
  return {
    teamManaged,
    projectId: p.id,
    types: types.map((t) => ({ id: t.id, name: t.name, subtask: t.subtask === true })),
  };
}

// ---------------------------------------------------------------------------------------------
// 2. Issue types
// ---------------------------------------------------------------------------------------------

const squash = (name: string) => name.toLowerCase().replace(/[\s_-]+/g, '');

interface WantedType {
  word: string;
  config: 'feature' | 'slice' | 'task' | null;
  aliases: readonly string[];
  /** Not needed: without it the config says there is none, and goes on. */
  optional?: boolean;
}

/** The classic mapping: Epic = feature, Story = slice, Sub-task = task. */
const CLASSIC_TYPES: readonly WantedType[] = [
  { word: 'Epic', config: 'feature', aliases: ['epic'] },
  { word: 'Story', config: 'slice', aliases: ['story'] },
  { word: 'Sub-task', config: 'task', aliases: ['subtask'] },
  { word: 'Bug', config: null, aliases: ['bug'] },
];

/**
 * The book's mapping: Epic = slice, so that each task has its slice as its parent; a level above epic
 * = feature, where the plan has one (Jira's own name for it is Initiative); Task = task. A level above
 * epic is a Jira plan matter and cannot be added by the API, so it is optional here.
 */
/** feature-link: Epic = feature, Story = slice, Task = task (tied to its slice by a link, not a parent). */
const LINK_TYPES: readonly WantedType[] = [
  { word: 'Epic', config: 'feature', aliases: ['epic'] },
  { word: 'Story', config: 'slice', aliases: ['story'] },
  { word: 'Task', config: 'task', aliases: ['task'] },
  { word: 'Bug', config: null, aliases: ['bug'] },
];

const BOOK_TYPES: readonly WantedType[] = [
  { word: 'Initiative', config: 'feature', aliases: ['initiative'], optional: true },
  { word: 'Epic', config: 'slice', aliases: ['epic'] },
  { word: 'Task', config: 'task', aliases: ['task'] },
  { word: 'Bug', config: null, aliases: ['bug'] },
];

export async function issueTypesStep(ctx: Ctx, opening: Opening): Promise<void> {
  const here = (aliases: readonly string[]) => opening.types.find((t) => aliases.includes(squash(t.name)));
  for (const wanted of ctx.args.mapping === 'slice-epic'
    ? BOOK_TYPES
    : ctx.args.mapping === 'feature-link'
      ? LINK_TYPES
      : CLASSIC_TYPES) {
    const found = here(wanted.aliases);
    if (found) {
      already(ctx, `issue type ${found.name}`);
      if (wanted.config) ctx.facts.issueTypes[wanted.config] = found.name;
    } else if (wanted.optional && wanted.config === 'feature') {
      ctx.facts.issueTypes.feature = null;
      sentence(
        ctx,
        `no issue type ${wanted.word} (a level above epic) in this project: written as ${wanted.config}: null, so no ${wanted.config} is read. Where the Jira plan has such a level, add it by hand, then run the script again.`,
      );
    } else {
      const words =
        opening.teamManaged === false
          ? `Jira settings, Issues, Issue type schemes: add "${wanted.word}" to this project's scheme.`
          : `Project settings, Issue types, Add issue type: "${wanted.word}"${wanted.word === 'Sub-task' ? ' (a sub-task level type)' : ''}.`;
      byHand(ctx, words, `issue type ${wanted.word} is missing: add it by hand.`);
    }
  }

  const release = here(['release']);
  if (release) {
    already(ctx, `issue type ${release.name} (for releases)`);
    ctx.facts.releaseIssueType = release.name;
    return;
  }
  if (opening.teamManaged !== false) {
    byHand(
      ctx,
      'Project settings, Issue types, Add issue type: "Release" (a standard type, not a sub-task). It is the type Rangefinder reads releases from.',
      'issue type Release is missing: add it by hand, then run the script again.',
    );
    return;
  }
  // Company-managed: a type that exists on the site but not in this project is a scheme matter.
  // UNVERIFIED API SHAPE: GET /rest/api/3/issuetype lists every issue type on the site.
  const all = await ctx.client.get('/rest/api/3/issuetype');
  needOk(all, "the site's issue types");
  const onSite = shape(IssueTypesSchema, all.body, "the site's issue types").find((t) =>
    same(t.name, 'Release'),
  );
  if (onSite) {
    byHand(
      ctx,
      'the issue type "Release" exists on the site but is not in this project. Add it to the project\'s issue type scheme (Jira settings, Issues, Issue type schemes).',
      'issue type Release is on the site but not in this project: add it to the issue type scheme.',
    );
    return;
  }
  if (!ctx.args.apply) {
    wouldCreate(
      ctx,
      "issue type Release (on the site; adding it to this project's issue type scheme is by hand)",
    );
    return;
  }
  // UNVERIFIED API SHAPE: POST /rest/api/3/issuetype {name, description, type: "standard"} makes a site-wide type.
  const made = await send(ctx, '/rest/api/3/issuetype', {
    name: 'Release',
    description:
      'A release: a named business decision that holds slices behind one release flag. Read by Rangefinder.',
    type: 'standard',
  });
  if (!made.ok) {
    byHand(
      ctx,
      'Jira settings, Issues, Issue types, Add issue type: "Release", then add it to this project\'s issue type scheme.',
      'issue type Release could not be created: add it by hand.',
      made,
    );
    return;
  }
  created(ctx, 'issue type Release (on the site)');
  const check = await ctx.client.get(
    `/rest/api/3/issuetype/project?projectId=${encodeURIComponent(opening.projectId)}`,
  );
  const inProject = check.ok
    ? IssueTypesSchema.safeParse(check.body).data?.some((t) => same(t.name, 'Release')) === true
    : false;
  readBack(ctx, `issue type Release ${inProject ? 'is in this project' : 'is not in this project yet'}`);
  if (inProject) ctx.facts.releaseIssueType = 'Release';
  else {
    byHand(
      ctx,
      'add the new issue type "Release" to this project\'s issue type scheme (Jira settings, Issues, Issue type schemes), then run the script again.',
      'issue type Release exists but is not in the project: add it to the issue type scheme, then run again.',
    );
  }
}

// ---------------------------------------------------------------------------------------------
// 3 and 4. Fields
// ---------------------------------------------------------------------------------------------

const FieldsSchema = z.array(
  z.object({
    id: z.string(),
    name: z.string(),
    schema: z.object({ type: z.string().optional() }).optional(),
    scope: z.object({ project: z.object({ id: z.string().optional() }).optional() }).optional(),
  }),
);
type FieldRow = z.infer<typeof FieldsSchema>[number];

async function listFields(ctx: Ctx): Promise<FieldRow[]> {
  const reply = await ctx.client.get('/rest/api/3/field');
  needOk(reply, "the site's fields");
  return shape(FieldsSchema, reply.body, 'the list of fields');
}

/**
 * The fields of that name this project can use, and a line for each that it cannot. A field scoped
 * to another project is not this project's. A site-wide field is not taken for a team-managed
 * project, which (not verified) cannot use one.
 */
function usable(ctx: Ctx, fields: FieldRow[], name: string, opening: Opening, say: boolean): FieldRow[] {
  const mine: FieldRow[] = [];
  for (const f of fields) {
    if (!same(f.name, name)) continue;
    const owner = f.scope?.project?.id;
    if (owner === opening.projectId || (owner === undefined && opening.teamManaged === false)) mine.push(f);
    else if (say) {
      sentence(
        ctx,
        owner !== undefined
          ? `a field called "${name}" (${f.id}) belongs to another project and is not used here`
          : `a site-wide field called "${name}" (${f.id}) exists; a team-managed project cannot use one (not verified), so it is not used here`,
      );
    }
  }
  return mine;
}

interface FieldPlan {
  name: string;
  /** Jira's custom field type key and its searcher. */
  type: string;
  searcher: string;
  schemaTypes: string[];
  kind: string;
  options: string[];
  handWords: string;
  short: string;
  assign: (id: string) => void;
}

const screensWords = (name: string) =>
  `check that "${name}" is on the screens this project's issue types use (Jira settings, Issues, Screens), so that people can see and set it.`;

async function fieldStep(ctx: Ctx, opening: Opening, plan: FieldPlan): Promise<void> {
  const fields = await listFields(ctx);
  const found = usable(ctx, fields, plan.name, opening, true);
  if (found.length > 1) {
    byHand(
      ctx,
      `more than one field is called "${plan.name}": decide which one the project uses and put its id in the config by hand.`,
      `${plan.name}: more than one field has that name; choose one by hand.`,
    );
    return;
  }
  const one = found[0];
  if (one) {
    const type = one.schema?.type ?? 'unknown';
    if (!plan.schemaTypes.includes(type)) {
      byHand(
        ctx,
        `the field "${plan.name}" (${one.id}) is of type ${type}, and Rangefinder needs ${plan.kind}. Change or replace it in Jira.`,
        `${plan.name}: the field is not ${plan.kind}.`,
      );
      return;
    }
    already(ctx, `field "${plan.name}" (${one.id}), ${plan.kind}`);
    plan.assign(one.id);
    if (opening.teamManaged === false) {
      // A second run still owes the same reminder: the script cannot see the screens.
      byHand(ctx, screensWords(plan.name), `${plan.name}: check the field is on the project's screens.`);
    }
    if (plan.options.length > 0) {
      if (opening.teamManaged === false) await topUpOptions(ctx, one.id, plan);
      else {
        sentence(
          ctx,
          `check by hand that it offers these values: ${plan.options.join(', ')}. This script does not change a field that is there on a team-managed project.`,
        );
      }
    }
    return;
  }

  if (opening.teamManaged !== false) {
    byHand(ctx, plan.handWords, plan.short);
    return;
  }
  if (plan.options.length === 0 && plan.kind.includes('single')) {
    byHand(
      ctx,
      `no --team was given, so the field is not created. Give --team NAME for each team and run again (or: ${plan.handWords})`,
      `${plan.name}: give --team NAME for each team, then run again.`,
    );
    return;
  }
  if (!ctx.args.apply) {
    wouldCreate(
      ctx,
      `field "${plan.name}" (${plan.kind}${plan.options.length ? `, with the values ${plan.options.join(', ')}` : ''}); putting it on this project's screens is by hand`,
    );
    return;
  }
  // UNVERIFIED API SHAPE: POST /rest/api/3/field {name, description, type, searcherKey} makes a site-wide custom field.
  const made = await send(ctx, '/rest/api/3/field', {
    name: plan.name,
    description: 'Made by rangefinder-jira-bootstrap for Rangefinder.',
    type: plan.type,
    searcherKey: plan.searcher,
  });
  if (!made.ok) {
    byHand(ctx, plan.handWords, plan.short, made);
    return;
  }
  const id = idOf(made.body);
  if (id === null)
    throw new Stop(
      `not understood: Jira answered the creation of "${plan.name}" in a shape this script does not know; check Jira for the field`,
    );
  created(ctx, `field "${plan.name}" (${id}); it is site-wide, and this script cannot remove it`);
  const optionsOk = plan.options.length === 0 ? true : await addOptions(ctx, id, plan.options);
  // Read back what is there now.
  const after = usable(ctx, await listFields(ctx), plan.name, opening, false).find((f) => f.id === id);
  readBack(
    ctx,
    after
      ? `field "${plan.name}" (${id}), type ${after.schema?.type ?? 'unknown'}`
      : `field ${id} was not in the list of fields`,
  );
  if (after) plan.assign(id);
  if (plan.options.length > 0 && optionsOk) await readOptions(ctx, id, plan.options);
  byHand(
    ctx,
    screensWords(plan.name).replace('check that', 'add').replace(' is on', ' to'),
    `${plan.name}: add the field to the project's screens.`,
  );
}

const ContextsSchema = z.object({ values: z.array(z.object({ id: z.union([z.string(), z.number()]) })) });
const OptionsSchema = z.object({
  values: z.array(z.object({ value: z.string() })),
  isLast: z.boolean().optional(),
});

async function contextOf(ctx: Ctx, fieldId: string): Promise<string | null> {
  // UNVERIFIED API SHAPE: a new custom field has one global context; GET .../context lists it as {values:[{id}]}.
  const reply = await ctx.client.get(`/rest/api/3/field/${encodeURIComponent(fieldId)}/context`);
  if (!reply.ok) return null;
  const parsed = ContextsSchema.safeParse(reply.body);
  const first = parsed.success ? parsed.data.values[0] : undefined;
  return first ? String(first.id) : null;
}

const optionsWords = (options: string[]) =>
  `add these values to the field's options (Jira settings, Issues, Custom fields, the field, Contexts and default value, Edit options): ${options.join(', ')}.`;

async function addOptions(ctx: Ctx, fieldId: string, options: string[], known?: string): Promise<boolean> {
  const context = known ?? (await contextOf(ctx, fieldId));
  if (context === null) {
    byHand(ctx, optionsWords(options), 'Owning team: add the team names as options by hand.');
    return false;
  }
  // UNVERIFIED API SHAPE: POST .../context/{contextId}/option {options:[{value}]} adds options to a select field.
  const added = await send(
    ctx,
    `/rest/api/3/field/${encodeURIComponent(fieldId)}/context/${encodeURIComponent(context)}/option`,
    { options: options.map((value) => ({ value })) },
  );
  if (!added.ok) {
    byHand(ctx, optionsWords(options), 'Owning team: add the team names as options by hand.', added);
    return false;
  }
  return true;
}

/** The options a select field offers, read page by page up to the cap. Null where they cannot be read. */
async function listOptions(
  ctx: Ctx,
  fieldId: string,
): Promise<{ context: string; have: string[]; complete: boolean } | null> {
  const context = await contextOf(ctx, fieldId);
  if (context === null) return null;
  const have: string[] = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    // UNVERIFIED API SHAPE: GET .../context/{contextId}/option answers {values:[{id, value}], isLast} (paged).
    const reply = await ctx.client.get(
      `/rest/api/3/field/${encodeURIComponent(fieldId)}/context/${encodeURIComponent(context)}/option?startAt=${have.length}&maxResults=100`,
    );
    const parsed = reply.ok ? OptionsSchema.safeParse(reply.body) : null;
    if (!parsed?.success) return null;
    have.push(...parsed.data.values.map((v) => v.value));
    if (parsed.data.isLast !== false || parsed.data.values.length === 0)
      return { context, have, complete: true };
  }
  return { context, have, complete: false };
}

async function readOptions(ctx: Ctx, fieldId: string, wanted: string[]): Promise<void> {
  const read = await listOptions(ctx, fieldId);
  if (read === null) {
    sentence(ctx, 'could not read the options back');
    return;
  }
  const missing = wanted.filter((w) => !read.have.some((h) => same(h, w)));
  readBack(
    ctx,
    `options: ${read.have.map(line).join(', ') || 'none'}${missing.length ? ` (missing: ${missing.join(', ')})` : ''}`,
  );
}

/** A select field that is there lacks some of the teams: add them (a dry run says it would). Options are only ever added. */
async function topUpOptions(ctx: Ctx, fieldId: string, plan: FieldPlan): Promise<void> {
  const read = await listOptions(ctx, fieldId);
  if (read === null) {
    byHand(
      ctx,
      `its options could not be read. Check that it offers: ${plan.options.join(', ')}. ${optionsWords(plan.options)}`,
      'Owning team: check the team names are options.',
    );
    return;
  }
  const missing = plan.options.filter((w) => !read.have.some((h) => same(h, w)));
  if (missing.length === 0) {
    already(ctx, `options of "${plan.name}": ${plan.options.join(', ')}`);
    return;
  }
  if (!read.complete) {
    sentence(
      ctx,
      `its options were not read past ${MAX_PAGES} pages, so ${missing.join(', ')} were not added`,
    );
    return;
  }
  if (!ctx.args.apply) {
    wouldCreate(ctx, `options ${missing.join(', ')} on the field "${plan.name}"`);
    return;
  }
  if (await addOptions(ctx, fieldId, missing, read.context)) {
    created(ctx, `options ${missing.join(', ')} on the field "${plan.name}"`);
    await readOptions(ctx, fieldId, plan.options);
  }
}

/** The issue types that carry the owning team: the slice's, the task's and Bug, or only the first. */
function typeWords(ctx: Ctx, first?: boolean): string {
  const book = ctx.args.mapping === 'slice-epic';
  const names = book
    ? ['Epic', 'Task', 'Bug']
    : ctx.args.mapping === 'feature-link'
      ? ['Story', 'Task', 'Bug']
      : ['Story', 'Sub-task', 'Bug'];
  if (first === true) return names[0] ?? '';
  const rest = first === false ? names.slice(1) : names;
  return rest.length > 1 ? `${rest.slice(0, -1).join(', ')} and ${rest[rest.length - 1]}` : (rest[0] ?? '');
}

export function owningTeamStep(ctx: Ctx, opening: Opening): Promise<void> {
  const teams = ctx.args.teams;
  return fieldStep(ctx, opening, {
    name: 'Owning team',
    // UNVERIFIED API SHAPE: the system type keys for a single select and its searcher.
    type: 'com.atlassian.jira.plugin.system.customfieldtypes:select',
    searcher: 'com.atlassian.jira.plugin.system.customfieldtypes:multiselectsearcher',
    schemaTypes: ['option', 'string'],
    kind: 'a single select (or text) field',
    options: teams,
    handWords:
      opening.teamManaged === false
        ? `Jira settings, Issues, Custom fields, Create custom field: Select List (single choice) named "Owning team"${teams.length ? ` with the options ${teams.join(', ')}` : ''}; add it to the screens of ${typeWords(ctx)}. Then run this script again so it can read the field's id.`
        : `Project settings, Issue types: open ${typeWords(ctx, true)}, then Add field, Create new field: Dropdown named "Owning team"${teams.length ? ` with the options ${teams.join(', ')}` : ''}. Do the same for ${typeWords(ctx, false)}. Then run this script again so it can read the field's id.`,
    short: 'Owning team field: add it by hand (see the report), then run the script again for its id.',
    assign: (id) => {
      ctx.facts.owningTeamField = id;
    },
  });
}

export function neededByStep(ctx: Ctx, opening: Opening): Promise<void> {
  return fieldStep(ctx, opening, {
    name: 'Needed by',
    // UNVERIFIED API SHAPE: the system type keys for a date picker and its searcher.
    type: 'com.atlassian.jira.plugin.system.customfieldtypes:datepicker',
    searcher: 'com.atlassian.jira.plugin.system.customfieldtypes:daterange',
    schemaTypes: ['date', 'datetime'],
    kind: 'a date field',
    options: [],
    handWords:
      opening.teamManaged === false
        ? 'Jira settings, Issues, Custom fields, Create custom field: Date Picker named "Needed by"; add it to the screens of the Release issue type. Then run this script again so it can read the field\'s id.'
        : 'Project settings, Issue types: open Release, then Add field, Create new field: Date named "Needed by". Then run this script again so it can read the field\'s id.',
    short: 'Needed by field: add it by hand (see the report), then run the script again for its id.',
    assign: (id) => {
      ctx.facts.neededByField = id;
    },
  });
}

// ---------------------------------------------------------------------------------------------
// 5. Statuses
// ---------------------------------------------------------------------------------------------

const StatusesSchema = z.array(
  z.object({
    name: z.string(),
    statuses: z.array(
      z.object({
        name: z.string(),
        // UNVERIFIED API SHAPE: each status carries statusCategory {key: "new" | "indeterminate" | "done"}.
        statusCategory: z.object({ key: z.string().optional() }).optional(),
      }),
    ),
  }),
);

export async function statusesStep(ctx: Ctx): Promise<void> {
  const reply = await ctx.client.get(`/rest/api/3/project/${ctx.args.project}/statuses`);
  needOk(reply, "the project's statuses");
  const kinds = shape(StatusesSchema, reply.body, 'the statuses');
  const found: Array<{ name: string; category: Category | null }> = [];
  for (const kind of kinds.slice(0, 50)) {
    for (const status of kind.statuses.slice(0, 500)) {
      const name = line(status.name);
      if (name === '' || found.some((n) => same(n.name, name))) continue;
      const key = status.statusCategory?.key;
      found.push({ name, category: key === 'new' || key === 'indeterminate' || key === 'done' ? key : null });
    }
  }
  const names = found.map((f) => f.name);
  const { matches, unmatched, warnings } = matchStatuses(found);
  sentence(
    ctx,
    `the project has ${names.length} status${names.length === 1 ? '' : 'es'}: ${names.join(', ') || 'none'}`,
  );
  sentence(ctx, 'stage         status');
  for (const row of STAGES) {
    const mine = matches.filter((m) => m.stage === row.stage);
    const label = row.stage.padEnd(12);
    if (mine.length > 0) {
      const text = mine
        .map(
          (m) =>
            `${m.status}${m.common ? ' (a common name: check that it means this)' : ''}${m.note ? ` [${m.note}]` : ''}`,
        )
        .join('; ');
      sentence(ctx, `${label}  matched: ${text}`);
    } else {
      sentence(
        ctx,
        `${label}  missing (${row.taskOnly ? 'tasks and defects only' : row.needed ? 'needed' : 'optional'}): ${row.means}`,
      );
    }
  }
  for (const warning of warnings) sentence(ctx, warning);
  if (unmatched.length > 0) {
    sentence(
      ctx,
      `matched no stage: ${unmatched.join(', ')}. Map each in tracker.statusMap, or list it in tracker.ignoreStatuses, by hand.`,
    );
  }
  const missing = STAGES.filter((row) => !row.taskOnly && !matches.some((m) => m.stage === row.stage));
  if (missing.length > 0) {
    ctx.counts.manual += 1;
    const needed = missing.filter((row) => row.needed).map((row) => row.stage);
    sentence(
      ctx,
      `not possible by the API, do this by hand: add the statuses you want for the missing stages in Project settings, Board columns (team-managed), or in the project's workflow (company-managed).${needed.length ? ` Needed: ${needed.join(', ')}.` : ''}`,
    );
    ctx.facts.manual.push(
      `statuses for these stages are not in Jira yet: ${missing.map((row) => row.stage).join(', ')}. Add them by hand, then map them here.`,
    );
  }
  sentence(
    ctx,
    'This script could not check how transitions are set: whether work can move between these statuses is for you to look at in Jira (it matters for moving work, docs/moves.md).',
  );
  ctx.facts.statusMap = matches.map((m) => [m.status, m.stage]);
}

// ---------------------------------------------------------------------------------------------
// 6. Link types
// ---------------------------------------------------------------------------------------------

const LinkTypesSchema = z.object({
  issueLinkTypes: z.array(z.object({ name: z.string(), inward: z.string(), outward: z.string() })),
});

export async function linkTypesStep(ctx: Ctx): Promise<void> {
  const read = async () => {
    const reply = await ctx.client.get('/rest/api/3/issueLinkType');
    needOk(reply, 'the link types');
    return shape(LinkTypesSchema, reply.body, 'the link types').issueLinkTypes;
  };
  let types = await read();
  const wanted = [
    { name: 'Blocks', inward: DEFAULT_BLOCKED_BY, outward: 'blocks', what: 'Blocks' },
    { name: 'Release contains', inward: 'is part of', outward: 'contains', what: 'Release contains' },
  ];
  for (const want of wanted) {
    const there = types.find((t) => same(t.name, want.name));
    if (there) {
      already(ctx, `link type ${there.name} (${there.outward} / ${there.inward})`);
      if (want.name === 'Blocks' && !same(there.inward, want.inward)) {
        sentence(
          ctx,
          `its inward wording is "${line(there.inward)}", not "${want.inward}": the config below says so (blockedByLinkName).`,
        );
      }
    } else if (!ctx.args.apply) {
      wouldCreate(ctx, `link type ${want.name} (${want.outward} / ${want.inward})`);
      continue;
    } else {
      // UNVERIFIED API SHAPE: POST /rest/api/3/issueLinkType {name, inward, outward}; answers 201.
      const made = await send(ctx, '/rest/api/3/issueLinkType', {
        name: want.name,
        inward: want.inward,
        outward: want.outward,
      });
      if (!made.ok) {
        byHand(
          ctx,
          `Jira settings, Issues, Issue linking: add a link type named "${want.name}" with outward "${want.outward}" and inward "${want.inward}".`,
          `link type ${want.name}: add it by hand.`,
          made,
        );
        continue;
      }
      created(ctx, `link type ${want.name}`);
      types = await read();
      const back = types.find((t) => same(t.name, want.name));
      readBack(
        ctx,
        back
          ? `link type ${back.name} (${back.outward} / ${back.inward})`
          : `link type ${want.name} was not in the list`,
      );
      if (!back) continue;
    }
    const final = types.find((t) => same(t.name, want.name));
    if (want.name === 'Release contains' && final) ctx.facts.releaseLinkType = final.name;
    if (want.name === 'Blocks' && final) ctx.facts.blockedByLinkName = final.inward;
  }
}

// ---------------------------------------------------------------------------------------------
// 7. Versions
// ---------------------------------------------------------------------------------------------

const VersionPageSchema = z.object({
  values: z.array(z.object({ name: z.string() })),
  isLast: z.boolean().optional(),
});

/** The project's versions, read page by page up to the cap. `complete` is false when the cap was hit. */
async function readVersions(ctx: Ctx): Promise<{ names: string[]; complete: boolean }> {
  const names: string[] = [];
  let read = 0;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const reply = await ctx.client.get(
      `/rest/api/3/project/${ctx.args.project}/version?startAt=${read}&maxResults=50`,
    );
    needOk(reply, "the project's versions");
    const answer = shape(VersionPageSchema, reply.body, 'the versions');
    names.push(...answer.values.map((v) => v.name));
    read += answer.values.length;
    // An empty page is the last, whatever it says of itself.
    if (answer.isLast === true || answer.values.length === 0) return { names, complete: true };
  }
  return { names, complete: false };
}

export async function versionsStep(ctx: Ctx): Promise<void> {
  const wanted = ctx.args.versions;
  if (wanted.length === 0) {
    sentence(ctx, 'no --version was given: nothing to do');
    return;
  }
  const { names: have, complete } = await readVersions(ctx);
  for (const name of wanted) {
    if (have.some((h) => same(h, name))) {
      already(ctx, `version ${name}`);
      continue;
    }
    if (!complete) {
      sentence(
        ctx,
        `version ${name}: the versions were not read past ${MAX_PAGES} pages, so it cannot be known whether it is there; it was not created`,
      );
      continue;
    }
    if (!ctx.args.apply) {
      wouldCreate(ctx, `version ${name} (not released)`);
      continue;
    }
    // UNVERIFIED API SHAPE: POST /rest/api/3/version {name, projectId (a number), released:false}.
    const made = await send(ctx, '/rest/api/3/version', {
      name,
      projectId: Number(ctx.project.id),
      released: false,
    });
    if (!made.ok) {
      byHand(
        ctx,
        `Project settings, Releases (or Versions), Create version: "${name}".`,
        `version ${name}: add it by hand.`,
        made,
      );
      continue;
    }
    created(ctx, `version ${name} (not released)`);
    const after = await readVersions(ctx);
    readBack(
      ctx,
      after.names.some((h) => same(h, name))
        ? `version ${name} is in the project's list`
        : `version ${name} was not in the list that was read`,
    );
  }
}

// ---------------------------------------------------------------------------------------------
// 8. Sample issues
// ---------------------------------------------------------------------------------------------

const SearchSchema = z.object({
  issues: z.array(
    z.object({ key: z.string(), fields: z.object({ summary: z.string().optional() }).optional() }),
  ),
});

interface SampleIssue {
  kind: 'Initiative' | 'Epic' | 'Story' | 'Sub-task' | 'Task' | 'Bug';
  summary: string;
  parent: number | null;
}

/** In the order they are made: a parent before its children, and the bug last. */
const CLASSIC_SAMPLES: SampleIssue[] = [
  { kind: 'Epic', summary: 'Sample: Customers can see their orders', parent: null },
  { kind: 'Story', summary: 'Sample: A customer can open the list of their orders', parent: 0 },
  { kind: 'Story', summary: 'Sample: A customer can filter the list by date', parent: 0 },
  { kind: 'Sub-task', summary: 'Sample: Add the orders endpoint', parent: 1 },
  { kind: 'Bug', summary: 'Sample: The order list shows a blank page when it is empty', parent: null },
];

/** The book's mapping: slices are epics, a task is a child of its slice, a feature (where there is a type for it) is above. */
const BOOK_SAMPLES: SampleIssue[] = [
  { kind: 'Initiative', summary: 'Sample: Customers can see their orders', parent: null },
  { kind: 'Epic', summary: 'Sample: A customer can open the list of their orders', parent: 0 },
  { kind: 'Epic', summary: 'Sample: A customer can filter the list by date', parent: 0 },
  { kind: 'Task', summary: 'Sample: Add the orders endpoint', parent: 1 },
  { kind: 'Bug', summary: 'Sample: The order list shows a blank page when it is empty', parent: null },
];

/** Without a type above a slice the slices stand alone and the sample feature is left out. */
function samplesFor(ctx: Ctx): SampleIssue[] {
  // Under feature-link the sample tasks would need links, so only the feature, its stories and a bug are made.
  if (ctx.args.mapping === 'feature-link')
    return CLASSIC_SAMPLES.filter((sample) => sample.kind !== 'Sub-task');
  if (ctx.args.mapping !== 'slice-epic') return CLASSIC_SAMPLES;
  if (ctx.facts.issueTypes.feature !== null) return BOOK_SAMPLES;
  return BOOK_SAMPLES.slice(1).map((sample) => ({
    ...sample,
    parent: sample.parent === null || sample.parent === 0 ? null : sample.parent - 1,
  }));
}

export async function sampleIssuesStep(ctx: Ctx, opening: Opening): Promise<void> {
  const SAMPLES = samplesFor(ctx);
  if (!ctx.args.sampleIssues) {
    sentence(ctx, 'not asked for (--sample-issues): nothing to do');
    return;
  }
  // UNVERIFIED API SHAPE: POST /rest/api/3/search/jql {jql, fields, maxResults} answers {issues:[{key, fields:{summary}}]}.
  const search = await send(ctx, '/rest/api/3/search/jql', {
    jql: `project = "${ctx.args.project}" AND labels = "${SAMPLE_LABEL}"`,
    fields: ['summary'],
    maxResults: 50,
  });
  if (!search.ok) {
    sentence(
      ctx,
      `tried: HTTP ${search.status || 'no answer'} looking for issues labelled ${SAMPLE_LABEL}; since that could not be checked, none was created`,
    );
    return;
  }
  const existing = shape(SearchSchema, search.body, 'the search for sample issues').issues;
  const keys: Array<string | null> = SAMPLES.map(
    (sample) => existing.find((issue) => issue.fields?.summary === sample.summary)?.key ?? null,
  );
  const there = keys.filter((key) => key !== null).length;
  if (there === SAMPLES.length) {
    already(ctx, `all ${SAMPLES.length} sample issues (${keys.join(', ')}); none was created`);
    return;
  }
  if (there > 0) {
    sentence(
      ctx,
      `partly there: ${there} of ${SAMPLES.length} sample issues (${keys.filter((key) => key !== null).join(', ')}). The missing ones are made below.`,
    );
  } else if (existing.length > 0) {
    sentence(
      ctx,
      `${existing.length} other issue${existing.length === 1 ? ' is' : 's are'} labelled ${SAMPLE_LABEL} and are left alone`,
    );
  }
  const typeNamed = (kind: SampleIssue['kind']) =>
    opening.types.find((t) => squash(t.name) === squash(kind))?.name ?? null;
  let madeAny = false;
  for (const [index, sample] of SAMPLES.entries()) {
    if (keys[index] !== null) continue;
    const type = typeNamed(sample.kind);
    if (type === null) {
      sentence(ctx, `no issue type ${sample.kind} in this project: "${sample.summary}" was skipped`);
      continue;
    }
    if (!ctx.args.apply) {
      wouldCreate(ctx, `${type} "${sample.summary}" (label ${SAMPLE_LABEL})`);
      continue;
    }
    const parentKey = sample.parent === null ? null : (keys[sample.parent] ?? null);
    const parentType = sample.parent === null ? null : typeNamed(SAMPLES[sample.parent]?.kind ?? 'Epic');
    if (sample.parent !== null && parentKey === null && parentType !== null) {
      sentence(ctx, `its parent is not there, so "${sample.summary}" was not created`);
      continue;
    }
    // UNVERIFIED API SHAPE: POST /rest/api/3/issue {fields:{project:{key}, issuetype:{name}, summary, labels, parent:{key}}}.
    const made = await send(ctx, '/rest/api/3/issue', {
      fields: {
        project: { key: ctx.args.project },
        issuetype: { name: type },
        summary: sample.summary,
        labels: [SAMPLE_LABEL],
        ...(parentKey ? { parent: { key: parentKey } } : {}),
      },
    });
    if (!made.ok) {
      // A failure ends the run of creations: what follows would hang from what did not get made.
      sentence(ctx, `${tried(made)} for ${type} "${sample.summary}". No more sample issues were made.`);
      break;
    }
    const parsed = z.object({ key: z.string() }).safeParse(made.body);
    if (!parsed.success) {
      throw new Stop(
        'not understood: Jira answered the creation of an issue in a shape this script does not know; check Jira for sample issues. No more were made',
      );
    }
    keys[index] = parsed.data.key;
    madeAny = true;
    created(ctx, `${type} ${line(parsed.data.key)} "${sample.summary}"`);
    const back = await ctx.client.get(
      `/rest/api/3/issue/${encodeURIComponent(parsed.data.key)}?fields=summary,labels,issuetype,parent`,
    );
    const readIssue = back.ok
      ? z
          .object({
            fields: z.object({
              summary: z.string(),
              labels: z.array(z.string()),
              issuetype: z.object({ name: z.string() }),
              parent: z.object({ key: z.string() }).nullish(),
            }),
          })
          .safeParse(back.body)
      : null;
    readBack(
      ctx,
      readIssue?.success
        ? `${parsed.data.key}: ${readIssue.data.fields.issuetype.name}, labels ${readIssue.data.fields.labels.join(', ')}${readIssue.data.fields.parent ? `, parent ${readIssue.data.fields.parent.key}` : ''}`
        : `${parsed.data.key} could not be read back`,
    );
  }
  if (madeAny) {
    sentence(
      ctx,
      "Jira's search can lag a few seconds: wait before running with --sample-issues again, or a sample may be made twice.",
    );
  }
}
