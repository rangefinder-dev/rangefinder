---

title: Telemetry, email and supply chain
summary: Where Rangefinder's own signals go, the few messages it sends, and what the build proves about the image you run.
---

## Telemetry

With `telemetry` set, {{name}} pushes its own metrics, traces and logs to your OpenTelemetry collector over OTLP/HTTP. A fixed list of attributes goes out, and no ticket text, names, addresses or tokens. On a shared server the platform admin sees each exporter on a Telemetry page and can stop one, and may let a tenant send its own telemetry to a collector of its own. `{{command}} telemetry test` sends one metric. Off by default. The request shapes were written from memory and never run against a real collector ([telemetry](doc:telemetry)).

## Email

Where a platform admin sets up Resend, {{name}} sends a short fixed message about a sign-up (received, approved, rejected, expired) to the address the person typed. Nothing about work. `{{command}} email test --to ADDRESS` sends one test message, only when you run it ([email](doc:email)).

## Supply chain evidence

Every CI run builds an SBOM of the image and of the lockfile, audits the production dependencies and scans the image, and fails on a high or critical finding that has a fix unless it is on an allowlist with a reason and an expiry. A version tag also signs the image with cosign, attaches a build provenance attestation and the SBOM, and attaches the SBOMs to the release. The Dockerfile can pin its base images by digest with `scripts/pin-base-images`. The signing has never run against the real registry, the digests wait for the owner, and there is no SOC 2 and no penetration test ([supply-chain](doc:supply-chain)).
