import { ApiAgentConfigSchema } from '@rangefinder-dev/adapter-agent-api';
import { expect, test } from 'vitest';
import {
  BACKEND_CATEGORIES,
  backendCatalog,
  checkBackendChange,
  kindsOfSchema,
  registeredBackends,
  registryWithPlannedKind,
} from './backends.js';
import {
  makeAgent,
  makeDeployments,
  makeDocuments,
  makeFlagService,
  makeNotifier,
  makeObservability,
  makeSourceControl,
  makeTracker,
} from './compose.js';
import {
  DeploymentsBackendSchema,
  DocumentsBackendSchema,
  FlagServiceBackendSchema,
  NotifierBackendSchema,
  ObservabilityBackendSchema,
  RangefinderConfigSchema,
  SourceControlBackendSchema,
  TrackerBackendSchema,
} from './config.js';

const SCHEMAS = {
  // A tenant may set only a model over its API: a command agent runs a program on the server itself.
  agent: ApiAgentConfigSchema,
  tracker: TrackerBackendSchema,
  sourceControl: SourceControlBackendSchema,
  documents: DocumentsBackendSchema,
  deployments: DeploymentsBackendSchema,
  notifier: NotifierBackendSchema,
  observability: ObservabilityBackendSchema,
  flagService: FlagServiceBackendSchema,
} as const;

// Every secret name in an example holds something that every adapter accepts.
const ENV = new Proxy({} as Record<string, string>, { get: () => 'https://hooks.example/placeholder' });

/** A minimal config around one example, with the other parts off. */
function configWith(category: string, section: unknown) {
  const base: Record<string, unknown> = {
    modules: { plan: false, review: false, boardSummary: false },
    identity: { kind: 'local', user: { id: 'a', name: 'A', email: 'a@example.test' } },
    demo: true,
    tracker: { kind: 'none' },
  };
  base[category] = section;
  return RangefinderConfigSchema.parse(base);
}

test('every category is in the registry, and the registry lists no kind twice', () => {
  const all = registeredBackends();
  expect(Object.keys(all).sort()).toEqual([...BACKEND_CATEGORIES].sort());
  for (const category of BACKEND_CATEGORIES) {
    const ids = all[category].map((one) => one.id);
    expect(new Set(ids).size).toBe(ids.length);
  }
});

test('the kinds the config schema accepts are exactly the available kinds the registry has a schema for', () => {
  for (const category of BACKEND_CATEGORIES) {
    const inSchema = kindsOfSchema(SCHEMAS[category]).sort();
    const registered = registeredBackends()[category];
    const withSchema = registered
      .filter((one) => one.schema !== undefined)
      .map((one) => one.id)
      .sort();
    expect({ category, kinds: inSchema }).toEqual({ category, kinds: withSchema });
    // Nothing in the schema is hidden from the registry.
    for (const kind of inSchema) expect(registered.map((one) => one.id)).toContain(kind);
    // The schema each kind registers is the one that reads that kind.
    for (const one of registered) {
      if (one.schema) expect(kindsOfSchema(one.schema)).toEqual([one.id]);
    }
  }
});

test('an available kind has a schema (or is "none" of a part that may be left out, which is no section) and is wired in', () => {
  for (const category of BACKEND_CATEGORIES) {
    for (const kind of registeredBackends()[category]) {
      if (kind.status === 'planned') {
        // Planned: nothing behind it, so nothing a config could say.
        expect(kind.schema, `${category}/${kind.id}`).toBeUndefined();
        expect(kind.example, `${category}/${kind.id}`).toBeUndefined();
        continue;
      }
      if (
        (category === 'documents' ||
          category === 'deployments' ||
          category === 'observability' ||
          category === 'flagService' ||
          category === 'agent') &&
        kind.id === 'none'
      )
        continue;
      expect(kind.schema, `${category}/${kind.id} has no schema`).toBeDefined();
      if (kind.id === 'none') continue;
      expect(kind.example, `${category}/${kind.id} has no example`).toBeDefined();
      const config = configWith(category, kind.example);
      expect((config as unknown as Record<string, { kind: string }>)[category]?.kind).toBe(kind.id);
      // Composition: the kind is made into an adapter, with no call out.
      const made =
        category === 'tracker'
          ? makeTracker(config, ENV).tracker
          : category === 'sourceControl'
            ? makeSourceControl(config, ENV)
            : category === 'agent'
              ? makeAgent(config, ENV)
              : category === 'documents'
                ? makeDocuments(config, ENV)
                : category === 'flagService'
                  ? makeFlagService(config, ENV)
                  : category === 'deployments'
                    ? makeDeployments(config, ENV)
                    : category === 'observability'
                      ? makeObservability(config, ENV)
                      : makeNotifier(config, ENV);
      expect(made, `${category}/${kind.id} is not composed`).not.toBeNull();
    }
  }
});

test('every field description names a setting of its kind, and says what it is in words', () => {
  for (const category of BACKEND_CATEGORIES) {
    for (const kind of registeredBackends()[category]) {
      for (const field of kind.fields) {
        const top = field.path.split('.')[0] ?? '';
        const shape = (kind.schema as { shape?: Record<string, unknown> } | undefined)?.shape ?? {};
        expect(Object.keys(shape), `${category}/${kind.id}/${field.path}`).toContain(top);
        expect(field.label.length).toBeGreaterThan(3);
        expect(field.help.length).toBeGreaterThan(10);
        expect(field.help).not.toContain('\u2014');
        if (field.type === 'choice') expect(field.choices?.length).toBeGreaterThan(1);
      }
    }
  }
});

test('no kind is only planned, and a kind that is not registered cannot be chosen', () => {
  const catalog = backendCatalog();
  const planned = (category: keyof typeof catalog) =>
    catalog[category].kinds.filter((one) => one.status === 'planned').map((one) => one.id);
  // Every kind has an adapter now: nothing is only planned, and a kind that is not registered cannot be chosen.
  expect(planned('sourceControl')).toEqual([]);
  expect(planned('tracker')).toEqual([]);
  for (const id of ['future-tracker']) {
    expect(RangefinderConfigSchema.safeParse({ tracker: { kind: id } }).success).toBe(false);
  }
});

test('the catalog holds no schema, example or value: only descriptions', () => {
  const text = JSON.stringify(backendCatalog());
  expect(text).not.toContain('example.atlassian.net');
  expect(text).not.toContain('EXAMPLE_');
  expect(text).not.toContain('schema');
});

test('checkBackendChange: unknown and planned kinds are refused in plain words', () => {
  const unknown = checkBackendChange({ sourceControl: { kind: 'svn' } }, {});
  expect(unknown.problems).toEqual([expect.objectContaining({ path: 'sourceControl.kind' })]);
  // A synthetic planned kind, so that the test does not depend on which backends are still planned.
  const registry = registryWithPlannedKind('tracker', 'future-tracker', 'Future Tracker');
  const future = checkBackendChange({ tracker: { kind: 'future-tracker', tokenEnv: 'X' } }, {}, registry);
  expect(future.problems[0]?.message).toBe(
    'Future Tracker is not available yet, so it cannot be chosen or saved. Nothing has been built for it.',
  );
  // GitLab, Bitbucket, Azure Repos and Azure Boards have adapters now, so they are not refused.
  expect(checkBackendChange({ tracker: { kind: 'azure-boards', tokenEnv: 'X' } }, {}).problems).toEqual([]);
  expect(checkBackendChange({ sourceControl: { kind: 'azure-repos', tokenEnv: 'X' } }, {}).problems).toEqual(
    [],
  );
  expect(checkBackendChange({ sourceControl: { kind: 'gitlab', tokenEnv: 'X' } }, {}).problems).toEqual([]);
  expect(checkBackendChange({ sourceControl: { kind: 'bitbucket', tokenEnv: 'X' } }, {}).problems).toEqual(
    [],
  );
  expect(checkBackendChange({ tracker: { kind: 'jira' } }, {}).problems).toEqual([]);
  expect(checkBackendChange({ tracker: 'jira', notifier: null }, {}).problems).toEqual([]);
});

test('checkBackendChange: a change of kind drops the old settings, and names them without a value', () => {
  const saved = { notifier: { kind: 'webhook', urlEnv: 'SECRET_NAME_ONE', format: 'slack' } };
  const change = checkBackendChange(
    { notifier: { kind: 'teams', urlEnv: 'SECRET_NAME_ONE', format: 'slack' } },
    saved,
  );
  expect(change.sent.notifier).toEqual({ kind: 'teams', urlEnv: 'SECRET_NAME_ONE' });
  expect(change.warnings).toHaveLength(1);
  expect(change.warnings[0]).toContain('from Webhook');
  expect(change.warnings[0]).toContain('to Microsoft Teams');
  expect(change.warnings[0]).toContain('Name of the secret that holds the webhook address');
  expect(change.warnings[0]).not.toContain('SECRET_NAME_ONE');
  // The same kind again: nothing is dropped and nothing is said, and a stray key is left for the schema to refuse.
  const same = checkBackendChange(
    { notifier: { kind: 'teams', stray: 1 } },
    { notifier: { kind: 'teams', urlEnv: 'A' } },
  );
  expect(same.warnings).toEqual([]);
  expect(same.sent.notifier).toEqual({ kind: 'teams', stray: 1 });
});

test('alerts and measures are an optional part: "none" leaves the section out, and a switch drops the old kind', () => {
  expect(backendCatalog().observability.absentWhenNone).toBe(true);
  const turnedOff = checkBackendChange(
    { observability: null },
    { observability: { kind: 'prometheus', baseUrl: 'https://m.example.com', tokenEnv: 'SECRET_NAME_ONE' } },
  );
  expect(turnedOff.problems).toEqual([]);
  expect(turnedOff.warnings[0]).toContain('drops what was set for Prometheus');
  const switched = checkBackendChange(
    { observability: { kind: 'grafana', baseUrl: 'https://g.example.com', tokenEnv: 'X', queries: [] } },
    { observability: { kind: 'prometheus', baseUrl: 'https://m.example.com', queries: [{ name: 'a' }] } },
  );
  expect(switched.sent.observability).toEqual({
    kind: 'grafana',
    baseUrl: 'https://g.example.com',
    tokenEnv: 'X',
  });
  expect(JSON.stringify(switched.warnings)).not.toContain('SECRET_NAME_ONE');
});
