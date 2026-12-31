# How the code is laid out

Rangefinder is a lens, so most of the code is about reading other systems safely and saying something useful about what it reads. The shape that keeps that honest is ports and adapters.

```
packages/
  core/      the model (feature, slice, task, example, plan) and pure rules. No I/O.
             `core/model` is the part that is safe to load in a browser.
  ports/     interfaces to outside systems, and nothing else:
             Tracker, SourceControl, AgentRuntime, AgentDispatch, Notifier, Mailer, Identity, Clock,
             Releases, Flags, Deployments, Observability, Documents

  plan/            the context pack and the plan check
  review/          the review engine: diff classifier, test matrix, lenses, findings, rendering
  specify/         the specification: keeping it on the ticket, and gathering offers from sources
  board-summary/   the walk-the-board summary
  release/         proof and release: the JUnit reader, evidence from a run, the three documents,
                   and how proof and decisions are kept as notes on a slice
  reporting/       the five-part report, built by rule from what was read. The flow measures
                   it rests on are pure functions in core
             (modules: depend on core and ports, never on an adapter)

  adapter-memory/            tracker and source control held in memory, with sample data
  adapter-jira/              Tracker over Jira Cloud
  adapter-jira-server/       Tracker over Jira Server and Data Center (read, and a note and sub-tasks)
  adapter-azure-boards/      Tracker over Azure Boards (read, and a note and tasks)
  adapter-github/            SourceControl over GitHub
  adapter-gitlab/            SourceControl over GitLab
  adapter-bitbucket/         SourceControl over Bitbucket Cloud
  adapter-azure-repos/       SourceControl over Azure Repos
  adapter-deployments/       Deployments read from GitHub's or GitLab's own deployments. Read-only
  adapter-observability/     Alerts and measures read from Prometheus and Grafana. Read-only
  adapter-agent-command/     AgentRuntime that runs any headless agent as a command
  adapter-agent-api/         AgentRuntime that asks a model over its HTTPS API
  adapter-dispatch-cloud-agents/  AgentDispatch over cloud-agents' HTTPS API: create a session, send the pack,
                             read one summary. No method pushes, opens a PR or merges
  adapter-notifier-webhook/  Notifier over an incoming webhook
  adapter-notifier-teams/    Notifier over a Microsoft Teams webhook
  adapter-mailer-resend/     Mailer over Resend's HTTPS API: send one plain message to one address, nothing else
  telemetry/                 OTLP over HTTP with JSON, written by hand: batching, bounded queues, an attribute allow-list; no OpenTelemetry SDK (docs/design/telemetry.md)
  adapter-identity-proxy/    Identity from an identity-aware proxy's signed assertion
  adapter-flags-recorded/    Flags as people record them, a step at a time, on the slice
  adapter-flags-launchdarkly/ A flag service (LaunchDarkly) read beside the record: state per environment, existence and removal, change history. Read-only
  adapter-confluence/        Documents over Confluence Cloud: one page by link, read-only

  store/     what Rangefinder keeps of its own: settings changed from the app, the vault of
             secrets and the history of both, in one SQLite file (or, for a single-tenant server that
             asks for it, in Postgres: [design/clustering.md](design/clustering.md)). Depends on nothing else here.
  compose/   the config schema, the registry of settings the app may change, and the ONE place
             that knows which adapters are in use
  server/    the HTTP API; serves the web app
  cli/       the `rangefinder` command
  web/       the web app
  testing/   contract tests every adapter must pass (development only)
  jira-bootstrap/  a one-off script that prepares a Jira project, run by hand with an admin token
             ([jira-bootstrap.md](jira-bootstrap.md)). Not part of the app and never deployed; it
             imports no other package of this repository.
```

## Serving many organisations

`serve --config` is one tenant, "default", answered on every host. `serve --platform` serves many: `server/src/tenants.ts` (`createTenantHost`) finds the tenant by the `Host` header before anything else, builds that tenant's own runtime (`buildTenantRuntime`: its composition, store, sign-in and limiters, nothing shared) and holds at most `maxHeld` of them. A tenant with a schedule has its work started from its own runtime (`tenant-background.ts`), is pinned while it runs, and is kept up to date as the registry changes. `start.ts` wires the registry and that background in for both paths, and `/readyz` answers 503 until the registry was read and every scheduled tenant was tried. The platform admin is a separate app (`platform-app.ts`) on its own host, writing only through `PlatformAdmin` in `compose`, and recording each act (and each admin sign-in) in a platform audit log that holds nothing of any tenant's work. Server runtime code still never imports an adapter: it reaches the tracker through `compose`. How to run it: [multi-tenancy.md](multi-tenancy.md) and [operations-multi-tenant.md](operations-multi-tenant.md); the design: [design/multi-tenancy.md](design/multi-tenancy.md). All of it is checked with fakes, not against a live deployment.

## The rules

- `core` depends on nothing else here.
- A module depends on `core` and `ports` only (and `specify` on `plan`, for the fence and the reading of a model's answer). It can be used alone.
- `server`, `cli` and `web` never import an adapter. Only `compose` does.
- Every adapter passes the same contract tests as the in-memory one.
- Proof and release ([release.md](release.md)) keep their state in the tracker, as notes on the slice, and hold none of their own. Nothing in them moves a ticket, marks a release released or switches a flag: the `Releases` port only reads, the `Flags` port has no method that switches anything, and a test reads the server's source to keep it so. A run's evidence is written by the `evidence report` command alone; the server has no route for it.
- Reporting ([reporting.md](reporting.md)) reads and nothing else: the history comes through `Tracker.stageHistory`, which is bounded and held by the adapter, the measures are pure functions of it, and no model is asked for any sentence of the report. A history has no field for a person, and its schema is strict, so nothing can be measured per person.
- There is no code path that approves a pull request: the ports have no method for it. A pull request is merged only through the optional `mergePullRequest` of `SourceControl`, called from one place (`packages/server/src/pr-actions.ts`), inside a request a signed-in person made, on the source control made with that person's own GitHub credential, and only where an admin turned it on ([pr-actions.md](pr-actions.md)); a test reads the source to keep it so. A ticket is moved only through the `TrackerMoves` port, which is called from one place, inside a request a signed-in person made, with that person's own credential ([moves.md](moves.md)). Nothing scheduled and nothing a model says can reach it, and a test reads the source to keep it so.

## House rules for anything that touches the outside

- A schema at every boundary. What comes back from another system is checked before it is used.
- Requests never follow redirects, always have a timeout, and every loop and size is bounded.
- Every failure of an outside system becomes `PortUnavailableError(port, cause)` with a short cause that contains no secret.
- Text from a ticket, a diff or a file is fenced with a per-run marker before it reaches a model. What the model returns is validated, bounded and only ever advice.
- Every port method that writes takes the signed-in person as `actor`, and the adapter names them in what it writes.
- What a person hands over for one request (text pasted or uploaded for a model to read) is held in memory for that request and kept nowhere.
- Nothing a model returns is kept by itself. It is offered, and a named person accepts one item at a time ([specify.md](specify.md)).
- Nothing belonging to a client (hosts, project keys, repo names, data) goes in this repository.

## What the web app keeps while you move around

The web app keeps what it has read from the server in memory, for that browser tab only, so moving between pages does not ask the tracker again. Nothing is written to disk and nothing is shared between people or tabs.

- A page already read is shown at once. The header says "As of" the time the oldest thing on the page was read.
- **Refresh** in the header reads everything on the page again; what is shown stays in view until the new answer arrives.
- What is held is dropped when it is five minutes old, when anything is written from that tab (a plan approved, a review decision recorded, a specification changed), and when the tab is reloaded.
- Failures are never kept, and a Retry always asks the server.
- Kept: the slice list, a slice, its pull requests, gate log and proof, the boards, the morning summary, the release view, the list of releases and each release's page, and the Reporting page's measures and report (what a person changed in parts 4 and 5 of a report is held by that page alone, and is gone with it). Not kept: who is signed in, the teams menu, the plan and review pages, which each ask every time.
- Not kept: who is signed in, the teams menu, the plan, specification and review pages, which each ask every time.

The server keeps nothing of its own beyond what each adapter documents (the Jira adapter holds its story scan for ten seconds when platform stories are grouped, and its reading of the history for five minutes), except that the reporting module holds what it read for each team, ticket and release for five minutes, in memory, so that a page many people open costs the tracker one reading whatever period they ask for; anything recorded or moved from the app lets it go.

## Adding an adapter for another system

Say, Trello as a tracker (GitLab, Bitbucket Cloud and Azure Repos for source control are the worked examples: `packages/adapter-gitlab`, `packages/adapter-bitbucket`, `packages/adapter-azure-repos`). The adapter is steps 1 to 5 and the backend is steps 6 to 9, below.

1. Create `packages/adapter-<name>/` implementing the port from `@rangefinder-dev/ports`. Take `fetch` as an option so tests can stand in for the real system.
2. Give it a strict config schema with a `kind` literal. Name secrets by environment variable.
3. Write a stand-in for the system's API under `src/test-support/`, and run the port's contract from `@rangefinder-dev/testing` against your adapter (`trackerContract`, `sourceControlContract`, `documentsContract`). Passing it is the definition of done.
4. Add the config schema to the union in `packages/compose/src/config.ts` and a case to the factory in `compose.ts`. Nothing else changes: the server, CLI and web app do not know which adapter is in use.
5. Add the package to the root `tsconfig.json` references and the alias list in `vitest.config.ts`.

## Adding a backend

A tenant's admin chooses the backend for each part (where the work is, where the code is, where pages are read from, where deployments are read from, where posts go, where flags are switched) under Settings, Connections. The kinds that can be chosen are listed in one place, `packages/compose/src/backends.ts`, the backend registry. Each kind has an id (the `kind` in the config), a name, a status (`available` or `planned`) and a description of its settings: the name, the type (`secretName`, `address`, `text`, `lines`, `choice`), whether it is required and a line of help. A `secretName` is the NAME of a secret and never its value. An `address` goes through the platform's deny list before it is saved.

Every kind in the registry is `available`: each has an adapter behind it. (`gitlab` was the first to be made real: `packages/adapter-gitlab`, its schema and example in `backends.ts`, a case in `makeSourceControl`; [gitlab.md](gitlab.md); `bitbucket` followed it with `packages/adapter-bitbucket`, the same steps, and the same optional capabilities for the Settings page: [bitbucket.md](bitbucket.md); `azure-repos` came next with `packages/adapter-azure-repos`: [azure-repos.md](azure-repos.md); `deployments` is a part of its own (GitHub's and GitLab's deployments, optional like `documents`, read-only): `packages/adapter-deployments`, [deployments.md](deployments.md); `azure-boards` was the first tracker beyond Jira: `packages/adapter-azure-boards`, [azure-boards.md](azure-boards.md); `jira-server` was the first self-hosted tracker: `packages/adapter-jira-server`, [jira-server.md](jira-server.md); `prometheus` and `grafana` were the first sources of alerts and measures, the optional part `observability`, which is left out when nothing is chosen like `documents`: `packages/adapter-observability`, the `Observability` port, [observability.md](observability.md).) The registry still has a `planned` status, for a kind that is listed before it is built: it is shown in the page, disabled and marked "Not available yet", and the server refuses it in a check, a save and a revert, however the request is made. It has no schema, so a config file cannot name it either. Nothing is planned at present; a test names a stand-in planned kind with `registryWithPlannedKind`, and passes it to `checkBackendChange` as its third argument, so that the behaviour stays tested.

To make a planned kind real, or to add a new one, do the steps above for the adapter (1 to 5) and then:

6. In `backends.ts`, give the kind its zod `schema` (the adapter's), a made-up `example` (secrets named, never held) and its `fields`, and change its `status` to `available`. A new kind that is not yet in the list is added there with the same entries.
7. Add the schema to the union of its part in `config.ts` (`TrackerBackendSchema`, `SourceControlBackendSchema`, `NotifierBackendSchema`, or for pages `DocumentsBackendSchema`, which is one schema until there are two and then becomes a union). Add the case to the factory in `compose.ts` (`makeTracker`, `makeSourceControl`, `makeDocuments`, `makeNotifier`, `makeFlagService`; a flag service is a part of its own, `flagService`, left out when nothing is chosen like `documents`, and read by the `FlagService` port, which has no method that switches a flag: [launchdarkly.md](launchdarkly.md)).
8. Run `npx vitest run packages/compose/src/backends.test.ts`. It fails if an available kind has no schema or no example, if the example does not become an adapter through the factory, if a kind in a config union is not in the registry (or the other way round), if a planned kind has a schema, or if a described setting is not a setting of its kind.
9. Nothing else is needed for the page: a kind that has no form of its own is drawn from its `fields` (`DescribedPanel` and `GenericFields` in `packages/web/src/TenantSettingsPage.tsx`), and the server's check, the dropping of the old kind's settings on a switch, the deny list and the secret-name checks use the same description. Add a test in `tenant-settings.test.ts` for what is particular to the kind. The Jira and GitHub forms are written by hand (the status map, the GitHub App note) and read their labels and help from the registry. The panel titles on the page ("Jira", "Confluence") are still the names of the one kind each has; when a second kind is available for a part, retitle its panel in `TenantSettingsPage.tsx` and in the specs that find it by name. That was done for source control (the panel is "Source control" now that GitHub and GitLab are both available): the web test, `tenant-settings.spec.ts` and `tenant-backends.spec.ts` find it by that name.

10. For source control, the Settings page's help is optional: an adapter that declares `suggestRepos`, `defaultBranches`, `orgOwners` and `inspectRepos` gets the "Suggest from ..." buttons, the admin lookup and the drift check, and the label the page shows comes from `sourceHelpOf` in `packages/compose/src/status-map.ts`. An adapter that leaves one out is shown a disabled button saying it is not available. A code host whose commits give a name and no account (GitLab, Bitbucket Cloud) sets `commitLogins: false` in its contract test, and its names are shown plainly. The repo list setting (`sourceControl.repos` in `packages/compose/src/settings.ts`) needs the new kind's repo schema and its words.

A single config file is read by the same schemas as before: nothing changes for a deployment that is not a platform.

## Working on it

Needs Node 26 and pnpm 10.

```bash
pnpm install
pnpm test      # every package
pnpm lint
pnpm build
```

Tests are written before the code they test. The image is built and smoke-tested in CI on every push; see [deploy.md](deploy.md).

The original design and roadmap are in [design/](design/). How one deployment could serve many organisations is in [design/multi-tenancy.md](design/multi-tenancy.md), and how to run it in [multi-tenancy.md](multi-tenancy.md).
