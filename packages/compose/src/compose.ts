import { InMemoryTracker, sampleData } from '@rangefinder-dev/adapter-memory';
import type { Clock, Identity, Tracker } from '@rangefinder-dev/ports';
import { ConfigError, type RangefinderConfig } from './config.js';
import { LocalIdentity } from './local-identity.js';

export interface Deps {
  config: RangefinderConfig;
  tracker: Tracker;
  identity: Identity;
  clock: Clock;
}

/** The one place that knows which adapters are in use. */
export function compose(config: RangefinderConfig): Deps {
  return {
    config,
    tracker: makeTracker(config),
    identity: makeIdentity(config),
    clock: { now: () => new Date() },
  };
}

function makeTracker(config: RangefinderConfig): Tracker {
  switch (config.tracker.kind) {
    case 'memory':
      return new InMemoryTracker(sampleData());
  }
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
  if (config.identity.kind === 'local' && !config.demo && !LOOPBACK_HOSTS.has(config.server.host)) {
    throw new ConfigError(
      `Refusing to serve on ${config.server.host} with local identity: anyone who can reach it would act as ` +
        `${config.identity.user.name}. Bind to 127.0.0.1, or configure a real identity provider.`,
    );
  }
}
