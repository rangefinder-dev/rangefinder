import { InMemoryAgentDispatch, sampleCloudSummary } from '@rangefinder-dev/adapter-memory';
import { compose, type Deps, RangefinderConfigSchema } from '@rangefinder-dev/compose';
import { dispatchUnavailable } from '@rangefinder-dev/ports';
import { expect, test } from 'vitest';
import { cloudHandoffCommand } from './cloud-handoff-command.js';
import { InputError } from './plan-commands.js';

// Never a real cloud-agents: the dispatch is the one held in memory, and the token is a made-up string.
const TOKEN = 'rf_unit-test-token-0123456789';
const config = (cloud: boolean) =>
  RangefinderConfigSchema.parse({
    modules: { plan: true, review: false, boardSummary: false },
    tracker: { kind: 'memory' },
    identity: { kind: 'local', user: { id: 'demo', name: 'Demo User', email: 'demo@example.com' } },
    defaultTeam: null,
    demo: true,
    ...(cloud
      ? {
          handoff: {
            cloud: {
              enabled: true,
              baseUrl: 'https://cloud-agents.example',
              tokenEnv: 'CLOUD_AGENTS_TOKEN',
              repos: { 'insurer/claims-service': 'https://github.com/acme/claims-service' },
            },
          },
        }
      : {}),
  });

function world() {
  const deps: Deps = compose(config(true), { CLOUD_AGENTS_TOKEN: TOKEN });
  const dispatch = new InMemoryAgentDispatch();
  deps.cloudDispatch = dispatch;
  return { deps, dispatch };
}
const opts = { key: 'CLAIM-2', check: false, another: false, comment: 'Handing off early, on purpose.' };

test('--cloud sends the pack, says the run is cloud-agents’, and never says anything was pushed by us', async () => {
  const w = world();
  const said = await cloudHandoffCommand(w.deps, opts);
  expect(w.dispatch.calls.map((c) => c.call)).toEqual(['createSession', 'sendMessage', 'readSummary']);
  expect(said.out.join('\n')).toMatch(/Cloud run .* on rf\/CLAIM-2-/);
  expect(said.err.join('\n')).toMatch(/Rangefinder did not push, open a pull request or move a ticket/);
  expect(said.out.join('\n') + said.err.join('\n')).not.toContain(TOKEN);
});

test('--check reads the run, shows the draft pull request, and calls the proof captured, never verified', async () => {
  const w = world();
  await cloudHandoffCommand(w.deps, opts);
  const id = w.dispatch.sessionIds[0] ?? '';
  w.dispatch.script(
    id,
    sampleCloudSummary({
      sessionId: id,
      run: { status: 'IDLE', running: false },
      branch: { name: 'rf/CLAIM-2-x', pushed: true, commitsAhead: 2, sha: null },
      pullRequest: { number: 9, url: 'https://github.com/acme/claims-service/pull/9', draft: true },
      push: { recorded: true, status: 'draft_opened', code: 'ok' },
    }),
  );
  const said = await cloudHandoffCommand(w.deps, { ...opts, check: true });
  const out = said.out.join('\n');
  expect(out).toContain('Draft pull request 9: https://github.com/acme/claims-service/pull/9');
  expect(out).toMatch(/Proof: captured by the runner/);
  expect(out).not.toMatch(/\bverified\b/i);
});

test('--check before any start says there is nothing to check', async () => {
  const w = world();
  await expect(cloudHandoffCommand(w.deps, { ...opts, check: true })).rejects.toThrow(InputError);
});

test('it is refused, in words, where cloud hand-off is not switched on', async () => {
  const deps = compose(config(false), {});
  await expect(cloudHandoffCommand(deps, opts)).rejects.toThrow(/handoff\.cloud\.enabled/);
});

test('a refusal from cloud-agents reaches the person in plain words, without the token', async () => {
  const w = world();
  w.dispatch.failNext = {
    call: 'createSession',
    error: dispatchUnavailable('token_expired', 'cloud-agents answered 401', { status: 401 }),
  };
  const error = await cloudHandoffCommand(w.deps, opts).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(InputError);
  expect((error as Error).message).toMatch(/expired/i);
  expect((error as Error).message).not.toContain(TOKEN);
});

test('a second start while the last one is going needs --another', async () => {
  const w = world();
  await cloudHandoffCommand(w.deps, opts);
  await expect(cloudHandoffCommand(w.deps, opts)).rejects.toThrow(/--another/);
  await cloudHandoffCommand(w.deps, { ...opts, another: true });
  expect(w.dispatch.sessionIds).toHaveLength(2);
});
