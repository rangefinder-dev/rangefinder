# Design: telemetry (OpenTelemetry export)

Status: built: the platform's and a single-tenant server's export, and a tenant's own exporter on a shared server. The OTLP request shapes were **written from memory and were never run against a real collector**: every test uses a stand-in collector written by the same hand. How to use it is in [../telemetry.md](../telemetry.md).

This is about Rangefinder emitting its **own** metrics, traces and logs. Reading Prometheus or Grafana to see a customer's alerts is a different thing: [../observability.md](../observability.md).

## The problem

Operators of a shared Rangefinder have `/healthz`, log lines and the platform health panel. They cannot chart request latency, see how slow Jira is, watch the job queue, or follow one request across Rangefinder and the adapters it calls. The owner's rule is that Rangefinder pushes its telemetry out in a standard form (OpenTelemetry), so the backend behind it does not matter.

## Decisions

1. **OTLP over HTTP with JSON, written by hand, no new runtime dependency.** `POST {endpoint}/v1/metrics`, `/v1/traces`, `/v1/logs`, `Content-Type: application/json`, no compression. Resource attributes `service.name`, `service.version`, `service.instance.id`. Ids are lower-case hex, times are unix-nano strings, counters are cumulative sums with integer strings, histograms carry bucket counts and bounds.
2. **A port, with a no-op default.** `Telemetry` in `packages/ports`. Code that has no telemetry gets `noopTelemetry` and pays nothing. `packages/testing` has `FakeTelemetry`, which also lists every emission that breaks the allow-list.
3. **One exporter package, `packages/telemetry`.** It depends on `packages/ports` only. `compose` builds it; server, cli and web never import an adapter.
4. **The platform exporter** is set by the platform admin in the platform file (`telemetry`, top level), or in the single-tenant file (`telemetry`). It always receives platform-level metrics and every tenant's metrics, with the tenant id as an attribute.
5. **A tenant's own exporter** is a tier 2 setting, `tenantTelemetry` (not `telemetry`: that is the tier 1 section of a single-tenant file, which a tenant may not set on a shared server; and not `telemetry.tenantExporter`, because that would write inside it). It holds `enabled`, `endpoint`, `headers` (a yes or no), `signals` and `sampling`, and no secret and no unknown key. It is used only where the platform file sets `tenantExportersAllowed` (default false). See "A tenant's own exporter" below.
6. **Both are recorded in the platform store** (`telemetry_exporters`, migration 8 in SQLite and 9 in Postgres): kind, enabled, **endpoint host only**, sampling, signals, who set it and when, a suspended flag for the platform admin's kill switch, and counters (sent, dropped, failed, attributes dropped, last status in a fixed word, last time). The platform page lists them.
7. **It degrades, never stops the server.** A missing headers variable or a bad endpoint turns the exporter off, writes one line without a value, and shows as a problem in the Setup check and the platform health notes.
8. **A trace id is sampled by its own value** (head-based): the first 8 bytes against the setting. Every service that applies the same rule keeps or drops the same traces.

## What is emitted

All names are stable and begin `rangefinder.`. The catalog is in `packages/ports/src/telemetry.ts`, and a test fails if code names one that is not in it.

| Metric                                                                        | Kind               | Attributes (all fixed words or templates)                 |
| :---------------------------------------------------------------------------- | :----------------- | :-------------------------------------------------------- |
| `http.server.requests`, `http.server.duration`                                | counter, histogram | method, route template (never the raw path), status class |
| `adapter.calls`, `adapter.errors`, `adapter.duration`                         | counter, histogram | adapter kind, read or write, outcome word                 |
| `agent.jobs` (started, finished, failed, cancelled), `agent.jobs.queue_depth` | counter, gauge     | outcome word                                              |
| `schedule.runs`                                                               | counter            | schedule name (fixed list), outcome                       |
| `limit.hits`                                                                  | counter            | which limit (rate, quota, outbound budget, deny list)     |
| `store.duration`, `store.errors`                                              | histogram, counter | tenant or platform store, operation name                  |
| `email`                                                                       | counter            | sent or refused (counts only, platform level)             |
| `tenants`, `process.uptime`, `process.heap.used`, `process.event_loop.delay`  | gauge              | platform only                                             |

**Traces:** a server span per request, a child span per adapter call and per tenant store call, a span per job and per schedule run. Span names are fixed (`rangefinder.server.request` and so on). **Logs:** the server's own log lines and error-journal entries, with severity mapped to OTLP numbers and the trace id of the request that wrote them.

An incoming W3C `traceparent` is parsed and the request joins that trace. A `traceparent` is **sent** only to an adapter whose kind is in `propagateTo` (default `dispatch`, the integration the operator configured to receive handed-off work), and never to any other host.

## What is never emitted

In no attribute, metric label, span name or log body: ticket keys or text, summaries, comments, names, email addresses, tokens or keys, URLs with a query string, a tenant's free text (its organisation name), repository names, model or agent output, request or response bodies.

Enforced in three places, not by care:

- **An attribute allow-list in the exporter.** Each allowed key is a fixed word list or a short anchored pattern (a route template cannot hold a run of three digits or a ticket-shaped part). An unknown key is dropped and counted in `attributesDropped`; a value outside its rule becomes the rule's fallback word.
- **The tenant id attribute** is added only for the platform exporter. Metrics marked platform-only are refused on a tenant's exporter.
- **Log bodies go through the existing secret redaction** (`redactor`) before they are queued, and are cut to a length.

Tests: a test over the catalog proves every attribute rule is a bounded word set or an anchored pattern; `FakeTelemetry.violations()` is empty after the server has served requests; a source scan proves every `rangefinder.` name in the code is in the catalog; a test sends a known secret and checks it is in no request body.

## Cardinality and size limits

Defaults (each can be lowered or raised inside a hard range in `limits`):

| Limit                     | Default     | What happens past it                                                     |
| :------------------------ | :---------- | :----------------------------------------------------------------------- |
| Series per metric         | 2000        | A new attribute combination is dropped and counted.                      |
| Queue (spans, logs, each) | 2048        | The oldest is dropped and counted.                                       |
| Batch                     | 256 records | Sent as soon as full, else at the interval.                              |
| Payload                   | 512 KiB     | The batch is halved and sent in two; a single record over it is dropped. |
| Request timeout           | 10 s        | Counts as a failure (status `timeout`).                                  |
| Export interval           | 30 s        | 1 s to 5 min.                                                            |
| Shutdown flush            | 5 s         | Whatever is not sent by then is dropped.                                 |

## Failure behaviour

- Nothing blocks a request: the instrumented code only writes to memory. A send runs on a timer.
- Nothing throws into the caller: every exporter method is wrapped, and a failure is a counter and a status word.
- A failed send is tried **once more** after a short random wait, then dropped. There is no disk buffer and no unbounded retry.
- A redirect is refused (`redirect: 'manual'`, a 3xx is a failure). A `partialSuccess` answer is recorded as the word `partial`; what the collector wrote in its message is never kept.
- Status words: `ok`, `partial`, `rejected`, `server-error`, `unreachable`, `timeout`, `refused`, `not-sent`. The Setup check cannot know whether a collector will accept anything without sending, so it says "not known" until a send happened, and offers `rangefinder telemetry test`.
- The platform exporter's collector is trusted (it is the operator's own, and may be on a private network), so it uses the plain global fetch with redirects refused. A tenant's exporter, when built, uses the tenant's guarded fetch with the deny list.

## Why not the OpenTelemetry SDK

It would add a large tree of runtime packages (API, SDK, resources, exporters, semantic conventions, plus protobuf or gRPC for the default transport), each one more thing to audit and keep patched, for a product that emits about 15 metrics and 5 span names. The wire format we need is small and stable. The cost is that the shapes are ours to get right, which is why they are tested against golden JSON and stated as unverified until run against a real collector.

**Revisit** when any of these is true: the operator needs auto-instrumentation of libraries we do not wrap; a backend only accepts OTLP over gRPC or protobuf; the signal set grows past what a person can keep correct by hand (exemplars, exponential histograms, many more instruments); or a real collector shows our JSON is wrong in ways that keep recurring.

## Dependency policy

Server runtime dependencies are `zod`, `jose`, `yaml`, `hono`, `@hono/node-server` and `pg`; the web app has its own. There is no cap on the number, but a **new runtime dependency needs a justification in a design document and the owner's sign-off** before it is added. This change adds none: the exporter is a workspace package that uses only `fetch` and the ports.

## A tenant's own exporter

**Who sets what.** The platform admin decides whether tenants may at all (`telemetry.tenantExportersAllowed`, at the top level of the platform file), which hosts they may use (`tenantAllowedHosts`, empty meaning any public host), the size limits every tenant exporter is held to (`tenantLimits`) and the shortest time between sends (`tenantMinIntervalMs`, default 30 seconds; a tenant's exporter is never faster). The tenant admin sets the address, the signals and the share of traces, on the Settings page.

**The address.** https only, a host name (never an address, `localhost`, a name with no dot or one ending in `.local`), no sign-in, query or fragment. That is checked when the setting is saved and again whenever it is read. Whether the host may be reached is decided when it is used: first the platform's allowed hosts, then the guarded fetch (`PlatformLimits.exporterFetchFor`), which always refuses non-public addresses (whatever the tenant's own deny setting), connects to the address it checked, and spends the tenant's own outbound budget. So a tenant's exporter cannot be used to reach the platform's network, and a busy one cannot use more than the tenant's hourly outbound limit. Redirects are refused by the exporter itself.

**The secret.** The headers are the vault secret `TELEMETRY_HEADERS`, set with the purpose `telemetry-headers` (a new purpose: a secret kept for another purpose cannot stand in, and this one can be named by nothing else). The setting says only whether to use it, so it names no secret and cannot be pointed at another one. Saving the setting with `headers: true` is refused until the secret is in the vault for that purpose. The text is read when the exporter is built and handed to it; it is in no state, answer, log line, error, audit entry, export or store row. A secret that is not made of lines such as "Name: value" (or one bare token) is a state of its own, `bad-headers`, and nothing is sent.

**What it receives.** That tenant's telemetry and nothing else: the hub gives a tenant's scoped telemetry to the platform exporter (with `rangefinder.tenant.id`) and to that tenant's own exporter (without it). Platform-only metrics (the tenants gauge, process gauges) are refused on a tenant exporter by the exporter itself.

**What is recorded.** The platform store's `telemetry_exporters` row for the tenant: host only, enabled, sampling, signals, who set it and when, the platform admin's stop (who, when) and the counters. The audit log has `telemetry.exporter-set`, `-changed`, `-removed`, `-suspended` and `-resumed`, with the host, whether it is on, the share and the signals, and never an address path, a header or a secret. A change is audited when the record in the store differs from what the setting now says, so a restart that finds the same setting writes nothing, and a header rotation is not an event of its own (the tenant's own audit has the secret's change).

**The kill switch.** `PUT /platform-api/telemetry/exporters/:id/suspended` with `{ "suspended": true }` stops one tenant's exporter at once (the hub drops it, sending what it holds in the background) and records who and when. The tenant's setting is untouched and the tenant sees "stopped by a platform admin"; saving the setting again does not undo it. `false` lets it go again at the tenant's next request. The platform's own exporter is never touched by it.

**How it follows the setting.** No timer: when a tenant's runtime is built, and from its requests (at most every two seconds), `TenantExporterSync` reads the tenant's effective setting and the secret and brings the exporter to it (idempotent: the same input twice builds one exporter). A tenant that is let go leaves nothing running, and its exporter, which belongs to the hub, sends what it holds.

**Quotas, in all.** Per tenant: the size limits and interval above, the platform's allowed hosts, the tenant's outbound budget (each send is one outbound call) and its request limits for the Settings page itself. There is no separate count of "sends an hour".

## Not built, on purpose

- Cache hit and miss counts: the catalog entry was removed. The only caches are a tab's, in the browser, and the reporting module's, and counting them would touch code that has nothing to do with telemetry.
- The setting's own audit entries in the platform log for changes made through a file (a tenant listed in the platform file has its setting in the file; the record is made, the audit entry is not).
- gRPC, protobuf, gzip, exemplars, a disk buffer, tail-based sampling.
- A tenant's own different service name, headers kept in the file, or a second destination.
