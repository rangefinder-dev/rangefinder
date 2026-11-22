# Rangefinder Walking Skeleton Implementation Plan

> Historical: this is plan 1 of 7 as it was written before the build, kept for the record. It has been carried out. Where the code has since moved on (for example, the in-memory tracker now lives in `adapter-memory`), the code and [../architecture.md](../architecture.md) are right and this is not.

**Goal:** A deployable Rangefinder app that lists sample slices and shows one slice, running end to end from an in-memory tracker through the server to the browser, in one Docker image.

**Architecture:** A pnpm monorepo. `core` holds the domain model and pure rules with no I/O. `ports` holds interfaces. `testing` holds in-memory fakes and contract tests. `server`, `cli` and `web` are composed from a config file by one shared function in `compose`. No database; the app is stateless.

**Tech Stack:** TypeScript (strict), Node (latest release line, pinned), pnpm workspaces, vitest, zod, Biome, Hono, React with Vite, Docker.

**Spec:** [../design/design.md](../design/design.md) (draft 2) and [../design/roadmap.md](../design/roadmap.md).

## Global Constraints

- Terminology: **feature**, **slice**, **task**. Never "story" or "sub-task" in code or UI; those are tracker words and belong only in adapter mapping.
- Package scope: `@rangefinder-dev/*`. All packages `"type": "module"`, `"private": true`.
- `core` imports nothing outside itself except `zod` and `node:crypto`.
- `server`, `cli`, `web` never import an adapter or fake directly. Only `compose` does.
- Every type that crosses a process or network boundary is a zod schema with the TypeScript type inferred from it.
- No client-specific value anywhere: no hosts, project keys, repo names, certificates or data snapshots.
- The tool never moves a ticket, approves or merges. This plan contains no write operations at all.
- Node: the newest release line available when Task 1 runs. Record the major version in `.nvmrc`, `package.json` `engines.node`, and the Dockerfile base image tag, all three the same.
- Default port `4400`. Default bind host `127.0.0.1`.
- Commit messages follow Conventional Commits.

## Review Focus

1. **Unknown slice key** requested from the API or opened in the browser: a 404 with a clear message, never a 500 or a blank page. (Tasks 4 and 6.)
2. **Tracker fails** (throws or times out): the API answers 502 with `{ "error": "tracker_unavailable" }`; the page says the tracker could not be reached and offers retry. (Tasks 4 and 6.)
3. **Config file is missing a field or has a wrong value:** start-up exits with code 1 and a message naming the field. It never starts with a guessed default. (Task 3.)
4. **No slices in flight:** the list page says "No slices in flight", not an empty table. (Task 6.)
5. **A slice with no examples and no feature:** shown, with "No examples agreed yet" and no feature link. (Tasks 1 and 6.)

---

## File Structure

```
.nvmrc
package.json                     workspace root, scripts: build, test, lint, dev
pnpm-workspace.yaml
tsconfig.base.json               strict, composite, NodeNext
biome.json
vitest.workspace.ts
packages/
  core/src/
    stage.ts                     Stage enum and order
    example.ts                   Example schema, exampleHash
    slice.ts                     Feature, Slice, Task schemas
    progress.ts                  sliceProgress rule
    index.ts
  ports/src/
    tracker.ts                   Tracker interface
    identity.ts                  Identity interface, User schema
    clock.ts                     Clock interface
    errors.ts                    PortUnavailableError
    index.ts
  testing/src/
    memory-tracker.ts            InMemoryTracker
    sample-data.ts               insurer example
    tracker-contract.ts          contract test suite
    fixed-clock.ts
    index.ts
  compose/src/
    config.ts                    RangefinderConfig schema, loadConfig
    local-identity.ts            LocalIdentity
    compose.ts                   compose(config) -> Deps
    index.ts
  server/src/
    app.ts                       createApp(deps) -> Hono
    start.ts                     startServer(config)
    index.ts
  cli/src/
    main.ts                      run(argv, io) -> exit code
    bin.ts                       #!/usr/bin/env node
  web/
    index.html
    vite.config.ts
    src/api.ts                   typed fetch client
    src/SlicesPage.tsx
    src/SlicePage.tsx
    src/App.tsx
    src/main.tsx
config/demo.json                 demo config (memory tracker, local identity)
Dockerfile
compose.yaml
.github/workflows/ci.yml
README.md
```

---

### Task 1: Workspace and core model

**Files:**

- Create: root files listed above (`.nvmrc`, `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `biome.json`, `vitest.workspace.ts`, `.gitignore`)
- Create: `packages/core/package.json`, `packages/core/tsconfig.json`, `packages/core/src/{stage,example,slice,progress,index}.ts`
- Test: `packages/core/src/{example,slice,progress}.test.ts`

**Interfaces:**

- Produces:
  - `STAGES = ['backlog','ready','in-build','in-review','handover','in-testing','ready-for-release','released'] as const`; `type Stage`; `StageSchema`; `isTeamDone(stage: Stage): boolean` (true for `ready-for-release` and `released`).
  - `ExampleSchema`: `{ id: string; given: string; when: string; then: string; hash: string }`; `exampleHash(given: string, when: string, then: string): string`; `makeExample(id, given, when, then): Example`.
  - `FeatureSchema`: `{ key: string; title: string }`.
  - `SliceSchema`: `{ key: string; title: string; featureKey: string | null; stage: Stage; intent: string; examples: Example[]; owningTeam: string | null; updatedAt: string }` (`updatedAt` is ISO 8601).
  - `TaskSchema`: `{ key: string; sliceKey: string; title: string; stage: Stage; repo: string | null }`.
  - `sliceProgress(tasks: Task[]): { total: number; teamDone: number }`.

- [ ] **Step 1: Scaffold the workspace.** Root scripts: `build` = `tsc -b`, `test` = `vitest run`, `lint` = `biome check .`. `tsconfig.base.json`: `strict`, `noUncheckedIndexedAccess`, `composite`, `module` and `moduleResolution` `NodeNext`, `target` `ES2023`. Pin Node per Global Constraints.

- [ ] **Step 2: Write the failing tests**

```ts
// example.test.ts
test('hash is 12 hex chars and stable', () => {
  const h = exampleHash('a policy holder', 'they claim one item', 'the claim is recorded');
  expect(h).toMatch(/^[0-9a-f]{12}$/);
  expect(exampleHash('a policy holder', 'they claim one item', 'the claim is recorded')).toBe(h);
});
test('hash changes when any part changes', () => {
  const h = exampleHash('g', 'w', 't');
  expect(exampleHash('g2', 'w', 't')).not.toBe(h);
  expect(exampleHash('g', 'w2', 't')).not.toBe(h);
  expect(exampleHash('g', 'w', 't2')).not.toBe(h);
});
test('parts cannot be shifted across boundaries', () => {
  expect(exampleHash('ab', 'c', 'd')).not.toBe(exampleHash('a', 'bc', 'd'));
});

// slice.test.ts
test('a slice with no examples and no feature is valid', () => {
  const s = SliceSchema.parse({
    key: 'S-1',
    title: 't',
    featureKey: null,
    stage: 'ready',
    intent: '',
    examples: [],
    owningTeam: null,
    updatedAt: '2026-11-22T00:00:00.000Z',
  });
  expect(s.examples).toEqual([]);
});
test('an unknown stage is rejected', () => {
  expect(() => StageSchema.parse('in dev')).toThrow();
});

// progress.test.ts
test('ready-for-release counts as done for the team', () => {
  const t = (stage: Stage) => ({ key: 'k', sliceKey: 'S-1', title: 't', stage, repo: null });
  expect(sliceProgress([t('in-build'), t('ready-for-release'), t('released')])).toEqual({
    total: 3,
    teamDone: 2,
  });
  expect(sliceProgress([])).toEqual({ total: 0, teamDone: 0 });
});
```

- [ ] **Step 3: Run tests to verify they fail.** Run: `pnpm test`. Expected: FAIL, modules not found.

- [ ] **Step 4: Implement the core files.** `exampleHash` is SHA-256 over the three parts joined with the `\u0001` separator, first 12 hex characters.

- [ ] **Step 5: Verify.** Run: `pnpm test && pnpm build && pnpm lint`. Expected: all pass.

- [ ] **Step 6: Commit.** `git commit -m "feat(core): workspace and slice model"`

---

### Task 2: Ports, in-memory tracker, sample data, contract tests

**Files:**

- Create: `packages/ports/src/{tracker,identity,clock,errors,index}.ts`
- Create: `packages/testing/src/{memory-tracker,sample-data,tracker-contract,fixed-clock,index}.ts`
- Test: `packages/testing/src/memory-tracker.test.ts`

**Interfaces:**

- Consumes: Task 1 schemas.
- Produces:
  - `interface Tracker { listSlices(query: { owningTeam?: string }): Promise<Slice[]>; getSlice(key: string): Promise<Slice | null>; getFeature(key: string): Promise<Feature | null>; listTasks(sliceKey: string): Promise<Task[]> }`
  - `UserSchema`: `{ id: string; name: string; email: string }`; `interface Identity { identify(request: { headers: Record<string, string | undefined>; remoteAddress: string }): Promise<User | null> }`
  - `interface Clock { now(): Date }`
  - `class PortUnavailableError extends Error { constructor(port: 'tracker', cause?: unknown) }`
  - `class InMemoryTracker implements Tracker { constructor(seed: { features: Feature[]; slices: Slice[]; tasks: Task[] }) ; failNextCall(): void }`
  - `sampleData(): { features: Feature[]; slices: Slice[]; tasks: Task[] }`
  - `trackerContract(name: string, make: (seed) => Promise<Tracker>): void` (registers vitest tests)
  - `class FixedClock implements Clock { constructor(iso: string) }`

- [ ] **Step 1: Write the contract suite and call it for the fake**

```ts
// tracker-contract.ts registers these, each against a tracker made from `seed`:
//  'listSlices returns every seeded slice, excluding stage "released"'
//  'listSlices filters by owningTeam, exact match'
//  'getSlice returns null for an unknown key'
//  'getFeature returns null for an unknown key'
//  'listTasks returns only tasks of that slice, and [] for an unknown slice'
//  'returned values parse with SliceSchema / TaskSchema / FeatureSchema'

// memory-tracker.test.ts
trackerContract('InMemoryTracker', async (seed) => new InMemoryTracker(seed));
test('failNextCall makes the next call reject with PortUnavailableError, once', async () => {
  const t = new InMemoryTracker(sampleData());
  t.failNextCall();
  await expect(t.listSlices({})).rejects.toBeInstanceOf(PortUnavailableError);
  await expect(t.listSlices({})).resolves.toBeInstanceOf(Array);
});
test('sample data is the insurer example', () => {
  const d = sampleData();
  expect(d.features.map((f) => f.title)).toEqual(['Get a quote and buy', 'Make a claim', 'Renew a policy']);
  expect(d.slices.find((s) => s.key === 'CLAIM-1')?.title).toBe(
    'Claim for one item with a photo of the receipt',
  );
  expect(d.slices.some((s) => s.examples.length === 0 && s.featureKey === null)).toBe(true);
});
```

- [ ] **Step 2: Run to verify failure.** Run: `pnpm test`. Expected: FAIL.

- [ ] **Step 3: Implement ports, fake, clock and sample data.** Sample data: three features above; slices `CLAIM-1` (in-build, two examples, four tasks: backend, iOS, Android, data, at different stages), `CLAIM-2` "See the status of a claim" (ready), `QUOTE-2` (ready), one released slice, and one orphan slice with no feature and no examples. All `owningTeam` values are `'claims'` or `'sales'`. Build examples with `makeExample`.

- [ ] **Step 4: Verify.** Run: `pnpm test && pnpm build`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "feat(ports,testing): tracker port, in-memory fake, contract tests"`

---

### Task 3: Config, composition, local identity

**Files:**

- Create: `packages/compose/src/{config,local-identity,compose,index}.ts`, `config/demo.json`
- Test: `packages/compose/src/{config,compose}.test.ts`

**Interfaces:**

- Consumes: Task 2 ports and fakes.
- Produces:
  - `RangefinderConfigSchema`:

    ```ts
    {
      server: { host: string /* default '127.0.0.1' */; port: number /* default 4400 */ },
      modules: { plan: boolean; review: boolean; boardSummary: boolean },
      tracker: { kind: 'memory' },
      identity: { kind: 'local'; user: User },
      owningTeam: string | null,
      demo: boolean /* default false */
    }
    ```

    `tracker` and `identity` are zod discriminated unions on `kind` so later plans add members.
  - `loadConfig(path: string): RangefinderConfig` (throws `ConfigError` whose message names the failing field path).
  - `class LocalIdentity implements Identity` (returns the configured user for every request).
  - `interface Deps { config: RangefinderConfig; tracker: Tracker; identity: Identity; clock: Clock }`
  - `compose(config: RangefinderConfig): Deps`
  - `assertSafeToServe(config: RangefinderConfig): void`

- [ ] **Step 1: Write the failing tests**

```ts
test('demo.json loads', () => {
  const c = loadConfig('config/demo.json');
  expect(c.tracker.kind).toBe('memory');
  expect(c.server.port).toBe(4400);
});
test('a missing file fails naming the path', () => {
  expect(() => loadConfig('nope.json')).toThrow(/nope\.json/);
});
test('a wrong value fails naming the field', () => {
  // write a temp file with tracker.kind = 'jira'
  expect(() => loadConfig(tmp)).toThrow(/tracker\.kind/);
});
test('compose wires the memory tracker with sample data', async () => {
  const deps = compose(loadConfig('config/demo.json'));
  expect((await deps.tracker.listSlices({})).length).toBeGreaterThan(0);
});
test('local identity on a non-loopback host is refused unless demo', () => {
  const base = loadConfig('config/demo.json');
  expect(() => assertSafeToServe({ ...base, demo: false, server: { host: '0.0.0.0', port: 4400 } })).toThrow(
    /local identity/,
  );
  expect(() =>
    assertSafeToServe({ ...base, demo: true, server: { host: '0.0.0.0', port: 4400 } }),
  ).not.toThrow();
  expect(() => assertSafeToServe({ ...base, demo: false })).not.toThrow();
});
```

- [ ] **Step 2: Run to verify failure.** Expected: FAIL.

- [ ] **Step 3: Implement.** `config/demo.json`: all three modules `false`, memory tracker, local user `{ id: 'demo', name: 'Demo User', email: 'demo@example.com' }`, `owningTeam: null`, `demo: true`. Loopback hosts are `127.0.0.1`, `::1`, `localhost`.

- [ ] **Step 4: Verify.** Run: `pnpm test && pnpm build`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "feat(compose): config, composition, local identity"`

---

### Task 4: Server API

**Files:**

- Create: `packages/server/src/{app,start,index}.ts`
- Test: `packages/server/src/app.test.ts`

**Interfaces:**

- Consumes: `Deps`, `assertSafeToServe`, `sliceProgress`, `PortUnavailableError`.
- Produces:
  - `createApp(deps: Deps, options?: { staticDir?: string }): Hono`
  - `startServer(config: RangefinderConfig, options?: { staticDir?: string }): Promise<{ close(): Promise<void>; url: string }>` (calls `assertSafeToServe` first)
  - Routes, all JSON:
    - `GET /healthz` → 200 `{ status: 'ok' }` (no identity needed)
    - `GET /api/me` → 200 `{ user: User, modules: { plan, review, boardSummary } }`
    - `GET /api/slices` → 200 `{ slices: Array<Slice & { progress: { total, teamDone }; feature: Feature | null }> }`, filtered by `config.owningTeam` when set, ordered by `STAGES` index descending (nearest to done first) then `key`
    - `GET /api/slices/:key` → 200 `{ slice: Slice; feature: Feature | null; tasks: Task[] }` or 404 `{ error: 'slice_not_found', key }`
    - any `/api/*` when `identity.identify` returns null → 401 `{ error: 'unauthenticated' }`
    - `PortUnavailableError` from any route → 502 `{ error: 'tracker_unavailable' }`
    - any other thrown error → 500 `{ error: 'internal' }`, details logged not returned
  - With `staticDir`, non-`/api` paths serve files, falling back to `index.html`.

- [ ] **Step 1: Write the failing tests** using `app.request()` with `compose(loadConfig('config/demo.json'))`:

```ts
test('healthz', ...)                       // 200 { status: 'ok' }
test('me returns the local user and modules', ...)
test('slices excludes released and carries progress', async () => {
  const body = await (await app.request('/api/slices')).json();
  const claim = body.slices.find((s) => s.key === 'CLAIM-1');
  expect(claim.progress.total).toBe(4);
  expect(claim.feature.title).toBe('Make a claim');
  expect(body.slices.every((s) => s.stage !== 'released')).toBe(true);
});
test('slices are ordered nearest-to-done first', ...)
test('owningTeam in config filters the list', ...)   // config.owningTeam = 'sales'
test('one slice returns its tasks', ...)             // CLAIM-1 -> 4 tasks
test('unknown slice is 404 with slice_not_found', ...)
test('tracker failure is 502 tracker_unavailable', async () => {
  (deps.tracker as InMemoryTracker).failNextCall();
  const res = await app.request('/api/slices');
  expect(res.status).toBe(502);
  expect(await res.json()).toEqual({ error: 'tracker_unavailable' });
});
test('null identity is 401 on /api but healthz still 200', ...)  // stub identity returning null
test('unexpected error is 500 without details', ...)             // stub tracker throwing Error('secret')
```

- [ ] **Step 2: Run to verify failure.** Expected: FAIL.

- [ ] **Step 3: Implement `createApp` and `startServer`** with Hono and `@hono/node-server`.

- [ ] **Step 4: Verify.** Run: `pnpm test && pnpm build`. Expected: PASS.

- [ ] **Step 5: Commit.** `git commit -m "feat(server): slices API"`

---

### Task 5: Command line

**Files:**

- Create: `packages/cli/src/{main,bin}.ts`; add `"bin": { "rangefinder": "dist/bin.js" }`
- Test: `packages/cli/src/main.test.ts`

**Interfaces:**

- Consumes: `loadConfig`, `compose`, `startServer`.
- Produces: `run(argv: string[], io: { out(line: string): void; err(line: string): void; env: Record<string, string | undefined> }): Promise<number>`
  - Config path: `--config <path>`, else `env.RANGEFINDER_CONFIG`, else `config/demo.json`.
  - `rangefinder slices` prints one line per slice: `<key>  <stage>  <teamDone>/<total>  <title>`; `--json` prints the same payload as `GET /api/slices`.
  - `rangefinder serve` starts the server and prints its URL; serves `env.RANGEFINDER_STATIC_DIR` when set.
  - `rangefinder --version`, `rangefinder --help`.
  - Exit codes: 0 success; 1 config error (message from `ConfigError` on `err`); 2 unknown command or bad flag (usage on `err`); 3 tracker unavailable.

- [ ] **Step 1: Write the failing tests**

```ts
test('slices prints a line per slice', async () => {
  const out: string[] = [];
  const code = await run(['slices'], io(out));
  expect(code).toBe(0);
  expect(out.some((l) => /^CLAIM-1\s+in-build\s+\d\/4\s+Claim for one item/.test(l))).toBe(true);
});
test('slices --json is parseable and matches the API shape', ...)
test('bad config exits 1 naming the field', ...)
test('unknown command exits 2 with usage', ...)
test('RANGEFINDER_CONFIG is used when --config is absent', ...)
```

- [ ] **Step 2: Run to verify failure.** Expected: FAIL.
- [ ] **Step 3: Implement** with `node:util` `parseArgs`. No argument-parsing dependency.
- [ ] **Step 4: Verify.** Run: `pnpm test && pnpm build && node packages/cli/dist/bin.js slices`. Expected: tests pass; five lines printed.
- [ ] **Step 5: Commit.** `git commit -m "feat(cli): slices and serve commands"`

---

### Task 6: Web app

**Files:**

- Create: `packages/web/{index.html,vite.config.ts,package.json}`, `packages/web/src/{api,App,SlicesPage,SlicePage,main}.tsx|ts`, `packages/web/src/styles.css`
- Test: `packages/web/src/{SlicesPage,SlicePage}.test.tsx` (vitest, jsdom, Testing Library)

**Interfaces:**

- Consumes: the Task 4 routes. Response types are imported from `@rangefinder-dev/core` schemas and parsed on receipt.
- Produces:
  - `api.me()`, `api.listSlices()`, `api.getSlice(key)`; each returns a typed value or throws `ApiError { status: number; code: string }`.
  - Routes: `/` → `SlicesPage`; `/slices/:key` → `SlicePage`.
  - `pnpm --filter @rangefinder-dev/web build` outputs `packages/web/dist`.
  - Vite dev server proxies `/api` to `http://127.0.0.1:4400`.

Screen content (design 6.8, screens 1 and 2 without gates):

- **Slices:** a table, one row per slice: key (link), title, feature title or a dash, stage as a readable label ("In build", "Ready for release"), progress as "2 of 4 tasks done". Header shows the signed-in user's name.
- **Slice:** title, feature, stage, intent, examples as Given / When / Then, then tasks with stage and repo.

- [ ] **Step 1: Write the failing tests** with `fetch` mocked:

```tsx
test('lists slices with stage label and progress', async () => {
  // mock /api/slices with CLAIM-1 in-build 1/4
  expect(await screen.findByText('Claim for one item with a photo of the receipt')).toBeVisible();
  expect(screen.getByText('In build')).toBeVisible();
  expect(screen.getByText('1 of 4 tasks done')).toBeVisible();
});
test('empty list says "No slices in flight"', ...)
test('502 shows "The tracker could not be reached" and a Retry button that refetches', ...)
test('slice page shows examples as Given / When / Then', ...)
test('slice with no examples shows "No examples agreed yet" and no feature link', ...)
test('unknown slice shows "Slice not found" with a link back to the list', ...)   // 404
```

- [ ] **Step 2: Run to verify failure.** Expected: FAIL.
- [ ] **Step 3: Implement** with React and React Router. Plain CSS, system font, no component library. Tables use real `<table>` markup; the stage label is text, never colour alone.
- [ ] **Step 4: Verify.** Run: `pnpm test && pnpm build`, then `node packages/cli/dist/bin.js serve` with `RANGEFINDER_STATIC_DIR=packages/web/dist` and open `http://127.0.0.1:4400`. Expected: the list shows the sample slices; clicking `CLAIM-1` shows two examples and four tasks.
- [ ] **Step 5: Commit.** `git commit -m "feat(web): slices list and slice page"`

---

### Task 7: Docker image, compose demo, CI

**Files:**

- Create: `Dockerfile`, `.dockerignore`, `compose.yaml`, `.github/workflows/ci.yml`, `README.md`
- Test: `scripts/smoke.sh`

**Interfaces:**

- Consumes: everything above.
- Produces: image `rangefinder:dev`; `docker compose up` serving the demo on `http://127.0.0.1:4400`.

- [ ] **Step 1: Write `scripts/smoke.sh`.** It takes a base URL, waits up to 30 seconds for `/healthz` to return 200, then asserts: `/api/slices` contains `"CLAIM-1"`; `/api/slices/NOPE-1` returns 404; `/` returns HTML containing `<div id="root">`. Exits non-zero with the failing check named.

- [ ] **Step 2: Run to verify failure.** Run: `scripts/smoke.sh http://127.0.0.1:4400` with nothing running. Expected: FAIL at healthz.

- [ ] **Step 3: Write the Dockerfile.** Multi-stage: build stage installs with `pnpm install --frozen-lockfile` and runs `pnpm build`; runtime stage copies built packages, production dependencies, `packages/web/dist` and `config/demo.json`. Runtime: non-root user, `ENV RANGEFINDER_CONFIG=/app/config/demo.json RANGEFINDER_STATIC_DIR=/app/web`, `EXPOSE 4400`, `HEALTHCHECK` on `/healthz`, `ENTRYPOINT ["node","/app/cli/bin.js"]`, `CMD ["serve"]`. No secrets, no client files.

- [ ] **Step 4: Write `compose.yaml`.** One service `rangefinder`, built from the Dockerfile, `ports: ["127.0.0.1:4400:4400"]`, mounting `./config/demo.json` read-only. The demo config must set `server.host` to `0.0.0.0` inside the container; add `config/demo.docker.json` for that (same as `demo.json` with host `0.0.0.0`, `demo: true`) and point the service at it.

- [ ] **Step 5: Verify.** Run: `docker compose up -d --build && scripts/smoke.sh http://127.0.0.1:4400 && docker compose down`. Expected: smoke passes.

- [ ] **Step 6: Write CI.** `.github/workflows/ci.yml` on push and pull request: checkout, set up pnpm and Node from `.nvmrc`, `pnpm install --frozen-lockfile`, `pnpm lint`, `pnpm test`, `pnpm build`, `docker compose up -d --build`, `scripts/smoke.sh http://127.0.0.1:4400`. Actions pinned by commit SHA.

- [ ] **Step 7: Write `README.md`.** What Rangefinder is in three sentences; the feature, slice, task vocabulary; `docker compose up` to see the demo; `pnpm` commands for development; a pointer to the design.

- [ ] **Step 8: Commit.** `git commit -m "feat: docker image, compose demo, ci"`

---

## Done when

- `pnpm lint && pnpm test && pnpm build` pass.
- `docker compose up` shows the sample slices in a browser and `scripts/smoke.sh` passes.
- `rangefinder slices` prints the same slices.
- Searching the repo finds no client name, host, project key or certificate.
