# Testing

How the tests are layered, what each layer is trusted for, and what is known not to be covered. Nothing in
the suite reaches a real Jira, GitHub, Confluence or model: every outside system is a fake.

## The pyramid

| Layer | Where | What it proves | Run by |
| --- | --- | --- | --- |
| Unit | `packages/*/src/*.test.ts` | Pure rules: stage mapping, limits, plan parsing, gate logic, config schemas | `pnpm test` |
| Port contract | `packages/testing` (`trackerContract`, `sourceControlContract`, `documentsContract`, release contracts) | Every adapter, and the in-memory one, behave the same through the port | each adapter's own tests |
| Adapter against a fake | `packages/adapter-*` with `test-support/fake-jira.ts`, `fake-github.ts` | The adapter sends the requests it should and reads the replies it should, including failures | `pnpm test` |
| Wire shape | `adapter-jira/src/fake-jira-shapes.test.ts` | The fake still answers in the documented shapes the adapter's parsers are written against | `pnpm test` |
| Route | `packages/server/src/*.test.ts` | Each HTTP route, with the app built over memory or fake adapters | `pnpm test` |
| Route authorization | `route-authorization.test.ts`, `platform-route-authorization.test.ts` | Every route is recorded as admin only or signed in, and refuses the rest | `pnpm test` |
| Route hostile input | `route-hostile.test.ts` | For every route found from the router: the wrong verb, bad bodies, bodies past the limit, hostile path and query values give a client error in plain JSON, never a 5xx or a stack trace | `pnpm test` |
| Config and settings hostile input | `compose/src/config-hostile.test.ts` | A secret pasted where a variable name belongs is refused and not echoed; unknown keys are refused; junk and seeded random mutations never throw or pollute the prototype | `pnpm test` |
| Web components | `packages/web` (testing-library) | Pages render and act against a stubbed API | `pnpm test` |
| Browser | `e2e/` (Playwright, against dummy backends) | Whole flows in a real browser | its own CI job |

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
- `packages/web` coverage is by component test only; flows are in `e2e/`.
- Tenant sign-up and per-tenant settings (platform mode) are being built; their tests belong with that work.
- No load or soak tests, and no test of the Docker image beyond the smoke scripts in CI.
