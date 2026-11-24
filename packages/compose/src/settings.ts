import type { Actor, SettingSchemas, StoredOverride, StoreProblem } from '@rangefinder-dev/store';
import { z } from 'zod';
import { type RangefinderConfig, RangefinderConfigSchema } from './config.js';

/**
 * The settings that may be changed from the app, and nothing else may be. Each is one entry here:
 * the key as the config file spells it, the schema the file itself uses for that value, and how to
 * read it from a config and write it into one. The file gives the default; a stored value
 * overrides it; removing the stored value returns to the file's.
 *
 * Anything that decides who may do what, where data comes from or goes to, or whether Rangefinder
 * may write, is deliberately not here: see docs/settings.md.
 */
export interface SettingDefinition {
  /** The setting's place in the config file, dotted. */
  readonly key: string;
  readonly label: string;
  /** One line, for the settings page. */
  readonly description: string;
  readonly schema: z.ZodType;
  /** The value in `config`, or why the setting means nothing for this deployment. */
  read(config: RangefinderConfig): { value: unknown } | { whyNot: string };
  /** A copy of `config` with the value in place. Only called with a value the schema passed, where the setting applies. */
  write(config: RangefinderConfig, value: unknown): RangefinderConfig;
}

function define<S extends z.ZodType>(entry: {
  key: string;
  label: string;
  description: string;
  schema: S;
  read(config: RangefinderConfig): { value: z.output<S> } | { whyNot: string };
  write(config: RangefinderConfig, value: z.output<S>): RangefinderConfig;
}): SettingDefinition {
  return { ...entry, write: (config, value) => entry.write(config, value as z.output<S>) };
}

// The schemas are the config file's own, taken from where it defines them, so that the app and
// the file can never disagree about what a value may be.
const board = RangefinderConfigSchema.shape.board.unwrap().shape;
const jira = RangefinderConfigSchema.shape.tracker.options[2].shape;

/**
 * Every column, each a number or null. The file may leave columns out and take the book's
 * defaults; a change from the app may not, so that what was sent is exactly what is stored and
 * what the history shows, and never a value the sender did not see.
 */
const wholeLimits = z.strictObject(
  Object.fromEntries(
    Object.entries(board.limits.unwrap().shape).map(([column, limit]) => [column, limit.unwrap()]),
  ),
) as unknown as z.ZodType<RangefinderConfig['board']['limits']>;

const NOT_JIRA = 'It is a setting of the Jira tracker, and the tracker here is not Jira.';

export const SETTINGS: readonly SettingDefinition[] = [
  define({
    key: 'board.limits',
    label: 'Work-in-progress limits',
    description: 'The most work each column of the Team board may hold; empty means no limit.',
    schema: wholeLimits,
    read: (config) => ({ value: config.board.limits }),
    write: (config, limits) => ({ ...config, board: { ...config.board, limits } }),
  }),
  define({
    key: 'board.releasedWithinDays',
    label: 'Days a released slice stays listed',
    description: 'How long a released slice stays on the Upstream and Release boards.',
    schema: board.releasedWithinDays.unwrap(),
    read: (config) => ({ value: config.board.releasedWithinDays }),
    write: (config, releasedWithinDays) => ({ ...config, board: { ...config.board, releasedWithinDays } }),
  }),
  define({
    key: 'board.upstreamLimit',
    label: 'Limit on slices in delivery',
    description:
      'The most slices that may be in delivery at once on the Upstream board; empty means no limit.',
    schema: board.upstreamLimit.unwrap(),
    read: (config) => ({ value: config.board.upstreamLimit }),
    write: (config, upstreamLimit) => ({ ...config, board: { ...config.board, upstreamLimit } }),
  }),
  define({
    key: 'tracker.defects.urgentPriorities',
    label: 'Priorities that make a defect urgent',
    description:
      'The priority names that mean "fix first"; letter case is ignored, and none means no defect is urgent.',
    schema: jira.defects.unwrap().shape.urgentPriorities.unwrap(),
    read: (config) => {
      if (config.tracker.kind !== 'jira') return { whyNot: NOT_JIRA };
      // Whether defects are read at all, and as which issue type, is the file's to say.
      if (!config.tracker.defects) {
        return { whyNot: 'Defects are not read here: tracker.defects is not set in the config file.' };
      }
      return { value: config.tracker.defects.urgentPriorities };
    },
    write: (config, urgentPriorities) =>
      config.tracker.kind === 'jira' && config.tracker.defects
        ? {
            ...config,
            tracker: { ...config.tracker, defects: { ...config.tracker.defects, urgentPriorities } },
          }
        : config,
  }),
  define({
    key: 'tracker.stageLabels',
    label: 'Labels that say a stage',
    description:
      'A Jira label for each upstream stage the workflow has no status for; empty means no label says it.',
    schema: jira.stageLabels.unwrap(),
    read: (config) =>
      config.tracker.kind === 'jira' ? { value: config.tracker.stageLabels ?? {} } : { whyNot: NOT_JIRA },
    write: (config, stageLabels) =>
      config.tracker.kind === 'jira' ? { ...config, tracker: { ...config.tracker, stageLabels } } : config,
  }),
];

const BY_KEY: ReadonlyMap<string, SettingDefinition> = new Map(
  SETTINGS.map((setting) => [setting.key, setting]),
);
export const SETTING_KEYS: readonly string[] = SETTINGS.map((setting) => setting.key);

/** The setting of that name, or undefined: looked up in a Map, so no inherited name is ever one. */
export const settingOf = (key: unknown): SettingDefinition | undefined =>
  typeof key === 'string' ? BY_KEY.get(key) : undefined;

/** What a store needs to know of the registry: each key's schema. */
export function settingSchemas(): SettingSchemas {
  return new Map(SETTINGS.map((setting) => [setting.key, setting.schema]));
}

/** What kind of form suits a setting, worked out from its schema. "json" is the fallback: the value as text. */
export type SettingHint =
  | { kind: 'number'; min: number; max: number; nullable: boolean }
  | { kind: 'text-list'; maxItems: number; maxLength: number }
  | { kind: 'number-map'; keys: string[]; min: number; max: number; nullable: boolean }
  | { kind: 'text-map'; keys: string[] }
  | { kind: 'json' };

type Json = Record<string, unknown>;
const isJson = (value: unknown): value is Json => typeof value === 'object' && value !== null;

function numberOf(node: unknown): { min: number; max: number; nullable: boolean } | null {
  if (!isJson(node)) return null;
  if (Array.isArray(node.anyOf) && node.anyOf.length === 2) {
    const number = node.anyOf.find((one) => isJson(one) && one.type !== 'null');
    const nothing = node.anyOf.some((one) => isJson(one) && one.type === 'null');
    const inner = numberOf(number);
    return inner && nothing ? { ...inner, nullable: true } : null;
  }
  if (node.type !== 'integer' && node.type !== 'number') return null;
  if (typeof node.minimum !== 'number' || typeof node.maximum !== 'number') return null;
  return { min: node.minimum, max: node.maximum, nullable: false };
}

export function hintOf(schema: z.ZodType): SettingHint {
  let node: Json;
  try {
    // What may be sent, not what it becomes: the form is filled in before any tidying is done.
    node = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Json;
  } catch {
    return { kind: 'json' };
  }
  const number = numberOf(node);
  if (number) return { kind: 'number', ...number };
  if (node.type === 'array' && isJson(node.items) && node.items.type === 'string') {
    const { maxItems } = node;
    const { maxLength } = node.items;
    if (typeof maxItems === 'number' && typeof maxLength === 'number') {
      return { kind: 'text-list', maxItems, maxLength };
    }
  }
  if (node.type === 'object' && isJson(node.properties) && node.additionalProperties === false) {
    const keys = Object.keys(node.properties);
    const parts = Object.values(node.properties);
    if (keys.length > 0 && parts.every((part) => isJson(part) && part.type === 'string')) {
      return { kind: 'text-map', keys };
    }
    const numbers = parts.map(numberOf);
    const [first] = numbers;
    if (
      first &&
      numbers.every((n) => n && n.min === first.min && n.max === first.max && n.nullable === first.nullable)
    ) {
      return { kind: 'number-map', keys, ...first };
    }
  }
  return { kind: 'json' };
}

export interface EffectiveSetting {
  key: string;
  label: string;
  description: string;
  hint: SettingHint;
  /** The value in use. Null when the setting does not apply here. */
  value: unknown;
  /** What the config file alone gives: what "return to the config file's value" returns to. */
  fileValue: unknown;
  source: 'file' | 'app';
  /** Who changed it in the app and when; null when the value is the file's. */
  by: Actor | null;
  at: string | null;
  /** False when the setting means nothing for this deployment, and then `whyNot` says why. */
  applies: boolean;
  whyNot: string | null;
}

export interface Effective {
  /** The file's config with every valid stored value in place. */
  config: RangefinderConfig;
  settings: EffectiveSetting[];
  /** Stored values that were left out, and why. */
  problems: StoreProblem[];
}

/**
 * The config in use: the file's, with the stored values that still fit applied over it. Only the
 * registry's own keys can be changed here, through each entry's own `write`; a stored row of any
 * other name, or with a value its schema refuses, is reported and changes nothing.
 */
export function effectiveConfig(
  file: RangefinderConfig,
  stored: { overrides: readonly StoredOverride[]; problems: readonly StoreProblem[] },
): Effective {
  const problems: StoreProblem[] = [...stored.problems];
  const byKey = new Map<string, StoredOverride>();
  for (const override of stored.overrides) {
    if (settingOf(override.key)) byKey.set(override.key, override);
    else
      problems.push({
        key: String(override.key).slice(0, 200),
        message: 'is not a setting that can be changed in the app',
      });
  }
  let config = file;
  const settings = SETTINGS.map((setting): EffectiveSetting => {
    const common = {
      key: setting.key,
      label: setting.label,
      description: setting.description,
      hint: hintOf(setting.schema),
    };
    const fromFile = setting.read(file);
    const override = byKey.get(setting.key);
    if ('whyNot' in fromFile) {
      if (override)
        problems.push({ key: setting.key, message: 'is changed in the app but does not apply here' });
      return {
        ...common,
        value: null,
        fileValue: null,
        source: 'file',
        by: null,
        at: null,
        applies: false,
        whyNot: fromFile.whyNot,
      };
    }
    const file_ = { ...common, fileValue: fromFile.value, applies: true, whyNot: null };
    if (!override) return { ...file_, value: fromFile.value, source: 'file', by: null, at: null };
    // Checked again here, whatever the store did: this is the last step before a value is in use.
    const parsed = setting.schema.safeParse(override.value);
    if (!parsed.success) {
      problems.push({ key: setting.key, message: 'no longer fits the setting' });
      return { ...file_, value: fromFile.value, source: 'file', by: null, at: null };
    }
    config = setting.write(config, parsed.data);
    return { ...file_, value: parsed.data, source: 'app', by: override.by, at: override.at };
  });
  return { config, settings, problems };
}

/** The settings that apply, in the shape of the config file: what "settings export" prints. */
export function settingsAsConfig(settings: readonly EffectiveSetting[]): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const setting of settings) {
    if (!setting.applies) continue;
    const path = setting.key.split('.');
    let at = root;
    for (const part of path.slice(0, -1)) {
      const next = at[part];
      if (typeof next === 'object' && next !== null) at = next as Record<string, unknown>;
      else {
        const made: Record<string, unknown> = {};
        at[part] = made;
        at = made;
      }
    }
    at[path.at(-1) ?? setting.key] = setting.value;
  }
  return root;
}
