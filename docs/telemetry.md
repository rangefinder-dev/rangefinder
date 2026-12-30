# Sending Rangefinder's own telemetry (OpenTelemetry)

Rangefinder can push its **own** metrics, traces and logs to an OpenTelemetry collector, so you can chart and alert on it in whatever you already run. This page is about **emitting**. Reading a customer's Prometheus or Grafana for incidents is a different feature: [observability.md](observability.md).

> **Not proved against a real collector.** The OTLP requests (HTTP with JSON) were written from memory of the specification and tried only against a stand-in written by the same hand. Run `rangefinder telemetry test` first, and send back the output if your collector refuses it. Off unless you turn it on. Per-tenant exporters (a tenant pointing at its own backend) are designed ([design/telemetry.md](design/telemetry.md)) and not built yet.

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

Shared server, in the platform file (the same keys under `platform.telemetry`, plus `tenantExportersAllowed`, which stays false until tenant exporters exist). A tenant's own config file may not set `telemetry` on a shared server. The endpoint must be `https`, or `http` for a loopback host only. `/v1/metrics`, `/v1/traces` and `/v1/logs` are added to it. The header value is never in the file, a log, an error or an export.

```bash
rangefinder telemetry test --config rangefinder.yaml     # or --platform platform.yaml
rangefinder telemetry status --platform platform.yaml
```

`test` sends one metric (`rangefinder.telemetry.test`) and prints the outcome in a fixed word: `ok`, `partial`, `rejected`, `server-error`, `unreachable`, `timeout`, `refused` or `not-sent`. It sends only when you run it.

## What you see

On a shared server the platform admin sees a **Telemetry** page listing each exporter with its host (never a path or a key), when it last sent, and counters (sent, dropped, failed, attributes dropped). A failing exporter appears in the platform health notes (`rangefinder tenants health`). On a single-tenant server the **Setup check** has a "Telemetry" section (only when `telemetry` is set); it says "not known" about whether the collector will accept data until a send has happened.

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
