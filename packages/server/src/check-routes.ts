import { isAdmin, type Live } from '@rangefinder-dev/compose';
import type { Symptoms, User } from '@rangefinder-dev/core';
import {
  CHECK_TITLES,
  type CheckParts,
  type CheckSection,
  type CheckSectionName,
  checkSection,
  checkSectionNames,
  withoutSecrets,
} from './check.js';
import { checkParts, secretsOf } from './check-parts.js';
import { describeSettings } from './check-settings.js';
import { readSymptoms } from './check-symptoms.js';
import { SettingsRequestError } from './settings.js';

/**
 * The Setup check page's API: what "rangefinder check" says, one integration at a time, for an
 * admin to read without a terminal.
 *
 * Everything here reads. The agent is never sent a prompt from here (that costs money, and the
 * command line has the flag for it), and secrets are taken out of every word before it is sent:
 * the adapters already keep them out, and this is the second lock.
 */

export interface CheckOptions {
  /** Where the secrets the config names are read from. Defaults to the process environment. */
  env?: Record<string, string | undefined>;
  /** How long one section may take in all. Tests pass a short one. */
  sectionTimeoutMs?: number;
  /** Changes the integrations the check is given, for tests: a fake tracker in place of a real one. */
  parts?: (parts: CheckParts) => CheckParts;
  /** How the running server's telemetry exporter has done (the Telemetry section's last send). Left out: not known. */
  telemetryStatus?: CheckParts['telemetryStatus'];
}

export interface CheckSectionsResponse {
  sections: { name: CheckSectionName; title: string }[];
}

export interface CheckSectionResponse {
  section: CheckSection;
}

export interface CheckResponse {
  ok: boolean;
  sections: CheckSection[];
}

function mustBeAdmin(live: Live, user: User): void {
  if (!isAdmin(live.file, user)) throw new SettingsRequestError(403, 'not_admin');
}

/** Which sections there are, for the page to ask for each on its own. Admin only. */
export function checkSectionsFor(live: Live, user: User): CheckSectionsResponse {
  mustBeAdmin(live, user);
  return {
    sections: checkSectionNames(live.deps().config).map((name) => ({ name, title: CHECK_TITLES[name] })),
  };
}

/**
 * What the check is given for a composition, and the secrets to take out of what it says. Reads
 * only. Where the composition has outbound controls (a tenant of a shared server), every call
 * goes through that tenant's own guarded fetch. Not behind an admin check: whoever calls it
 * (the routes below, which check, or the command line, which is run by whoever runs the server)
 * answers for that.
 */
export function checkPartsFor(live: Live, options: CheckOptions): { parts: CheckParts; secrets: string[] } {
  const env = options.env ?? process.env;
  const inUse = live.deps().config;
  const made: CheckParts = {
    // On a shared server the tenant's own guarded fetch: the addresses are the tenant admin's.
    ...checkParts(inUse, 'the config file', env, live.outbound),
    // Told the file's own config: it works out for itself what the store changes, and why not.
    settings: () => describeSettings(live.file, env),
    ...(options.sectionTimeoutMs !== undefined ? { sectionTimeoutMs: options.sectionTimeoutMs } : {}),
    ...(options.telemetryStatus ? { telemetryStatus: options.telemetryStatus } : {}),
    env,
    testAgent: false,
  };
  return { parts: options.parts ? options.parts(made) : made, secrets: secretsOf(live.file, env) };
}

/** One section, tried now. Admin only; never sends the agent a prompt. */
export async function checkSectionFor(
  live: Live,
  user: User,
  options: CheckOptions,
  name: string,
): Promise<CheckSectionResponse> {
  mustBeAdmin(live, user);
  const known = checkSectionNames(live.deps().config).find((one) => one === name);
  if (!known) throw new SettingsRequestError(404, 'unknown_section');
  const { parts, secrets } = checkPartsFor(live, options);
  const report = withoutSecrets({ ok: true, sections: [await checkSection(parts, known)] }, secrets);
  return { section: report.sections[0] as CheckSection };
}

/** Every section at once, as the command does. Admin only. */
export async function checkAllFor(live: Live, user: User, options: CheckOptions): Promise<CheckResponse> {
  mustBeAdmin(live, user);
  const { parts, secrets } = checkPartsFor(live, options);
  const names = checkSectionNames(live.deps().config);
  const sections = await Promise.all(names.map((name) => checkSection(parts, name)));
  return withoutSecrets({ ok: sections.every((s) => s.status !== 'problem'), sections }, secrets);
}

export interface CheckSymptomsResponse {
  /** Null when the board is switched off: the symptoms are read from it. */
  symptoms: Symptoms | null;
  warnings: string[];
}

/** The symptoms from the book that the data shows. Admin only, read only, no model and no names. */
export async function checkSymptomsFor(
  live: Live,
  user: User,
  team: string | undefined,
): Promise<CheckSymptomsResponse> {
  mustBeAdmin(live, user);
  const deps = live.deps();
  if (deps.config.modules.boardSummary !== true) return { symptoms: null, warnings: [] };
  return readSymptoms(deps, { team });
}
