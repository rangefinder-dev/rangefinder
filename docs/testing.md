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
6. Check accessibility of a new page in `tests/a11y.spec.ts`. A violation is fixed, or listed in `ALLOWED` there with the rule, the part of the page and the reason.

### The boards and the browser's size

The browser window is 1700 by 2400, so that the whole Team board is on screen. A drag that makes the page scroll part-way picks up whatever card has come under the pointer.

### Not covered yet: the multi-tenant UI

The platform admin page, sign-up and per-tenant settings are for a later session. They would need: a platform file with a registry in a temporary directory (`openPlatform` in `packages/cli/src/tenants-command.ts`), a server started with `startServer({ registry, ... })`, one name per tenant that the browser can reach (`*.localhost` resolves to the loopback in Chromium, so `acme.localhost:<port>` and `platform.localhost:<port>` need no hosts file), the fake proxy (`packages/adapter-identity-proxy/src/test-support/fake-proxy.ts`) signing a person in for each host through a header set with `context.setExtraHTTPHeaders`, and a fake Jira, GitHub and chat for each tenant, as `packages/cli/src/platform-e2e.test.ts` builds them.
