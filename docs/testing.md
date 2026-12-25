# Testing

Rangefinder is tested at three levels. Every level uses fakes and stand-ins: nothing in a test reaches a real Jira, GitHub, Confluence, identity provider or model.

| Level                           | Where                                              | Run with    |
| :------------------------------ | :------------------------------------------------- | :---------- |
| Units and routes                | `packages/*/src/**/*.test.ts` (vitest)             | `pnpm test` |
| Pages in a simulated browser    | `packages/web/src/**/*.test.tsx` (testing-library) | `pnpm test` |
| The built app in a real browser | `packages/e2e` (Playwright)                        | `pnpm e2e`  |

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
