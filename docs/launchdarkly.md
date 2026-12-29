# Connecting LaunchDarkly

Rangefinder can read your flags from LaunchDarkly and show what it finds **beside** what people recorded on a slice. It only reads. There is no code in it that switches a flag, changes its targeting, archives it or deletes it, and no setting that could make there be.

> **Not proved against a real LaunchDarkly.** Every address and answer shape in this adapter was written from memory of LaunchDarkly's REST API (version 2) and tested only against a stand-in written by the same hand, so the two can agree with each other and both be wrong. Run `rangefinder check` against your own account first ([The Setup check](#the-setup-check)), and expect to find a shape that differs. See [What is not verified](#what-is-not-verified).

## What it adds, and what it does not change

Until now the state of a slice's flag was whatever people recorded, a step at a time, on the slice ([release.md](release.md)), and Rangefinder said so: **a flag switched in a flag service was not seen.** With a flag service connected:

- **The record is never replaced.** What a person recorded is still shown first, as theirs, with their name and the day. What LaunchDarkly says is shown after it, in a line that begins "Read from LaunchDarkly". Nothing is written to a ticket because of what LaunchDarkly says, no stage is set by it, no card is moved, and the steps people record are not changed or added to.
- **A difference is advice.** Where the two disagree, one sentence names both ("The ladder records the flag as off, and LaunchDarkly shows it as on for everyone in production. Whichever is behind is for its owner to put right: nothing is changed."). Nothing is held back because of it.
- **The flag is found by its one name** ([release.md](release.md), "The flag's one name"): the approved plan's, or the one a person recorded. It is used as the LaunchDarkly flag key exactly as it stands. A slice with no name is not asked about, and says so. A name that is not a valid key is never sent.
- **Rangefinder never learns more than it is asked.** It reads one flag at a time, in one project and one environment named in the config.

Where it shows:

| Where                                                  | What is added                                                                                                                                                                                          |
| :----------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The slice's **Proof** section, the flag steps panel    | "Read from LaunchDarkly: on for a group (25% of users) in production, last changed 2026-12-01", the other environments on or off, and any difference as advice.                                        |
| A release's page, each slice (the dark and flag rows)  | The same line under the slice's flag name. It is no part of the release documents or of the pack's hash.                                                                                               |
| **Operate**, "What changed recently"                   | A "Flag change" line for each change in LaunchDarkly's own history in the window: when, what kind (switched on or off, targeting changed, archived, removed), which environment. Never who. See below. |
| The slice's **Learn** section, the flag-removal prompt | Whether LaunchDarkly still has the flag, or when it was removed, beside the record. Where no step is recorded and LaunchDarkly shows the flag, the prompt rests on its reading and says so.            |

## What you need

1. **An API access token** with a **reader** role (or a custom role that can view flags and the audit log). Give the **name** of the environment variable that holds it in `tokenEnv`. It is sent in the `Authorization` header to the address in `baseUrl` and nowhere else. It never needs to write: a token that can only read is the right one.
2. **The project key** of the LaunchDarkly project that holds the flags of your slices.
3. **The environment key** customers use, usually `production`. The ladder is held against this environment; every environment's on or off is also shown.

The secret itself never goes in a config file, and the Settings page asks only for the **name** of a secret, which is kept in the tenant's vault, write-only.

## Config

```yaml
flagService:
  kind: launchdarkly
  tokenEnv: RANGEFINDER_LAUNCHDARKLY_TOKEN
  projectKey: your-project
  # environment: production # the one the ladder is held against; production if left out
  # baseUrl: https://app.eu.launchdarkly.com # only for another region or instance
```

A complete file, with Jira and GitHub, is [config/example.launchdarkly.yaml](../config/example.launchdarkly.yaml).

| Setting       | Meaning                                                                                                               |
| :------------ | :-------------------------------------------------------------------------------------------------------------------- |
| `kind`        | `launchdarkly`. Left out entirely, no flag service is read and everything is as it was.                               |
| `tokenEnv`    | The **name** of the environment variable holding the access token. A secret pasted here is refused.                   |
| `projectKey`  | The project the slices' flags are in. A flag in another project is not found.                                         |
| `environment` | The environment the ladder is held against. Default `production`.                                                     |
| `baseUrl`     | Default `https://app.launchdarkly.com`. `https`, no credentials, no path. The only address the token is ever sent to. |
| `timeoutMs`   | How long one request may take. Default 15,000.                                                                        |

It is read where the release module is on ([release.md](release.md)); with it off, no flag is read.

## Choosing LaunchDarkly on the Settings page (several organisations on one server)

In a deployment that serves many organisations ([multi-tenancy.md](multi-tenancy.md)), a tenant's admin chooses it under Settings, Connections, **Flag service**, "Backend" (**LaunchDarkly**). The page asks for the name of the secret that holds the access token, the project key, and (optionally) the environment key and an address. The address goes through the platform's deny list like every address a tenant types, and the tenant's requests go through the tenant's guarded `fetch`. The token is added under **Secrets**: it is write-only and is never shown again. Turning it off ("Nothing yet") drops what was set, says which settings (by name, never a value), and leaves the secret in the vault until it is deleted.

## How a flag is read

| In Rangefinder                | In LaunchDarkly                                                                                                                                             |
| :---------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a flag, by its one name       | `GET /api/v2/flags/{projectKey}/{flagKey}`                                                                                                                  |
| every environment's on or off | each environment's `on`                                                                                                                                     |
| where it stands on the ladder | **worked out** from the environment's targeting (below)                                                                                                     |
| when it was last changed      | the environment's `_lastModified`                                                                                                                           |
| archived                      | the flag's `archived`                                                                                                                                       |
| removed                       | a 404 for the flag **and** an audit log entry that deleted it. A 404 with no such entry is "no flag by this name" (a wrong key, or a flag never made there) |
| the changes to a flag         | `GET /api/v2/auditlog?spec=proj/{projectKey}:flag/{flagKey}`, with `after` and `limit`                                                                      |

LaunchDarkly has no ladder, so where a flag stands is a **reading**, the nearest rung to what the targeting does, and is shown as read from LaunchDarkly, never as a record:

- **Off** when the flag is off in the environment, and when it is on but serves the "off" variation to everyone and names nobody.
- **On for everyone** when it is on and the default rule serves the "on" variation to all.
- **On for a group** when it is on and the default rule is a percentage rollout (shown as "25% of users"), or when the default serves nobody but at least one targeting rule serves the "on" variation (shown as "2 targeting rules").
- **On for testers** when it is on, the default serves nobody, and named users or contexts are served the "on" variation.

For a boolean flag the "on" variation is the one whose value is `true`; for any other flag it is any variation other than the off variation. This is a heuristic: a flag with several rules, prerequisites or schedules may be read as a rung that a person would not choose. That is why it is advice beside the record and never in place of it.

### Operate and its limits

"What changed recently" asks LaunchDarkly's history for the flags of the slices changed most lately that have a name: at most 40 slices read, at most 30 flags asked about, at most 20 changes for each. A line holds a time, a kind, an environment and, for a switch, which way: **never a person** (the audit log's member is not read, and no address from it can reach the page). The page says how many slices and flags were not asked about, and the line "Configuration changed outside these systems" no longer lists "a flag switched in a flag service" among what cannot be seen; it says instead that a flag switched in LaunchDarkly is listed only for a flag named on a slice here.

### What it costs

One request for each flag read: one for a slice's Proof section, one for each slice of a release's page (at most 30, four at a time), and, for Learn, one once a decision is recorded. A flag that is not found costs a second request, for the history, to tell a removed flag from one that never was. Nothing is held between requests, so a flag switched in LaunchDarkly shows on the next page view. LaunchDarkly rate-limits an API token; a 429 is said as such, with when to try again, and costs only this line.

### When LaunchDarkly cannot be asked

It costs its own line, never a page. A line says "LaunchDarkly could not be asked, so only the record is shown", the page's notes say it, and Operate says some flag changes may be missing. The cause is in the Setup check, in words that hold no token and no address.

## The Setup check

`rangefinder check` (and Settings, Setup check, **Flag service**) names LaunchDarkly, its address, the project and the environment, says which variable holds the token, and asks three read-only questions: can the token read the project, is the environment there, and can it read the audit log. It explains, in words, a refused token (`401`, `403`), a rate limit (`429`), a fault at LaunchDarkly (`5xx`), a web page where data should be, a timeout, an address that cannot be reached, a redirect (never followed), and an answer in a shape it does not understand (naming the field, never its value). It never asks for anything to be changed, and the section says so.

## What is not verified

All of it was written from memory and tested against a stand-in: nothing here has been run against a real LaunchDarkly. In particular these are the likeliest to differ, and the first run of `rangefinder check` and a look at a real slice are the way to find out:

- That the token is accepted as the whole of the `Authorization` header with no `Bearer`, and what the `LD-API-Version` header (sent as `20240415`) does to the answers.
- The flag's fields: `key`, `archived`, `variations[].value`, and each environment's `on`, `targets`, `contextTargets`, `rules`, `fallthrough` (a `variation` or a `rollout` with weights in thousandths of a percent), `offVariation` and `_lastModified` (in milliseconds).
- How the targeting is read as a rung (above), for flags that are not plain booleans, and for flags with prerequisites, schedules or experiments.
- The audit log: the `spec` filter for one flag, the `after` and `limit` parameters, an entry's `date` (in milliseconds), `accesses[].action` and `accesses[].resource` (the actions `deleteFlag`, `archiveFlag`, `createFlag`, `updateOn` and the `update...` family are the ones read), and that the log still holds an entry for a flag that was deleted. A change whose action is not one of those is shown as "changed". Which way a switch went is read from the words "turned on" or "turned off" in the entry, and is left out where they are not there.
- The project listing with `expand=environments` used by the check.
- LaunchDarkly's rate limits, regions and its answer to a request that is too frequent (only `Retry-After` is read).
- Any plan or role of LaunchDarkly's that hides the audit log from a token.

Until one of these has been seen to work, treat the corresponding feature as unproved.
