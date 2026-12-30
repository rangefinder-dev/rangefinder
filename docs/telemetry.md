# Sending Rangefinder's own telemetry (OpenTelemetry)

Rangefinder can push its **own** metrics, traces and logs to an OpenTelemetry collector, so you can chart and alert on it in whatever you already run. This page is about **emitting**. Reading a customer's Prometheus or Grafana for incidents is a different feature: [observability.md](observability.md).

> **Not proved against a real collector.** The OTLP requests (HTTP with JSON) were written from memory of the specification and tried only against a stand-in written by the same hand. Run `rangefinder telemetry test` first, and send back the output if your collector refuses it. Off unless you turn it on. A tenant's own exporter (below) was written the same way and is equally unverified.

## Turn it on

Single tenant, in the config file:

```yaml
telemetry:
  enabled: true
  endpoint: https://otel-collector.example.internal:4318
  headersEnv: OTEL_EXPORTER_HEADERS # the NAME of a variable; its value is "Authorization: Bearer ..." or a bare token
  serviceName: rangefinder
  sampling: 0.1 # share of traces sent, 0 to 1
  signals: { metrics: true, traces: true, logs: true }
  exportIntervalMs: 30000
  propagateTo: [dispatch] # where a traceparent header is sent
```

Shared server, in the platform file (the same keys under `telemetry`, plus the tenant settings below). `endpoint` is needed even when `enabled` is false (a platform that only lets tenants send their own). A tenant's own config file may not set `telemetry` on a shared server. The endpoint must be `https`, or `http` for a loopback host only. `/v1/metrics`, `/v1/traces` and `/v1/logs` are added to it. The header value is never in the file, a log, an error or an export.

```bash
rangefinder telemetry test --config rangefinder.yaml     # or --platform platform.yaml
rangefinder telemetry status --platform platform.yaml
```

`test` sends one metric (`rangefinder.telemetry.test`) and prints the outcome in a fixed word: `ok`, `partial`, `rejected`, `server-error`, `unreachable`, `timeout`, `refused` or `not-sent`. It sends only when you run it.

## Tenants sending their own

A tenant's admin may point their own tenant's telemetry at a collector of their own, so that a customer sees their own organisation's metrics, traces and logs in their own tools. The platform admin decides, in the platform file:

```yaml
telemetry:
  enabled: true
  endpoint: https://otel-collector.example.internal:4318
  tenantExportersAllowed: true # default false: no tenant sends anything of its own
  tenantAllowedHosts: [collector.customer.example] # optional; empty means any public host
  tenantLimits: { maxQueue: 500, maxSeries: 200, maxPayloadBytes: 262144 } # held to for every tenant
  tenantMinIntervalMs: 30000 # a tenant's exporter is never faster than this
```

The tenant admin then finds **Telemetry to a backend of your own** on the Settings page: the collector's address (https, a host name, no query), the signals, the share of traces and whether to send the headers kept in the secret `TELEMETRY_HEADERS` (set it under Secrets first, for "Headers for sending telemetry"). The page says in words whether it is sending, and if not why: not allowed by the platform, the host is not on the list, a platform admin stopped it, the secret is missing, or the secret is not lines such as `Name: value`. It is the tier 2 setting `tenantTelemetry` ([settings.md](settings.md)).

- **Only that tenant's own.** A tenant's exporter gets that tenant's metrics, traces and logs, never another's, and never the tenant id: the id is for the platform's exporter, which always gets every tenant's too.
- **Held to the platform's rules.** Every send goes through the guarded connection that refuses private and internal addresses, whatever the tenant wrote, and spends the tenant's own outbound budget. Redirects are refused. The tenant's size limits and speed are the platform's.
- **Recorded.** The platform's Telemetry page lists each tenant's exporter with its host (never a path), who set it and when, and what was sent, dropped and failed. Each change is in the platform audit log (`telemetry.exporter-set`, `-changed`, `-removed`) without any value.
- **Stoppable.** The platform admin presses **Stop** beside a tenant's exporter, which stops it at once and says who did it. The tenant cannot undo that by saving again. **Let go again** lifts it.
- `rangefinder telemetry test --platform platform.yaml --tenant acme` sends one test metric for that tenant, with its own setting and secret, through the same guarded connection, and prints the host and a word.

## What you see

On a shared server the platform admin sees a **Telemetry** page listing each exporter with its host (never a path or a key), when it last sent, and counters (sent, dropped, failed, attributes dropped). Each tenant's exporter is a row beside it, with a **Stop** button. A failing exporter appears in the platform health notes (`rangefinder tenants health`). On a single-tenant server the **Setup check** has a "Telemetry" section (only when `telemetry` is set); it says "not known" about whether the collector will accept data until a send has happened.

Metrics are named `rangefinder.*`: requests and duration by route template, adapter calls by kind and outcome, agent jobs and queue depth, schedule runs, rate and quota hits, store duration, and process gauges. On the platform exporter every tenant's metrics carry a `rangefinder.tenant` attribute. The full list and the rules for what is never sent are in [design/telemetry.md](design/telemetry.md): no ticket text, names, addresses, tokens, URLs with queries or model output.

## Example: a generic collector

```yaml
receivers:
  otlp:
    protocols:
      http:
        endpoint: 0.0.0.0:4318
exporters:
  debug: {}
service:
  pipelines:
    metrics: { receivers: [otlp], exporters: [debug] }
    traces: { receivers: [otlp], exporters: [debug] }
    logs: { receivers: [otlp], exporters: [debug] }
```

## Example: Grafana, Tempo and Loki through a collector

Point Rangefinder at the collector above and let the collector fan out. Rangefinder knows nothing about these products.

```yaml
exporters:
  prometheusremotewrite:
    endpoint: https://prometheus.example.internal/api/v1/write
  otlphttp/tempo:
    endpoint: https://tempo.example.internal:4318
  otlphttp/loki:
    endpoint: https://loki.example.internal/otlp
service:
  pipelines:
    metrics: { receivers: [otlp], exporters: [prometheusremotewrite] }
    traces: { receivers: [otlp], exporters: [otlphttp/tempo] }
    logs: { receivers: [otlp], exporters: [otlphttp/loki] }
```

These collector settings are examples from memory and not tested here.

## Behaviour you can rely on

A slow or dead collector never slows a request: telemetry is queued in memory, sent on a timer, tried once more, then dropped, with the drops counted. Redirects are refused. Nothing is written to Jira, GitHub or Confluence by any of this.
