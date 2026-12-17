# Contributing

Rangefinder is early, and its direction follows the book it was written for, _More Waste, Less Speed_. Open an issue to talk about a change before you build a large one.

## Set up

Needs Node 26 and pnpm 10.

```bash
pnpm install
pnpm test    # all packages
pnpm lint
pnpm build
```

A change is ready when `npx tsc -b`, `npx tsc --noEmit -p packages/web`, `npx biome check` and `npx vitest run` pass. CI runs the same, and builds the Docker image.

## Ground rules

- **Points out; people decide.** Nothing approves, merges or moves a ticket by itself. It writes to another system only as a signed-in person, with that person's own credential.
- **Work state lives in the tracker, never in Rangefinder.** It is a lens, not a source of truth.
- **No client-specific values** (hosts, project keys, repository names, certificates, data snapshots) in code, tests, docs or examples. Use obvious stand-ins such as `example.atlassian.net`.
- **Secrets are named by environment variable, never written down**, and never appear in an error or a log.
- Tests use fakes and stand-ins. Nothing in the test suite reaches a real Jira, GitHub, Confluence or model.
- Follow the layout in [docs/architecture.md](docs/architecture.md): ports and adapters, with `compose` the one place that knows which adapters are in use.

## Licence

By contributing you agree your contribution is under the [MIT licence](LICENSE).
