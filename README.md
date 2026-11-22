# Rangefinder

Rangefinder is a lens over the systems a delivery team already has. Tickets stay in the tracker, documents in the document store, code and pull requests in source control; Rangefinder adds the views and the gates those systems lack. It is the working system for the delivery model in _More Waste, Less Speed_.

A camera rangefinder focuses by bringing two images into alignment. Here the two images are **intent** (what a slice asked for) and **proof** (what was built and shown to work).

## Vocabulary

| Term        | Meaning                                                    | In Jira, by default |
| :---------- | :--------------------------------------------------------- | :------------------ |
| **Feature** | Something a user can do, as named on the roadmap           | Epic                |
| **Slice**   | One version of a feature that could be released on its own | Story               |
| **Task**    | A technical piece of a slice; the unit of deployment       | Sub-task            |

## Status

- **Plan 1, walking skeleton:** the app runs end to end against sample data (an invented insurer).
- **Plan 2, Jira:** a real Jira Cloud project can be read as features, slices and tasks. See [docs/jira.md](docs/jira.md).

- **Plan 3a, plan check:** a driver gets a context pack for their agent, and the plan that comes back is checked against the slice. Advises only. See [docs/plan-check.md](docs/plan-check.md).

It reads only. The gates (plan check, review lens), the GitHub adapter and the walk-the-board summary come in later plans. Deployment is described in [docs/deploy.md](docs/deploy.md).

## See it

```bash
docker compose up --build
# open http://127.0.0.1:4400
```

## Develop

Needs Node 26 and pnpm 10.

```bash
pnpm install
pnpm test          # all packages
pnpm lint
pnpm build
node packages/cli/dist/bin.js slices
RANGEFINDER_CONFIG=config/demo.json RANGEFINDER_STATIC_DIR=packages/web/dist node packages/cli/dist/bin.js serve
scripts/smoke.sh http://127.0.0.1:4400
```

For web development with hot reload, run `serve` as above and, in another terminal, `pnpm --filter @rangefinder-dev/web dev`.

## Layout

```
packages/
  core/      domain model and pure rules; no I/O. `core/model` is the browser-safe part.
  ports/     interfaces to outside systems (Tracker, Identity, Clock)
  testing/   contract tests every adapter must pass (development only)
  adapter-memory/  an in-memory tracker with sample data, for the demo and for tests
  adapter-jira/    reads a Jira Cloud project; never writes
  adapter-agent-command/  runs any headless agent as a command; no harness is named in code
  plan/      the context pack and the plan check
  compose/   config, and the one place that knows which adapters are in use
  server/    HTTP API; serves the web app
  cli/       the `rangefinder` command
  web/       the web app
```

Rules that keep it modular:

- `core` depends on nothing else in the repo.
- `server`, `cli` and `web` never import an adapter or a fake. Only `compose` does.
- Every adapter passes the same contract tests as the in-memory fake.
- Rangefinder never moves a ticket, approves or merges. It points things out; people act.

## Configuration

A JSON file, named by `--config` or `RANGEFINDER_CONFIG`. See `config/demo.json`. Unknown settings are rejected, and start-up fails with the name of any setting that is wrong. Client settings live outside this repository.
