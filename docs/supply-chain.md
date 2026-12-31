# Supply chain: what is built, signed and checked

What Rangefinder's build produces so that a customer, a security reviewer or you can check what is in an image and where it came from. Read it with [security-adapters.md](security-adapters.md) (the security review) and [deploy.md](deploy.md) (running the image).

**Honest status.** The workflows and scripts below are written and their pull-request-safe parts run in CI. The signing, attestation and release steps have never run against the real registry: they run only when a version tag is pushed, and nobody has pushed one since they were added. The `cosign` and `gh attestation` commands in this page are from the tools' documentation, not from a run. Treat the first tagged release as the test, and read its job log.


**Platforms.** The published image is a manifest for `linux/amd64` and `linux/arm64`, so it runs on ARM servers (for example Oracle Ampere) and Apple silicon. The release job builds the arm64 half under QEMU emulation and does not smoke-test it, because emulated start-up is too slow to test reliably: the first run on an ARM machine is its test. The `candidate-<sha>` tags it pushes first can be deleted from the registry at any time.

## What is produced

| What                                      | Where                                                                              | When                                            |
| ----------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------- |
| An SBOM of the image (CycloneDX JSON)     | workflow artifact `sbom` (file `sbom-image.cdx.json`)                              | every CI run, including pull requests           |
| An SBOM of the lockfile (CycloneDX JSON)  | same artifact (`sbom-lockfile.cdx.json`)                                           | every CI run                                    |
| A dependency audit                        | CI job `audit`: `pnpm audit --prod`, fails on high or critical                     | every CI run                                    |
| An image scan                             | CI job `image-evidence`: Trivy, fails on high or critical findings that have a fix | every CI run                                    |
| A check that base images have digests     | CI job `audit`: `scripts/pin-base-images --check`                                  | every CI run                                    |
| A keyless signature of the image          | the registry, beside the image (cosign)                                            | version tags only (job `sign` in `release.yml`) |
| A build provenance attestation            | GitHub's attestation store and the registry                                        | version tags only                               |
| The SBOM attested to the image            | GitHub's attestation store and the registry                                        | version tags only                               |
| Both SBOMs attached to the GitHub release | the release page, and workflow artifact `sbom`                                     | version tags only                               |

Nothing here needs a secret beyond the workflow's own token. Pull requests never sign, attest or push: the `sign` job runs only when the ref is a tag `v*`, it is the one job that is granted `id-token: write`, and a test (`packages/compose/src/supply-chain.test.ts`) fails if that changes.

## Checking an image you were given

Use the image's digest, not a tag: a tag can move. Replace `OWNER/REPO` with the repository the image was built from and `TAG` with the version tag (for example `v1.2.3`).

```sh
IMAGE=ghcr.io/OWNER/REPO
DIGEST=$(docker buildx imagetools inspect "$IMAGE:1.2.3" --format '{{.Manifest.Digest}}')

# 1. The signature: made by this repository's release workflow, for that tag, through GitHub's identity provider.
cosign verify "$IMAGE@$DIGEST" \
  --certificate-identity "https://github.com/OWNER/REPO/.github/workflows/release.yml@refs/tags/TAG" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com

# 2. The build provenance: which commit and which workflow built it.
gh attestation verify "oci://$IMAGE@$DIGEST" --repo OWNER/REPO

# 3. The SBOM attestation (the predicate type is CycloneDX).
gh attestation verify "oci://$IMAGE@$DIGEST" --repo OWNER/REPO \
  --predicate-type https://cyclonedx.org/bom
```

A good answer from each says the signer is the release workflow of that repository at that tag. If the identity names a branch, another workflow or another repository, do not run the image. Verification needs network access to GitHub and Sigstore, or the bundles mirrored inside your network.

## Reading the SBOM

The files are CycloneDX JSON. Each entry under `components` has a name, a version and a package URL (`purl`); `dependencies` shows which component needs which.

- `sbom-lockfile.cdx.json` lists what `pnpm-lock.yaml` fixes: the dependencies the code is built from, including build and test tools. It answers "do you use package X".
- `sbom-image.cdx.json` lists what is in the built image: the operating system packages (the base image, `git`, `ca-certificates`) and the production npm packages. It answers "is version X of a library in the image I run".

To ask a question of a file: `jq -r '.components[] | "\(.name) \(.version)"' sbom-image.cdx.json | sort`. To check it against a vulnerability database use any CycloneDX-aware scanner, for example `trivy sbom sbom-image.cdx.json`.

An SBOM lists what was found by a scanner reading package files. It is not proof of absence: software copied in without a package manager does not show up (the image has none).

## Base images by digest

The Dockerfile names its base image as `node:26-slim@sha256:...`: the tag for people, the digest for the build. A digest names exact bytes, so a rebuild next month starts from what was reviewed today. CI fails (job `audit`) for a `FROM` line with no digest.

**One thing the owner must run once.** The digests could not be looked up where this was written (no network), and none was guessed. Until the pin is run, the Dockerfile carries the line `# base-image-pins: pending`, and the check prints a notice instead of failing. With network access to the registry and Docker installed:

```sh
scripts/pin-base-images       # resolves each FROM line, rewrites it, removes the pending line
git diff Dockerfile           # read it
scripts/pin-base-images --check
```

To refresh later, Dependabot's `docker` ecosystem (`.github/dependabot.yml`, weekly) opens a pull request when the tag's digest moves; or run `scripts/pin-base-images` after replacing the digest on a line with nothing (delete the `@sha256:...` part). CI builds and scans the pull request like any other.

## Actions pinned by commit

Every action in the workflows is pinned by a full commit SHA with its version in a comment, and Dependabot's `github-actions` ecosystem keeps them current. The SHAs of the four actions added with this work (Trivy, cosign-installer, attest-build-provenance, attest-sbom) were read from the public tag lists of their repositories, not from a release page; check the commit if it matters to you.

If an action has to be added where its SHA cannot be looked up, put `owner/repo@ref` on `.github/action-pins-pending.txt` and the word `pending SHA pin` in a comment on its line: a test fails for an action that is neither pinned nor listed. Later, with network access and `gh` signed in, `scripts/pin-actions` rewrites each listed action to its SHA and empties the list. The list is empty now.

## Vulnerability gates and the allowlist

Two gates, both fail the build:

- **`audit`**: `pnpm audit --prod --json`, read by `scripts/audit-gate.mjs`. Any high or critical advisory fails, unless it is on `security/audit-allowlist.json`. If the audit output cannot be read, the gate fails rather than pass.
- **`image-evidence`**: Trivy over the built image, high and critical only, and only findings that have a fixed version (`ignore-unfixed`). Anything on `.trivyignore.yaml` is skipped.

To carry a finding you have looked at and decided to accept for now, add an entry in the pull request that does it, so a reviewer sees the decision:

```json
{
  "id": "GHSA-xxxx-xxxx-xxxx",
  "reason": "Dev tool only, the vulnerable function is never called",
  "expires": "2027-03-31"
}
```

```yaml
vulnerabilities:
  - id: CVE-2026-00000
    statement: Not reachable: the package is only in the build stage
    expired_at: 2027-03-31
```

The image scan's first run (31 December 2026) found 22 high findings, all in the `tar` package that npm carries inside the Node base image (version 7.5.22, fixed in 8.0.0). The app never runs npm or tar, so they are on `.trivyignore.yaml` until 31 March 2027 with that statement. A cleaner fix is a base image with a newer npm, or removing npm from the final image stage; neither was done here because the image was not run after such a change.

Rules: every entry has a reason and a date, the date is at most 90 days ahead, and an entry that has passed its date fails CI (`node scripts/audit-gate.mjs --check-allowlists`, a test checks it too) until someone renews it with a fresh reason or removes it. The allowlist is for decisions, not for silencing a red build: prefer updating the package or the base image. Moderate and low findings are not gated; they appear in the scan output of the Trivy step only if you change its severity.

## What is not done

- **No SOC 2, no ISO 27001, no third-party penetration test.** None has been done or started. See [security-adapters.md](security-adapters.md) for the internal reviews.
- **Signing has never run against the real registry.** The first tag will be its first run. The identity string above is derived from the workflow's path and may need adjusting after the first real signature (`cosign verify` prints what the certificate holds).
- **The base-image digests wait for the owner's one-time run** (above).
- **SLSA level.** The attestation records where and how the image was built; the repository does not claim a SLSA level.
- **No reproducible builds.** Two builds of the same commit are not byte-identical.
- **Scanners know what their database knows.** A clean scan is not a promise of no vulnerability. `pnpm install` scripts stay off (`onlyBuiltDependencies: []`).
- **Trivy downloads its vulnerability database from a public registry during the job**, so the scan needs that registry to be reachable and can be rate limited.
- The SBOM was never read by a customer's tooling; the CycloneDX output comes from Trivy as it is.

## Dependencies

No runtime dependency was added for any of this. The tools run in CI only (Trivy, cosign, GitHub's attestation actions) and are not in the image.
