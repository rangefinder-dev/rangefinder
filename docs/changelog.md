# What is new

A plain list of what was added to Rangefinder from pull request 169 to 198, newest first. It says what each does, where to read more, and what has **not** been verified. Everything here was tested against stand-ins written by the same people, and none of it against the real service (Postgres alone was run for real, in CI). The site's status page gives the full picture. The rules did not change: Rangefinder never moves a ticket by itself, merges only as the signed-in person with their own token, approves nothing anywhere, and its gates comment and never block (the one opt-in exception is the commit status below).

## Connections: generic names, the mapping, tidier rows, folded secrets

The Connections panels are named for the part, "Tracker" and "Documents", not the product; the backend is chosen inside. The Tracker panel now has "How features, slices and tasks lie in Jira" (the mapping, including feature-link and its link type), which could only be set in the file before. A Jira status and its stage sit on one line with a small remove button, on a phone too. Both secrets panels are folded until opened.

## A slice no team owns is not claimed

On the Upstream board a slice with no owning team is drawn in Committed under "No owning team: set Owning team in Jira", and is not counted as claimed, even when its Jira status maps to a claimed stage. Before, a status such as "To Do" mapped to Planning made every unowned slice appear under Claimed in a "No team" row. The Team board is unchanged.

## A third Jira mapping: tasks tied by a link

`tracker.mapping: feature-link` reads and writes features as epics, slices as stories and tasks as ordinary tasks (with their own workflow) tied to their slice by an issue link instead of a parent. `tracker.taskLink` names the link type (default "Relates"). A new task's Jira parent is its feature epic. The Setup check reports a missing link type, a sub-task as the task type, and tasks Rangefinder made with no slice link or with two. The bootstrap takes `--mapping feature-link` and writes `taskLink`. Never tested against real Jira.

## Choose from what Jira shows

On the Connections tab, once the Jira email and token secrets are saved, the Jira panel can read the projects the account sees and offer them in a list, and the fields that could hold the owning team (Jira's own Team field, a short text or a single choice). Where the field is Jira's Team field it can also read the teams and their ids from recent tickets. Each read uses the settings typed, before they are saved, and changes nothing. If a secret is missing the box says which one. The repository list for GitHub was already there, and it now also says when the token secret it names is not saved yet, before asking GitHub anything.

## Setup first, no sample data

A hosted tenant whose tracker is not connected and answering now sees a "Finish setup" page in place of the slices, boards and the rest, with no sample data. The first-run checklist, Settings, the Setup check and the sessions page stay open. An admin is pointed to the checklist; anyone else is told to ask one. "Answering" is read from what is running, not what was saved, so a saved tracker that is not in use still counts as missing. Only the tracker is required: source control can follow. The pages still answer if called directly; only the screens are gated.

## Settings in five tabs

Settings is now one area with five tabs, so each page is short and each setting has one home: Overview (what is set up and what needs attention), Connections (Jira, source control, Confluence, flags, the agent, deployments and the secrets they use; hosted tenants only), Rules and limits (every limit in one card, the status map, fields, reviews and jobs), People and access (admins, sign-in, members) and Checks and history (the setup check, lookups, the record of changes). Each block starts folded with its value in a line; one that is not set up yet starts open. An old link to one setting, such as `/settings#setting-tracker-statusMap`, lands on the tab that holds it. The lists of changes and of earlier settings start folded. On a hosted tenant the words "config file" are gone: a value that was not changed says it is the default, and the admins are said to be set under People and access.

## Made for a phone, first

Under 40rem (a phone) no page scrolls sideways any more. A table is drawn as one block for each row, with each value under the name of its column; a label and its box stay on one line; and the Fold away / Change button on Connections is a small icon. A test opens each main page at phone width and fails if anything pokes out past the edge. Boards keep their own sideways-scrolling columns. Not yet done: a check by hand on a real phone, and the pages that need a layout of their own (the boards and the slice pages), which come next. The design is in docs/design/mobile-first.md.

The Settings page is gathered into groups (the board and its limits, Jira, source control, plans and review, incidents, jobs, people and access), with an index of the groups. On a phone each setting is a folded row showing its value in a few words; tap to open it. A link to one setting, such as from the first-run checklist, opens it. On a wider screen the settings are open as before. A phone now shows the page at about a third of its old length.

## Jira issue types, set in Connections

Under Jira in Settings, Connections you can now set how features, slices and tasks lie on your project's issue types (the mapping, and the type that is a feature, a slice and a task). A project that spells its sub-task type "Subtask" sets the task type to "Subtask"; the Setup check now says when the project has a type spelled a little differently from the one it looks for. A secret kept as a git token can also be used by a connection, and the first purpose offered for a new secret is "A connection".

The agent can now be set in Connections too: a model over its API (Anthropic, or an OpenAI-compatible service), with its key chosen from secrets saved as "A model's key". A command agent stays refused on a shared server, because it runs a program on the machine. Not verified: nothing was asked of a real model.

## Secrets first, chosen from a list

In Settings, Connections, every setting that names a secret is now a drop-down of the secrets already set under **Secrets**, so a secret has to be saved before it can be named. Each one has a "How do I get this?" pop-up with the steps for that service (Jira Cloud and Server, Azure DevOps, GitHub, GitLab, Bitbucket, Confluence, LaunchDarkly, Slack, Teams, a generic webhook, Prometheus, Grafana, the sign-in provider). Each secret has an **Edit** button that replaces its value and keeps its name and purpose; the value is never shown. For GitHub, "Load repositories from GitHub" lists the repositories the chosen token can see (admin only, through the guarded fetch, archived ones left out, at most 1000) and the repositories are ticked from that list; the text box stays for anything the token cannot list. Not verified: nothing was run against the real GitHub.

## Licence

Rangefinder is now under the **Elastic License 2.0**, in place of MIT. You may run it for your own organisation, change it and pass it on under the same terms. You may not provide it to third parties as a hosted or managed service. A copy received earlier under MIT stays under MIT. See the [licence](../LICENSE).

## SCIM provisioning (198)

An identity provider (Microsoft Entra ID, Okta) can now add, change and remove people and groups over **SCIM 2.0** at `/scim/v2` (ServiceProviderConfig, ResourceTypes, Schemas, Users and Groups, with `userName eq` and `displayName eq` filters). It has a SCIM token of its own kind (`rfs_...`, made and revoked by an admin on the new **SCIM** page, shown once, kept as a SHA-256, an expiry that is required); a read token never works there and a SCIM token never works on `/api`. A person is an email address with no password. `active: false` and `DELETE` deactivate through the existing path (sessions end at once, the row stays, nothing is deleted) and `active: true` lets them back in. A group gives member or viewer only where an admin has named it (the settings `scim.memberGroups` and `scim.viewerGroups`, and the file's `roles.memberGroups` and `roles.viewerGroups`); the higher role wins, an unnamed group gives nothing, and SCIM can never give admin. Entra and Okta habits are handled and tested: operation names in any casing, `active` as `"True"` or `"False"`, a patch with no path, quoted filters, and `externalId` stored but never trusted. Six new acts are in the audit log (`scim.token-created`, `scim.token-revoked`, `scim.user-provisioned`, `scim.user-deactivated`, `scim.user-reactivated`, `scim.group-mapped`) and the chain still verifies. Off unless `scim.enabled` is set; on a shared server the platform admin gives each tenant a number of people (**SCIM: the most people active at once**), which a tenant can only lower. Store schema version 10. Not verified: nothing was run against a real Entra or Okta, and the Postgres variant is exercised only where CI has a database. [scim.md](scim.md), [design/api-and-scim.md](design/api-and-scim.md).

## The audit log (197)

Rangefinder now keeps a fixed catalog of audited acts in each tenant's store: sign-in and sign-out, sessions ended, people deactivated and reactivated, admins changed, settings and secrets and connections changed, tickets moved by a signed-in person (the key and the stage, never the text), and downloads of the log. A row has who, what, when and the tenant, and never a setting's value, a secret or ticket text. Each row is chained to the one before by a hash: `rangefinder audit-log verify` (or **Check now** on the new **Audit log** page for admins) names the first broken row. Retention is a setting in days (7 to 3650, bounded on a shared server by the platform's `limits.maxAuditRetentionDays`) and rows are removed by age alone: the old 5000 row cap is gone, and a prune keeps the chain checkable. Admins read it paged and filtered (`GET /api/audit-log`) and download CSV or JSON (`/api/audit-log/export`, `rangefinder audit-log export`). New rows can be sent to a signed https webhook (the vault secret `AUDIT_STREAM_SECRET`, HMAC-SHA256, bounded batches, one retry, a redirect refused, the log is the queue). Store schema version 8. No new dependency. Not built: sending audit rows through the OpenTelemetry exporters (they remove names on purpose, so that would drop who did it). Not verified: nothing ran against a real SIEM or webhook receiver, the signature scheme is ours, the chain cannot see the newest rows being removed, and a move is written after it is made, so a failure to write it leaves the move and logs an error. The tenant lifecycle and telemetry exporter acts stay in the platform audit log. [audit-log.md](audit-log.md), [design/audit-log.md](design/audit-log.md).

## Access tokens and a documented read API (196)

A signed-in admin can make **access tokens** (the Access tokens page, or `rangefinder tokens create|list|revoke`) for scripts and dashboards. A token is shown once and kept only as a SHA-256; it has a label, read scopes (`read:slices`, `read:board`, `read:reports`, `read:releases`, `read:audit`), a required expiry (365 days at most), a rate, optional source ranges, a last-used time and a revoke. It acts as a service principal with no write rights: it can use only the `GET` routes of the new **`/api/v1/`** API (features, slices, tasks with their status, the board, the flow measures and the report, the release view and the history), and is refused anywhere else with a code a script can read (`scope_missing`, `route_not_allowed`). The API has a stability statement, paging, one error shape and rate-limit headers, and an **OpenAPI 3.1** description (`docs/api/openapi.json`, and `GET /api/openapi.json` for an admin) made from the same table the routes come from and checked by tests; no new dependency. Off unless `api.tokens` is set; on a shared server the platform admin gives each tenant a number, and the Usage page shows it. Made, first used and revoked are in the settings history, never the secret. Not verified: no client, gateway or code generator was run against the OpenAPI document, and platform-level tokens are not built. [api.md](api.md), [design/api-and-scim.md](design/api-and-scim.md).

## A setting for how features, slices and tasks lie on Jira's issue types (193)

`tracker.mapping` is `slice-epic` (the book's: a level above epic is the feature, epic is the slice, task is the task, so each task has its slice as its parent) or `feature-epic` (epic, story, sub-task). A config that names neither still reads as `feature-epic`, so nothing changes for an existing install; a new setup (the bootstrap script and the example config) follows the book. The check says which mapping a project reads by and reports a mismatch with the project's issue types. `tracker.issueTypes.feature: null` says there is no level above epic. Not changed, and waiting for the owner: the book calls a fix version a release, while the app treats it as a deployment. Not verified: nothing was run against a real Jira. [design/jira-mapping.md](design/jira-mapping.md), [jira-setup.md](jira-setup.md).

## A review limit, rework by cause, and needed-by from the release (195)

- **Review limit.** `board.reviewLimit` (three unless set, a setting the app can change) says on the Team board when a team has more changes waiting for review than that. Advice only ([board.md](board.md)).
- **Rework by cause.** A person who reopens or sends back work can say why, from the book's five causes, with `POST /api/slices/:key/rework-cause`; `GET /api/reporting/rework-causes` counts them for a team, never per person ([reporting.md](reporting.md)). There is no page for choosing the cause yet.
- **Needed-by.** A slice's needed-by is worked out from its release. The slice card no longer sets one; a value written earlier stays and is shown ([slicing.md](slicing.md)).
- **What is not built** from the book's review, measures and security chapters, with sizes: [design/book-alignment-next.md](design/book-alignment-next.md). Nothing here was tried against a real tracker or code host.

## Sessions that can be ended, and a second-factor rule (194)

The server now keeps a record of each sign-in session. A person sees and ends their own on **My sessions**; an admin sees and ends anyone's, ends all but their own, and deactivates a person (their sessions end at once and sign-in is refused until reactivated), on **Sessions and access**. A session has an absolute lifetime (`sessionHours`) and an idle time (`idleMinutes`, default 120), both settable by a tenant admin and bounded by the platform's `limits.maxSessionHours` and `limits.maxSessionIdleMinutes`. With `identity.requireMfa` a sign-in is refused unless the provider says a second factor was used (`amr`, `acr`). At upgrade everyone signs in once more. Not verified: the second-factor claims against any real provider; the platform admin console sign-in is still not revocable; a proxy or load balancer keeps no session here. Not built: asking for a fresh sign-in before sensitive actions. [sign-in.md](sign-in.md), [design/identity-sessions-audit.md](design/identity-sessions-audit.md).

## Supply chain evidence (191)

CI now builds an SBOM (CycloneDX) of the image and of the lockfile and keeps it as a workflow artifact, audits production dependencies and scans the image, and fails on a high or critical finding that has a fix unless it is on an allowlist with a reason and an expiry date. A version tag now also signs the image keylessly with cosign, attaches a build provenance attestation and the SBOM to the image, and attaches the SBOMs to the GitHub release. The Dockerfile can pin its base image by digest: `scripts/pin-base-images`. No runtime dependency was added. Not verified: the signing and release steps have never run against the real registry, and the base image digests wait for the owner to run `scripts/pin-base-images` once, and none was guessed. No SOC 2 and no penetration test. [supply-chain.md](supply-chain.md).

## Tenants can send their own telemetry (189)

On a shared server whose platform file sets `telemetry.tenantExportersAllowed`, a tenant's admin can point their own tenant's metrics, traces and logs at a collector of their own, on the Settings page (the tier 2 setting `tenantTelemetry`, headers in the vault secret `TELEMETRY_HEADERS`). It gets only that tenant's telemetry and never the tenant id, through the guarded connection with the tenant's own outbound budget, and the platform can limit the hosts, sizes and speed. The platform admin sees each exporter (host only) and its counters on the Telemetry page, can **Stop** one, and every change is in the platform audit log without a value. `rangefinder telemetry test --platform F --tenant ID`. Email counts are now sent (`rangefinder.email`), the platform store's operations are timed, and the cache metric was taken out of the catalog because nothing counted it. Not verified: the OTLP shapes are still from memory and never run against a real collector. [telemetry.md](telemetry.md), [design/telemetry.md](design/telemetry.md).

## Telemetry through OpenTelemetry (188)

With `telemetry` (in a single config file or in the platform file) set, Rangefinder pushes its own metrics, traces and logs to a collector over OTLP/HTTP with JSON, with a fixed allow-list of attributes and no ticket text, names, addresses or tokens. A platform admin sees each exporter and its counters on a Telemetry page; `rangefinder telemetry test` sends one metric. No new dependency. Not verified: the OTLP shapes were written from memory and never run against a real collector. [telemetry.md](telemetry.md), [design/telemetry.md](design/telemetry.md).

## Prompts that follow the book, corrections and a refresh of these pages (192, 190, 187)

- **Prompts (192).** The review no longer gives the model the pull request's title or description, nor anything the rules made from them (out-of-scope lines, clauses, unmentioned files), and tests with planted words check it. The document check tells omissions and never edits, and does not "correct" the record of a decision or plan. Flag removal is separate tasks, each one change that can be reviewed and deployed alone. The first diagnosis says how confident it is, whether the first check changes production, which causes it set aside and what else it would need. The plan check has a `task_too_large` rule and asks a model about task size, a flag in one place with a removal task, and a flag that is off with data stored. Checking the words has a business terms list (`specify.terms`, file only), a rule check and an optional model pass (`specify.termsModelPass`, off). Not verified: no real model was asked. [review.md](review.md), [plan-check.md](plan-check.md), [specify.md](specify.md), [diagnosis.md](diagnosis.md), [documentation.md](documentation.md).
- **Corrections (190).** Chapter numbers, limits, the boards, the prompts table and the vocabulary were corrected in the docs and in code comments. No behaviour changed.
- **Refresh (187).** The changelog, the status page, the guide's commands, the architecture page, the configuration keys, the Setup check sections, the PDF guide and its download were brought up to pull request 186.

## Cloud hand-off with spaces (186)

With `handoff.cloud.spaces.enabled`, a slice handed to cloud-agents gets one space there, and each task becomes one session in it. The approved plan is saved in the space as a draft; only the cloud-agents owner approves it there. The page says "Waiting for plan approval in cloud-agents" until then. Off by default. Not verified: the cloud-agents shapes were read from its source and never run against a live server. [handoff.md](handoff.md), [design/cloud-spaces.md](design/cloud-spaces.md), [design/cloud-agents-requirements.md](design/cloud-agents-requirements.md).

## Email through Resend (185)

A platform admin can set a sender, and Rangefinder then sends short fixed messages about sign-up (received, approved, rejected, expired) to the address the person typed. Nothing about work. The key is an environment variable and is never shown. `rangefinder email test --to ADDRESS` sends one test message, only when you run it. The Setup check has an "Email" section. Not verified: the Resend request was written from memory and nothing was ever sent. [email.md](email.md), [design/email.md](design/email.md).

## Limits and usage per tenant, links, solution design (184, 182)

- A platform admin can set a tenant's own limits (requests a minute, outbound calls an hour, model calls a day) and see what each tenant has used on the **Usage** page and with `rangefinder tenants usage`. A new tenant can be made with its first vault secrets. [multi-tenancy.md](multi-tenancy.md).
- The board walk notices linked documents that moved, are gone or refuse access, for hosts you list. It reads nothing else of them. [documentation.md](documentation.md).
- A first draft of a solution design can be asked for as a background job. It is shown to a person and written nowhere. [design/agent-jobs.md](design/agent-jobs.md).

## Merging as yourself, and an optional commit status (183)

Off by default, GitHub only, both are tier 2 settings. `prActions.merges` lets a signed-in person merge a pull request from its review page, once, as themselves, with their own GitHub account, after a confirmation. `prActions.statusCheck` leaves the review's result as a commit status that a team may require in its own branch protection. Nothing approves a pull request. Not verified: the GitHub request shapes were written from memory. [pr-actions.md](pr-actions.md).

## Smaller gaps (182, 181)

- **Spike time box:** kept in the shape note and shown against elapsed days. Advice only. [shape.md](shape.md).
- **Review pre-scan:** kept in the review record and shown on the review screen. [review.md](review.md).
- **Learn reminders:** your own reviews that are due show on the home page and are marked in the diary. `rangefinder learn due` prints them. Nothing is sent. [learn.md](learn.md).
- **Capitalisation by slice:** a read-only report of where the days in progress went, by slice, feature and kind of work. Advice only, never by person. `rangefinder capitalisation`. [reporting.md](reporting.md).
- **Agent jobs and the Jobs page:** the model pass, a plan draft, a solution design draft and the scheduled document check run in the background, can be left and collected later, cancelled, and are limited by budgets. `rangefinder jobs list`, `show`, `cancel`. Not verified: no real model or agent was run. [design/agent-jobs.md](design/agent-jobs.md), [agents.md](agents.md).

## Signed notes (180)

Each note Rangefinder writes on a ticket can carry a signature. The slice's page then says whether the note is still as Rangefinder wrote it. Off by default, and advice only: it does not stop an edit and cannot see an older version put back. Jira Cloud, Jira Server and Azure Boards. [signed-notes.md](signed-notes.md).

## Postgres store, part 1 of clustering (179)

A single-tenant server can keep its store in Postgres (`store.kind: postgres`) instead of a SQLite file. The platform server does not use it yet: part 2 is not built, so a platform still runs as one process and rolling updates must stay off. Verified only in the project's own CI against a Postgres container. [design/clustering.md](design/clustering.md), [settings.md](settings.md).

## Flag service, alerts and deployments (178, 177, 176)

Three optional, read-only connections, each with its own Setup check section:

- **LaunchDarkly** is read beside what people record on the slice: a flag's state, its history and whether it still exists. [launchdarkly.md](launchdarkly.md).
- **Prometheus and Grafana** give alerts, measures and dashboard links to the first diagnosis. [observability.md](observability.md).
- **Deployments from GitHub or GitLab** appear in What changed, beside the deployment board and as the source for the DORA measures. [deployments.md](deployments.md).

Not verified: every address and answer shape was written from memory of the services' APIs.

## Docs: what it does and does not do to your work (175)

The guide and the status page now have one table of what Rangefinder does and does not do to your work: moving a ticket, a gate comment, approving a plan, merging, approving a pull request (never) and blocking. [guide.md](guide.md).

## More trackers and code hosts, diagnostics, the site (174 to 169)

Jira Server and Data Center, Azure Boards and Azure Repos were added ([jira-server.md](jira-server.md), [azure-boards.md](azure-boards.md), [azure-repos.md](azure-repos.md)), all written from memory of their APIs. The diagnostics bundle now includes the last errors of each backend, kept in the store, and `rangefinder check --tenant` checks one tenant of a platform ([first-contact.md](first-contact.md)). The Setup check is guarded by the tenant's outbound controls. The website treats the book as the umbrella and Rangefinder as the first product under `/rangefinder/`.
