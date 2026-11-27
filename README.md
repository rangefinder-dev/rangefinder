# Rangefinder

Rangefinder is a lens over the systems a delivery team already has. Tickets stay in the tracker, documents in the document store, code and pull requests in source control; Rangefinder adds the views and the gates those systems lack. It is the working system for the delivery model in _More Waste, Less Speed_.

A camera rangefinder focuses by bringing two images into alignment. Here the two images are **intent** (what a slice asked for) and **proof** (what was built and shown to work).

## Vocabulary

| Term        | Meaning                                                    | In Jira, by default |
| :---------- | :--------------------------------------------------------- | :------------------ |
| **Feature** | Something a user can do, as named on the roadmap           | Epic                |
| **Slice**   | One version of a feature that could be released on its own | Story               |
| **Task**    | A technical piece of a slice; the unit of deployment       | Sub-task            |

## What it does today

- **Slices:** a team's slices in flight from the tracker, each with its examples, tasks and the pull requests that mention it across repos.
- **Walk the board:** what is at a limit, what is nearly done and what has not moved, in the app and as a morning chat message.
- **Roadmap:** the same ordered list redrawn for people who do not read boards: now, next and later, with a forecast range and no single dates ([docs/roadmap.md](docs/roadmap.md)).
- **Specify:** a slice's specification kept on its ticket (examples, out of scope, open questions, a decision log, three-perspectives sessions), eight ready conditions each answered with a reason, a why on any line, and offers a model gathers from sources you give it, which a person accepts one at a time. Off unless switched on.
- **Shape:** what is kept of a slice's shaping, on its ticket: a link to its design and one to its solution design, the designer and the technical lead by name, and on the feature its journey and decision records. Links are shown, never fetched. A team that has more than two slices shaped and not started is pointed out, and spikes and enabling work are shown on the boards as what they are ([docs/shape.md](docs/shape.md)). Part of Specify.
- **Plan check:** a context pack for your agent, and a check of the plan that comes back against the slice's examples.
- **Review:** a pull request read for what matters (contracts, removed guards, hollow tests, example coverage, ranked findings), printed or left on the pull request as comments.

It points things out; people decide. It never approves or merges, and it never moves a ticket by itself: where the config file allows it, a signed-in person can move their own work from the boards, as themselves, with their own Jira account ([docs/moves.md](docs/moves.md)).

**Start with [the guide](docs/guide.md).** Then: [configuration](docs/configuration.md), [settings, admins and the vault](docs/settings.md), [Jira](docs/jira.md), [GitHub](docs/github.md), [walk the board](docs/board.md), [the roadmap](docs/roadmap.md), [reporting](docs/reporting.md), [audit](docs/audit.md), [Microsoft Teams](docs/teams.md), [specify](docs/specify.md), [shape](docs/shape.md), [plan check](docs/plan-check.md), [review](docs/review.md), [agents and model APIs](docs/agents.md), [deploying](docs/deploy.md), [sign-in](docs/sign-in.md), [how the code is laid out](docs/architecture.md), [design and roadmap](docs/design/).

Not yet proved: the Jira, GitHub, Confluence, chat and identity-proxy adapters are tested against stand-ins and have not been run against the real systems, and no real agent has been run. Each guide says what to expect on first contact.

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
RANGEFINDER_CONFIG=config/demo.yaml RANGEFINDER_STATIC_DIR=packages/web/dist node packages/cli/dist/bin.js serve
scripts/smoke.sh http://127.0.0.1:4400
```

For web development with hot reload, run `serve` as above and, in another terminal, `pnpm --filter @rangefinder-dev/web dev`.

## Layout

Ports and adapters: `core` (the model and pure rules), `ports` (interfaces), modules (`plan`, `review`, `board-summary`, `release`, `reporting`), adapters (`adapter-*`), and `compose`, the one place that knows which adapters are in use. `server`, `cli` and `web` sit on top. See [docs/architecture.md](docs/architecture.md), including how to add an adapter for another system.

## Configuration

A YAML or JSON file, named by `--config` or `RANGEFINDER_CONFIG`. See [docs/configuration.md](docs/configuration.md) and `config/demo.yaml`. Unknown settings are rejected, and start-up fails with the name of any setting that is wrong. Client settings live outside this repository.
