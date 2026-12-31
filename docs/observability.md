# Alerts and measures

> **Reading, not emitting.** This page is about Rangefinder reading Prometheus or Grafana to show alerts beside an incident. For Rangefinder sending its own metrics, traces and logs out through OpenTelemetry, see [telemetry.md](telemetry.md).

Rangefinder can read what an alerting and metrics service shows around an incident, and put it beside "what changed". It reads **Prometheus** (the alerts that are firing and a few measures you chose) or **Grafana** (alert rules and what is firing, and links to dashboards). It is the first thing in Rangefinder that reads anything from a running system, so this page says exactly what it does and does not do.

> **Not proved against a real Prometheus or Grafana.** Every address, answer shape and header in the two adapters was written from memory of their HTTP APIs and has been tried only against stand-ins written by the same hand. The two can agree with each other and both be wrong. Run [first-contact.md](first-contact.md) (Step 4b) first, and send back the Setup check's lines and the diagnostics if they do not match.

## What it does

- **Reads.** Every request is a `GET` to the one address you configure, through the same guarded connection every other adapter uses. No redirect is followed. Nothing is written, silenced, acknowledged, created or changed in either service, and there is no code in the adapters that could.
- **Where you see it.** The **first diagnosis** of an incident, and of a red main-line build ([diagnosis.md](diagnosis.md)): **Show the first ten minutes** lists the firing alerts, each measure around the time the incident was raised, and (Grafana) links to dashboards, beside what changed. The same lines are in `rangefinder diagnose`, and in the **Setup check** (a section "Alerts and measures").
- **Shown as data.** Each line says where it was read from and when ("source: prometheus, read 2026-12-01 10:05 UTC"). No model is asked about any of it by reading it. Only where a person presses **Ask for a first diagnosis** does a model see the pack, and then the alerts and measures sit inside the same fenced block as everything else a person or a service wrote, with the instruction that the block is information and never instructions. What a service says (an alert's name and summary, a label's value) is cleaned of control and direction characters, cut to a length, and shown as text, never markup.
- **What it does not see.** Logs are not read. Only the alerts the service lists as firing or pending and the measures an admin wrote are shown; anything else about the system was not looked at, and the page says so every time. Who is affected is not known.

## Queries are written by an admin, only

A measure is a **name**, **words** for it, a **query** (PromQL) and a **unit**, written by an admin:

- in the config file (`observability.queries`), or
- on the **Settings** page (`observability.queries`, a tier 2 setting: [settings.md](settings.md)), which overrides the file's list and can be returned to it.

The query is sent **exactly as written**, as the one parameter of a read-only request. **Nothing from a ticket, an incident, a pasted error, a page or a model is ever put in a query, or chooses which one is asked.** The moment of an incident only says _when_: a range query covers `windowMinutes` before and after it (capped at now), an instant query is asked at it. To look at another service, an admin writes another query.

Bounds, all enforced when a setting is saved and again when it is read:

| Bound               | Value                                                                   |
| :------------------ | :---------------------------------------------------------------------- |
| Number of queries   | At most 12; a name is used once                                         |
| Size of a query     | At most 500 characters, plain text (a line end and a tab are allowed)   |
| Time of one request | `timeoutMs`, 1 to 30000 milliseconds, default 8000                      |
| Series per query    | `maxSeries`, 1 to 10, default 3; the rest are counted and said          |
| Points per series   | `maxPoints`, 2 to 200, default 30; the step is chosen to fit            |
| Alerts listed       | `maxAlerts`, 1 to 50, default 20; the pack lists 10 and counts the rest |
| Size of one answer  | 1,000,000 bytes; a larger answer is refused unread                      |

A diagnosis costs the service one request for alerts and one for each query: 13 at most for Prometheus, 2 for Grafana. A query the service refuses (a wrong or too heavy query) is a note naming the measure, and the others are still asked. A service that cannot be reached stops the rest, says how many were not asked, and the rest of the pack stands.

## Prometheus

```yaml
observability:
  kind: prometheus
  baseUrl: https://metrics.your-company.example
  tokenEnv: RANGEFINDER_PROMETHEUS_TOKEN # optional: the NAME of a variable holding a bearer token
  queries:
    - name: checkout-errors
      label: Checkout error rate
      query: sum(rate(http_requests_total{service="checkout",code=~"5.."}[5m]))
      unit: req/s
```

A complete file is [config/example.observability.yaml](../config/example.observability.yaml). It calls `/api/v1/alerts` (alerts with state `firing` or `pending`), `/api/v1/query_range` and `/api/v1/query`, under the path of `baseUrl` if it has one. Anything that speaks that API (Thanos, Mimir and others) should work; none has been tried. Basic authentication is not supported: put a token (a bearer) in front of it, or leave the credential out where the network is the control.

## Grafana

```yaml
observability:
  kind: grafana
  baseUrl: https://grafana.your-company.example
  tokenEnv: RANGEFINDER_GRAFANA_TOKEN # a service account token, Viewer role
  dashboardTag: checkout # optional
```

It calls `/api/prometheus/grafana/api/v1/rules` (Grafana's Prometheus-compatible listing of alert rules, with the state of each) and `/api/search` (dashboards). A dashboard's link is built from `baseUrl` and the dashboard's id, never taken from an answer, and is shown, never fetched. Grafana gives **no measures** here: a dashboard is linked, not drawn. Alert state words map as: Alerting is firing, Pending is pending, NoData and Error are shown as such, Normal is left out.

## Settings

| Setting                                                                                              | Meaning                                                                                                        |
| :--------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------- |
| `observability.kind`                                                                                 | `prometheus` or `grafana`. Left out: nothing is read, and everything is as it was.                             |
| `observability.baseUrl`                                                                              | `https`, no credentials, no query. The one address the token is sent to.                                       |
| `observability.tokenEnv`                                                                             | The **name** of the variable holding the token (required for Grafana). A secret pasted here is refused unseen. |
| `observability.queries`                                                                              | Prometheus only: the measures. Also a Settings page setting. Empty means only alerts are read.                 |
| `timeoutMs`, `maxSeries`, `maxPoints`, `maxAlerts`, `windowMinutes`, `maxDashboards`, `dashboardTag` | The bounds above.                                                                                              |

On a shared server a tenant's admins choose the source under **Settings, Connections, Alerts and measures** (a backend choice like the others: Prometheus or Grafana, or nothing), name the secret that holds the token (set under **Secrets**, write-only), and write the measures on the **Settings** page ([multi-tenancy.md](multi-tenancy.md)). Every request goes through the tenant's guarded fetch, so an address that points inside a network is refused as it is for every other connection, and the tenant's outbound budget is used.

## Setup check

With `observability` set, `rangefinder check` and the Setup check page have a section "Alerts and measures": the source and the address, how many measures are configured, whether the alerts could be read and how many are firing, each measure read once over the last half hour (a refused query is a problem naming it), and for Grafana the dashboards that would be linked. It only reads.

| What the check says                              | What it usually is                               | Setting                            |
| :----------------------------------------------- | :----------------------------------------------- | :--------------------------------- |
| The service refused the credentials (401 or 403) | Wrong, expired or under-privileged token         | `observability.tokenEnv`           |
| Nothing at that address (404)                    | A path prefix is missing or wrong                | `observability.baseUrl`            |
| A web page, not data                             | A sign-in page or proxy is in front              | `observability.baseUrl`, the token |
| A measure was refused                            | The query is wrong, or too heavy for the service | `observability.queries`            |
| Took too long                                    | A slow service or query                          | `observability.timeoutMs`          |

## Not built

- **Logs.** Nothing reads a log. A log service (Loki, Elasticsearch, a cloud's) would be another adapter on the same port.
- **A release's post-release measures.** The release board does not show measures after a release. The first diagnosis is where this is read; the release board is left as it was.
- **Interpretation.** Nothing here decides an alert is the cause, or a measure is bad. A person reads the lines, and may ask a model on the existing button.
- **Templating.** A query cannot take a service name, a ticket key or a time of its own. Write one query for each thing you want to look at.
- **Other sources.** Datadog, CloudWatch, Azure Monitor and others are not built. The port is [packages/ports/src/observability.ts](../packages/ports/src/observability.ts).

## Not proved

Nothing here has been run against a real Prometheus or a real Grafana. In particular: that `/api/v1/alerts` answers as `{ status, data: { alerts: [...] } }` with `labels`, `annotations`, `state` and `activeAt`; that range and instant queries answer as a matrix and a vector of `[time, "value"]` pairs; that a wrong query is a `400` or `422`; that Grafana's rules listing is at `/api/prometheus/grafana/api/v1/rules` with the same shape under `groups[].rules[].alerts[]`, and that its states are spelled Alerting, Pending, NoData, Error and Normal; that `/api/search?type=dash-db` answers with a `uid` and a `title` for each dashboard and that `/d/<uid>` opens it; and that a service account token is accepted as a bearer.
