import {
  compose,
  effectiveConfig,
  identityProbe,
  makeDeployments,
  makeFlagService,
  makeMailer,
  type OutboundControls,
  openConfiguredStore,
  type RangefinderConfig,
} from '@rangefinder-dev/compose';
import type { CheckParts } from './check.js';

type Env = Record<string, string | undefined>;

/**
 * The config the server would serve with: the file's, with what was changed in the app. A store
 * that cannot be read is the settings section's to report, so here it simply changes nothing and
 * every other section is still checked.
 */
export function inUse(config: RangefinderConfig, env: Env): RangefinderConfig {
  try {
    const store = openConfiguredStore(config, env, { mode: 'read' });
    if (!store) return config;
    try {
      return effectiveConfig(config, store.settings.all()).config;
    } finally {
      store.close();
    }
  } catch {
    return config;
  }
}

/**
 * Each integration built on its own, with the others left out, so that a secret missing for one
 * does not stop the rest from being tried.
 *
 * `outbound` is the tenant's controls on a shared server (`Live.outbound`): every adapter, and the
 * sign-in provider look, is then built to reach out through the tenant's guarded fetch (deny list,
 * pinned connection, budgets), so the check cannot be used to probe an address the tenant admin
 * typed. Left out (the command line, a single config file) nothing changes.
 */
export function checkParts(
  config: RangefinderConfig,
  configPath: string,
  env: Env,
  outbound?: OutboundControls,
): CheckParts {
  const options = outbound ? { outbound } : {};
  const bare: RangefinderConfig = {
    ...config,
    // The platform's own sign-in is made by the deployment that serves sign-up, not by a part: built
    // here it would refuse (a single config file cannot have one), and say so of every section.
    // Sign-in is its own section, which takes the real one; the parts below never use it.
    identity:
      config.identity.kind === 'platform'
        ? { kind: 'local', user: { id: 'check', name: 'Check', email: 'check@example.invalid' } }
        : config.identity,
    tracker: { kind: 'none' },
    sourceControl: { kind: 'none' },
    notifier: { kind: 'none' },
    agent: { kind: 'none' },
    documents: undefined,
    observability: undefined,
    flagService: undefined,
    deployments: undefined,
  };
  return {
    config,
    configPath,
    identity: () => identityProbe(config, outbound ? { fetch: outbound.fetch } : {}),
    documents: () => compose({ ...bare, documents: config.documents }, env, options).documents ?? null,
    observability: () =>
      compose({ ...bare, observability: config.observability }, env, options).observability ?? null,
    flagService: () => makeFlagService(config, env, outbound),
    deployments: () => makeDeployments(config, env, outbound),
    email: () => makeMailer(config.email, env, 'email', outbound ? { fetch: outbound.fetch } : {}),
    tracker: () => compose({ ...bare, tracker: config.tracker }, env, options),
    sourceControl: () =>
      compose({ ...bare, sourceControl: config.sourceControl }, env, options).sourceControl,
    notifier: () => compose({ ...bare, notifier: config.notifier }, env, options).notifier,
    agent: () => compose({ ...bare, agent: config.agent }, env, options).agent,
  };
}

/** The values the config names by variable, in every form they are sent in: none may be printed. */
export function secretsOf(config: RangefinderConfig, env: Env): string[] {
  const names: string[] = [];
  if (config.tracker.kind === 'jira') names.push(config.tracker.auth.emailEnv, config.tracker.auth.tokenEnv);
  if (config.tracker.kind === 'azure-boards') names.push(config.tracker.tokenEnv);
  if (config.tracker.kind === 'jira-server') names.push(config.tracker.tokenEnv);
  // An app's key is not among them: it is only ever used to sign, and is sent nowhere.
  if (config.sourceControl.kind === 'github' && config.sourceControl.tokenEnv !== undefined) {
    names.push(config.sourceControl.tokenEnv);
  }
  if (config.sourceControl.kind === 'gitlab') names.push(config.sourceControl.tokenEnv);
  if (config.sourceControl.kind === 'bitbucket') {
    names.push(config.sourceControl.tokenEnv);
    if (config.sourceControl.usernameEnv !== null) names.push(config.sourceControl.usernameEnv);
  }
  if (config.sourceControl.kind === 'azure-repos') names.push(config.sourceControl.tokenEnv);
  if (config.notifier.kind !== 'none') names.push(config.notifier.urlEnv);
  if (config.email?.kind === 'resend') names.push(config.email.keyEnv);
  if (config.flagService) names.push(config.flagService.tokenEnv);
  if (config.documents) names.push(config.documents.emailEnv, config.documents.tokenEnv);
  if (config.observability?.tokenEnv) names.push(config.observability.tokenEnv);
  if (config.deployments) names.push(config.deployments.tokenEnv);
  if (config.agent.kind === 'api') names.push(config.agent.apiKeyEnv);
  // The store's key is never printed by anything; this is the second lock, as for the others.
  if (config.store) names.push(config.store.keyEnv);
  const values = names.flatMap((name) => (env[name] ? [env[name].trim()] : []));
  // What a harness is allowed to see is often its key, and a harness may print what it was given.
  // Short values (a region, a flag) are left alone: removing them would only spoil the words.
  if (config.agent.kind === 'command') {
    for (const name of config.agent.env) {
      const value = env[name]?.trim();
      if (value && value.length >= 12) values.push(value);
    }
  }
  if (config.tracker.kind === 'jira') {
    const email = env[config.tracker.auth.emailEnv];
    const token = env[config.tracker.auth.tokenEnv];
    if (email && token) values.push(Buffer.from(`${email}:${token}`).toString('base64'));
  }
  if (config.tracker.kind === 'azure-boards') {
    const token = env[config.tracker.tokenEnv];
    // Sent as the password of basic authentication with no user name.
    if (token) values.push(Buffer.from(`:${token}`).toString('base64'));
  }
  if (config.tracker.kind === 'jira-server') {
    const token = env[config.tracker.tokenEnv];
    // Sent as a bearer token.
    if (token) values.push(`Bearer ${token}`);
  }
  if (config.observability?.tokenEnv) {
    const token = env[config.observability.tokenEnv];
    // Sent as a bearer token.
    if (token) values.push(`Bearer ${token.trim()}`);
  }
  if (config.email?.kind === 'resend') {
    const key = env[config.email.keyEnv];
    // Sent as a bearer key.
    if (key) values.push(`Bearer ${key.trim()}`);
  }
  // The collector's headers: the whole variable, each line of it and each value, so that none is printed.
  const headersEnv = config.telemetry?.headersEnv;
  const headersText = headersEnv ? env[headersEnv] : undefined;
  if (headersText) {
    values.push(headersText, headersText.trim());
    for (const line of headersText.split(/\r?\n/)) {
      const at = line.indexOf(':');
      const value = (at >= 0 ? line.slice(at + 1) : line).trim();
      if (value.length >= 4) values.push(value, `Bearer ${value}`);
    }
  }
  return values;
}
