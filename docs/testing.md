# Testing

Rangefinder is tested at three levels. Every level uses fakes and stand-ins: nothing in a test reaches a real Jira, GitHub, Confluence, identity provider or model.

| Level                           | Where                                              | Run with    |
| :------------------------------ | :------------------------------------------------- | :---------- |
| Units and routes                | `packages/*/src/**/*.test.ts` (vitest)             | `pnpm test` |
| Pages in a simulated browser    | `packages/web/src/**/*.test.tsx` (testing-library) | `pnpm test` |
| The built app in a real browser | `packages/e2e` (Playwright)                        | `pnpm e2e`  |

How the tests are layered, what each layer is trusted for, and what is known not to be covered. Nothing in
the suite reaches a real Jira, GitHub, Confluence or model: every outside system is a fake.

## What the first level is made of

| Layer                             | Where                                                                                                                     | What it proves                                                                                                                                                                                                                                                                                                                                                                                                                      | Run by                   |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------ |
| Unit                              | `packages/*/src/*.test.ts`                                                                                                | Pure rules: stage mapping, limits, plan parsing, gate logic, config schemas                                                                                                                                                                                                                                                                                                                                                         | `pnpm test`              |
| Port contract                     | `packages/testing` (`trackerContract`, `sourceControlContract`, `documentsContract`, release contracts)                   | Every adapter, and the in-memory one, behave the same through the port                                                                                                                                                                                                                                                                                                                                                              | each adapter's own tests |
| Adapter against a fake            | `packages/adapter-*` with `test-support/fake-jira.ts`, `fake-github.ts`                                                   | The adapter sends the requests it should and reads the replies it should, including failures                                                                                                                                                                                                                                                                                                                                        | `pnpm test`              |
| Wire shape                        | `adapter-jira/src/fake-jira-shapes.test.ts`                                                                               | The fake still answers in the documented shapes the adapter's parsers are written against                                                                                                                                                                                                                                                                                                                                           | `pnpm test`              |
| Route                             | `packages/server/src/*.test.ts`                                                                                           | Each HTTP route, with the app built over memory or fake adapters                                                                                                                                                                                                                                                                                                                                                                    | `pnpm test`              |
| Route authorization               | `route-authorization.test.ts`, `platform-route-authorization.test.ts`                                                     | Every route is recorded as admin only or signed in, and refuses the rest                                                                                                                                                                                                                                                                                                                                                            | `pnpm test`              |
| Route hostile input               | `route-hostile.test.ts`                                                                                                   | For every route found from the router: the wrong verb, bad bodies, bodies past the limit, hostile path and query values give a client error in plain JSON, never a 5xx or a stack trace                                                                                                                                                                                                                                             | `pnpm test`              |
| Config and settings hostile input | `compose/src/config-hostile.test.ts`                                                                                      | A secret pasted where a variable name belongs is refused and not echoed; unknown keys are refused; junk and seeded random mutations never throw or pollute the prototype                                                                                                                                                                                                                                                            | `pnpm test`              |
| Multi-tenant hostile input        | `server/src/platform-hostile.test.ts`, `compose/src/platform-hostile.test.ts`, `store/src/platform-store-hostile.test.ts` | The platform admin app, the sign-up host, a tenant's settings and secrets routes and odd Host headers (from the routers); the platform file (sign-up and limits included), a file on disk that is not one, and what a platform admin sends to make or change a tenant; the platform store on damaged, foreign and older files and with two writers. No 5xx, no stack trace, no pasted secret in an answer, nothing in the prototype | `pnpm test`              |
| Multi-tenant route authorization  | `tenant-route-authorization.test.ts`                                                                                      | On a tenant's host, with its settings editor wired in, every `/api` route treats another tenant's admin and a platform admin as it treats a member who is no admin                                                                                                                                                                                                                                                                  | `pnpm test`              |
| No network                        | `packages/testing/src/no-network.ts` (setup file `vitest.no-network.ts`, on every project)                                | A test that reaches a machine other than this one (by `fetch` or a socket) fails, even if it swallows the error. `OUT_OF_BOUNDS` in that file lists any exception, with why; it is empty                                                                                                                                                                                                                                            | `pnpm test`              |
| Web components                    | `packages/web` (testing-library)                                                                                          | Pages render and act against a stubbed API                                                                                                                                                                                                                                                                                                                                                                                          | `pnpm test`              |

Route hostile input and the authorization tests read the router, so a route added later is covered with no
edit. The authorization test fails until the new route is listed on purpose.

## Coverage

`pnpm coverage` runs the suite with v8 coverage, prints line coverage per package and the files with the most
uncovered lines, and writes `coverage/summary.md` (also the job summary on CI).

- `pnpm coverage --check` fails if overall line coverage is more than 2 points below `coverage-baseline.json`.
  CI runs this in the `check` job. The baseline is deliberately modest; raise it with `pnpm coverage --update`
  once a run shows a steady higher number, and commit the file.
- `pnpm coverage core server` measures only those packages by their own tests (slower machines: do this, not
  the whole suite). Cross-package use is not counted, so the number is lower than the whole-suite one.

Coverage says what ran, not what was asserted. The risky code is read for behaviour tests: writers to Jira,
GitHub and Confluence, tenant isolation, settings validation, config parsing, and the board, slice and gate
state machines.

## Known gaps

- `packages/server/src/moves.ts`, `handoff.ts`, `release-pack.ts`, `gates.ts`: error branches (a writer that
  fails half way, a reply of an odd shape) are covered one at a time, not as a table.
- `packages/compose/src/live.ts`: the functions that rebuild adapters when a setting changes are lightly tested.
- The fakes' shapes for Jira's agile board, group-member and user endpoints, and for GitHub's REST API, are
  written from memory of the public documentation and are unverified against a live site. The wire shape tests
  guard against the fake drifting, not against the fake being wrong.
- `packages/web` coverage is by component test only; flows are in `packages/e2e`.
- Platform mode: the hostile-input pass covers the routes, the files and the store. A key typed as a key (an unknown setting named with a secret) is named in the refusal on purpose, so that the person can find it; a pasted value in a variable-name field is not repeated. Two connections in one process stand in for two writers: no test runs two server processes on one platform store.
- No load or soak tests, and no test of the Docker image beyond the smoke scripts in CI.

## Browser tests (`packages/e2e`)

These check what the other two cannot: the built web app, served by the real server, driven by a real browser. Drag and drop, focus, the menu's keyboard use, cookies, redirects and the look of a page (through axe) are only really tested here.

### What runs

- `global-setup.ts` builds the packages (`tsc -b`) and the web app. Set `E2E_SKIP_BUILD=1` to reuse an earlier build.
- Each test starts its own server, in the test process, on a free port, with its own SQLite store in a temporary directory (`support/stack.ts`). One test never sees another's data, so tests may run in parallel and in any order.
- The server's calls to the outside go to the same fakes the unit tests use, through a replaced `fetch` (`support/outside.ts`): the fake Jira and fake GitHub (`packages/adapter-*/src/test-support`), the sample data in memory (the fake OpenID Connect provider is described next). A call nothing answers throws, so a test cannot reach the real network by accident.
- The provider is a small server on localhost (`support/idp.ts`). The server and the browser both reach it as they would a real one; its "authorize" page sends the browser straight back, signed in as whoever the test names (`stack.idp.signInAs(email)`).

### Running them

```bash
pnpm install
pnpm --filter @rangefinder-dev/e2e exec playwright install chromium   # once
pnpm e2e                                   # everything
pnpm e2e -- -g "board"                     # tests whose name matches
pnpm e2e -- --ui                           # the Playwright UI
pnpm --filter @rangefinder-dev/e2e typecheck
```

Where a browser is already installed and cannot be downloaded, point at it: `E2E_BROWSER_PATH=/usr/bin/google-chrome pnpm e2e`. After a failure, the trace and a screenshot are in `packages/e2e/test-results`; open a trace with `npx playwright show-trace <file>/trace.zip`. In CI the HTML report is `packages/e2e/playwright-report`, uploaded as an artifact when the job fails.

### Adding a test

1. Put it in `packages/e2e/tests/<area>.spec.ts` and import `test` and `expect` from `../support/fixtures.ts`, not from `@playwright/test`: the `stack` fixture is what starts the server and sets `baseURL`.
2. Choose the setup with `test.use({ stackOptions: {...} })`:
   - `tracker: 'memory'` (default): the sample data in memory, with moves on for the one local person. `'jira'`: the same data behind the fake Jira and fake GitHub (Settings suggestions, the check against Jira, the Setup check). `'none'`: no tracker, for empty states.
   - `identity: 'local'` (default, the one person is an admin unless `admin: false`) or `'oidc'` (sign in at the fake provider; `admins` lists who is an admin by address).
   - `modules`, `config`: switch modules on, or add any other top-level setting.
3. Find things the way a person would: `getByRole`, `getByLabel`, `getByText`. A cell or a card that has no name is the one place a CSS class is used, in a helper in `support/pages.ts`.
4. Never sleep. Wait for what you expect (`expect(...).toBeVisible()`, `page.waitForResponse`, `expect.poll`). To hold a request, use `page.route` and release it from the test.
5. A test that changes data changes only its own server: no clean-up is needed.
6. Check accessibility of a new page in `tests/a11y.spec.ts` (multi-tenant pages: `tests/a11y-platform.spec.ts`). A violation is fixed, or listed in `ALLOWED` there (shared helper `support/axe.ts`) with the rule, the part of the page and the reason. `ALLOWED` is empty now.

### The boards and the browser's size

The browser window is 1700 by 2400, so that the whole Team board is on screen. A drag that makes the page scroll part-way picks up whatever card has come under the pointer.

### The multi-tenant UI

The platform admin page, sign-up, tenant first-run, Settings > Connections, the suspended and pending pages and the isolation between tenants are in `tests/platform-admin.spec.ts`, `signup.spec.ts`, `tenant-settings.spec.ts`, `tenant-onboarding.spec.ts` (sign up, connect the fake Jira, map statuses, the boards load), `tenant-members.spec.ts`, `tenant-isolation.spec.ts`, `tenant-states.spec.ts` and `a11y-platform.spec.ts`. Import `test` and `expect` from `../support/platform-fixtures.ts`. Each test gets a `platform` fixture (`support/platform.ts`): a platform file and registry in a temporary directory, started with `startServer({ registry, platform, signup, ... })`, one tenant at a time through `platform.makeTenant({ id, admins, connected })`.

How it works:

- Names. The browser is started with `--host-resolver-rules=MAP *.localhost 127.0.0.1:<port>`, so `platform.localhost`, `join.localhost`, `acme.localhost` and `acme.app.localhost` all reach the test's server, and every URL has no port. The host the server sees and the address it writes into links agree.
- Identity. Every host uses the trusted-proxy identity, with the fake proxy (`packages/adapter-identity-proxy/src/test-support/fake-proxy.ts`). A route on the browser context adds the assertion header for the host. `platform.signInAs(context, email)` chooses who. Tenants made by sign-up use the platform's own sign-in, so their hosts use the platform's provider. The OpenID Connect provider is not used here: it only allows an `http` redirect address on the host `localhost`.
- Tenants that are connected get a fake Jira at `https://<id>.atlassian.net` and a fake GitHub, with their secrets in `TENANT_<ID>_...` variables. The sign-in check on Settings goes to a fake provider at `https://sso.fake-idp.example` and a fake name lookup.
- `platform.rawCall(host, method, path, { as, cookie, body })` makes a call as a given person, for isolation checks. In the page itself use `answerAt` (`support/platform-pages.ts`): the test's `request` does not use the browser's names or cookies.
- Sign-up has a limit of three tries a minute for each person. A test that signs up more than once uses another person, or `platform.newPerson`.
- The page's own loop guard stops a second sign-in attempt in the same tab: open a new tab with `context.newPage()`.

Not covered: the pinned fetch and the deny-list of addresses (the stacks run without `limits`, so tenants use the replaced `fetch`), and anything that needs a real identity provider.
