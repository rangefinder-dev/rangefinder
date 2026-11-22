import { CommandAgent } from '@rangefinder-dev/adapter-agent-command';
import { JiraTracker } from '@rangefinder-dev/adapter-jira';
import { InMemoryTracker, sampleData } from '@rangefinder-dev/adapter-memory';
import type { AgentRuntime, Clock, Identity, Tracker } from '@rangefinder-dev/ports';
import { ConfigError, type RangefinderConfig } from './config.js';
import { LocalIdentity } from './local-identity.js';

export interface Deps {
  config: RangefinderConfig;
  tracker: Tracker;
  identity: Identity;
  clock: Clock;
  /** Null when no agent is configured: checks then run their rules only. */
  agent: AgentRuntime | null;
}

export type Env = Record<string, string | undefined>;

/**
 * The one place that knows which adapters are in use.
 * Secrets come from the environment, by the names the config gives; they are never in the config itself.
 */
export function compose(config: RangefinderConfig, env: Env = process.env): Deps {
  return {
    config,
    tracker: makeTracker(config, env),
    agent: config.agent.kind === 'command' ? new CommandAgent(config.agent, env) : null,
    identity: makeIdentity(config),
    clock: { now: () => new Date() },
  };
}

function makeTracker(config: RangefinderConfig, env: Env): Tracker {
  const tracker = config.tracker;
  switch (tracker.kind) {
    case 'memory':
      return new InMemoryTracker(sampleData());
    case 'jira':
      return new JiraTracker(tracker, {
        email: secret(env, tracker.auth.emailEnv, 'tracker.auth.emailEnv'),
        token: secret(env, tracker.auth.tokenEnv, 'tracker.auth.tokenEnv'),
      });
  }
}

function secret(env: Env, name: string, setting: string): string {
  const value = env[name];
  if (!value) throw new ConfigError(`The environment variable ${name} (named by ${setting}) is not set.`);
  return value;
}

function makeIdentity(config: RangefinderConfig): Identity {
  switch (config.identity.kind) {
    case 'local':
      return new LocalIdentity(config.identity.user);
  }
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);

/** Refuses combinations that would let anyone on the network act as the local user. */
export function assertSafeToServe(config: RangefinderConfig): void {
  if (config.demo && config.tracker.kind !== 'memory') {
    throw new ConfigError(
      'Refusing to serve real tracker data in demo mode: demo switches safety checks off. Set demo to false.',
    );
  }
  if (config.identity.kind === 'local' && !config.demo && !LOOPBACK_HOSTS.has(config.server.host)) {
    throw new ConfigError(
      `Refusing to serve on ${config.server.host} with local identity: anyone who can reach it would act as ` +
        `${config.identity.user.name}. Bind to 127.0.0.1, or configure a real identity provider.`,
    );
  }
}
