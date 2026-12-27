# Security

Rangefinder holds no ticket, document or code data of its own: it reads the tracker, the document store and source control, and writes only as a signed-in person, with that person's own credential. It can hold sign-in connections and an encrypted store (see [docs/settings.md](docs/settings.md) and [docs/oauth.md](docs/oauth.md)).

## Reporting a vulnerability

Please report it privately, using GitHub's "Report a vulnerability" on this repository's Security tab (private vulnerability reporting). Do not open a public issue for it. Say what you found, how to reproduce it, and what it lets someone do.

## Please never put in an issue, a pull request or a test

Real tokens, passwords, keys, hostnames, project keys or repository names from a system you work with. Real settings belong outside the repository, or in `config/local/`, which is ignored by git.

## What has been reviewed

The adapters, the supply chain and the container image: [docs/security-adapters.md](docs/security-adapters.md). Several organisations in one server: [docs/design/multi-tenancy.md](docs/design/multi-tenancy.md).

## Status

Rangefinder's adapters for Jira, GitHub, Confluence, chat and identity proxies have been tested against stand-ins only, not against the real systems. Treat it as pre-release software.
