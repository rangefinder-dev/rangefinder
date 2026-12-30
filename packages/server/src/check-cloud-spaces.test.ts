import {
  InMemorySourceControl,
  InMemoryTracker,
  sampleData,
  sampleSourceControl,
} from '@rangefinder-dev/adapter-memory';
import { type RangefinderConfig, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { expect, test } from 'vitest';
import { type CheckParts, checkSection } from './check.js';

/* The Setup check's lines about cloud spaces: said in words, nothing called, and no token shown. */

const TOKEN = 'rf_check-token-0123456789';

const config = (spaces: Record<string, unknown> | undefined): RangefinderConfig =>
  RangefinderConfigSchema.parse({
    modules: { plan: true, review: false, boardSummary: false },
    tracker: { kind: 'memory' },
    sourceControl: { kind: 'memory' },
    identity: { kind: 'local', user: { id: 'u', name: 'Ada', email: 'ada@example.com' } },
    handoff: {
      cloud: {
        enabled: true,
        baseUrl: 'https://agents.example',
        tokenEnv: 'RF_CLOUD_TOKEN',
        repos: { 'acme/web': 'https://github.com/acme/web' },
        ...(spaces ? { spaces } : {}),
      },
    },
  });

function parts(given: RangefinderConfig): CheckParts {
  const tracker = new InMemoryTracker(sampleData());
  return {
    config: given,
    configPath: '/etc/rangefinder/config.yaml',
    tracker: () => ({ tracker, trackerWriter: null }),
    sourceControl: () => new InMemorySourceControl(sampleSourceControl()),
    agent: () => null,
    notifier: () => null,
    env: { RF_CLOUD_TOKEN: TOKEN },
  };
}

test('spaces off: the check says nothing about spaces', async () => {
  const section = await checkSection(parts(config(undefined)), 'agent');
  expect(section.lines.join('\n')).not.toMatch(/Cloud spaces/);
  expect(section.lines.join('\n')).toMatch(/Hand-off to the cloud: on/);
});

test('spaces on: it says what a hand-off then does, that approval stays in cloud-agents, and that it did not call cloud-agents', async () => {
  const section = await checkSection(parts(config({ enabled: true })), 'agent');
  const text = section.lines.join('\n');
  expect(text).toMatch(/Cloud spaces: on/);
  expect(text).toMatch(/Rangefinder never approves a plan there/);
  expect(text).toMatch(/this check does not call it/);
  expect(text).toMatch(/plan draft is not asked of a cloud planner/);
  expect(text).not.toContain(TOKEN);
  expect(section.problems).toEqual([]);
});

test('spaces and the planner draft on: it says the planner reads, and what comes back is checked as a local draft is', async () => {
  const section = await checkSection(parts(config({ enabled: true, planDraft: true })), 'agent');
  expect(section.lines.join('\n')).toMatch(/read-only planner session/);
});
