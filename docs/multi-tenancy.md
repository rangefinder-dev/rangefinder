# Serving several organisations

One deployment can serve many organisations ("tenants"), each with its own Jira, GitHub and Confluence connections, settings, secrets, admins and sign-in, and strict walls between them. The reasoning is in [design/multi-tenancy.md](design/multi-tenancy.md). **A deployment with one config file is unchanged, and never needs anything here.**

What is built so far: the platform config file, the platform store, the `tenants` commands, and the move of an existing deployment in as a tenant. There is no platform admin page or API yet: tenants are made and changed from the command line.

## Choose one mode

| Mode          | You give                                 | What it is                                                                                  |
| :------------ | :--------------------------------------- | :------------------------------------------------------------------------------------------ |
| Single tenant | `--config` (or `RANGEFINDER_CONFIG`)     | The config file is the one tenant "default", and answers every host name. As it always was. |
| Many tenants  | `--platform` (or `RANGEFINDER_PLATFORM`) | A platform config file lists the tenants. Each is found by the host name of the request.    |

Giving both is refused: a platform file lists each tenant's own config file, so there is nothing for a second one to mean.

## The platform config file

YAML or JSON, like the config file.

```yaml
server: { host: 0.0.0.0, port: 4400 } # as server in a config file; the tenants' own server settings are not used
maxHeld: 50 # tenants held in memory at once; the one idle longest is let go (default 50)
store: # the platform store (below); leave out to serve only the tenants listed here
  path: /var/lib/rangefinder/platform.db
  keyEnv: RANGEFINDER_PLATFORM_KEY # the NAME of the variable that holds the platform key
tenants: # tenants served exactly as written here
  - id: acme # lower case letters, digits and hyphens, starting with a letter; at most 40
    name: Acme # optional
    hosts: [acme.rf.example] # lower case, no port, no wildcard
    config: tenants/acme.yaml # this tenant's own config file (relative to this file)
    passEnv: [ACME_JIRA_TOKEN] # the NAMES of platform variables this tenant may read
```

- Each tenant's config file is the ordinary config file: its connections, identity, `admins`, modules. Its `server` section is not used. A request finds its tenant by host name before anything else, and a host no tenant has gets `404 {"error":"unknown_tenant"}`. There is no fallback tenant.
- **A tenant reads only the variables in its `passEnv`**, and none of the rest of the platform's environment. If its config has a `store`, the variable named by `store.keyEnv` must be listed there. Prefer to keep a tenant's secrets in its own vault (the Settings page) and not in the platform's environment.
- The file is checked when the server starts: two tenants may not share an id, a host or a store file, and a tenant may not ask for what reaches the machine itself (`demo`, `identity.kind: local`, `plan.draft`, `plan.serverDraft`, `handoff`). The server does not start otherwise.
- Tenants listed here are changed by editing the file and restarting. They are not touched by the `tenants` commands.
- Scheduled posts (the morning board summary) are **not started for tenants** yet. In single-tenant mode they run as before.

## The platform store and the platform key

Tenants kept in the platform store (not listed in the file) are made with `rangefinder tenants import`. The store is one SQLite file, apart from every tenant's own store. It holds each tenant's id, name, status, host names and config, and **each tenant's data key, sealed**. It holds no tenant's work, settings values or secrets.

- Each tenant has its own settings store file and its own **data key**. The tenant's vault is opened with its data key only. The data key is sealed (AES-256-GCM) under the **platform key** and kept in the platform store: envelope encryption.
- The platform key is 32 bytes in base64, like a store key: `rangefinder store new-key` prints one. It is read from the variable named by `store.keyEnv` in the platform file. The key is **never written in a file, a log or an error**; only the variable's name is.
- Lose the platform key and every tenant's data key is lost with it: keep it somewhere safe, apart from the platform store.
- A tenant is given its own data key under the name its config uses for `store.keyEnv`, in its own environment. It is never given the platform key.
- Rotating the platform key is `rangefinder tenants rotate-key` (below). It seals the tenants' data keys again and touches no tenant data.

## The `tenants` commands

All take `--platform <file>` (or `RANGEFINDER_PLATFORM`).

```bash
rangefinder tenants import <config-file> --id acme --host acme.rf.example [--host more.example] [--name Acme]
rangefinder tenants list
rangefinder tenants suspend acme
rangefinder tenants resume acme
rangefinder tenants rotate-key --new-key-env RANGEFINDER_PLATFORM_KEY_NEXT [--old-key-env NAME] [--dry-run]
```

- **import** takes an existing config file in as a tenant. It needs the platform key. If the config has a `store` and the store file exists, set the old key's variable (the one `store.keyEnv` names) for this one command: it is read, **checked against the file**, and sealed under the platform key. The store file stays where it is. After this the variable is no longer needed for that tenant. If the store file does not exist yet, a new key is made and sealed. It refuses an id, host or store file another tenant has, and the same things the platform file refuses.
- The platform environment variables the config names (Jira token, sign-in secrets and so on) are recorded **by name** as the tenant's `passEnv`, and the command lists them, so that the tenant keeps working. Move them into its vault when it suits.
- **list** prints each tenant: id, status, hosts, and where it is kept. It needs no key and prints nothing of any config.
- **rotate-key** seals every tenant's data key again under a new platform key, in one transaction, then opens each one again with the new key to prove it. `--new-key-env` names the variable holding the new key; `--old-key-env` names the one holding the current key (default: the platform file's `store.keyEnv`). `--dry-run` does and checks everything and then rolls it back. Only names of variables are ever printed. Stop the server first and restart it with the new key in `store.keyEnv` afterwards. The full, tested procedure, with backups and what to do if it fails, is in [operations-multi-tenant.md](operations-multi-tenant.md).
- **suspend** and **resume** need no key. A running server sees the change on the next request, with no restart. **A suspended tenant answers `503 {"error":"tenant_suspended"}` to everything but the health check**, and keeps all its data. Its held runtime is let go at once.

### Moving a single-tenant deployment to a tenant

1. Make a platform file (a `store` and nothing else is enough) and a platform key.
2. Run `rangefinder tenants import` on the deployment's config file with the tenant's host (the one people use now) and the old store key's variable set.
3. Serve with `--platform` in place of `--config`.

People who were signed in stay signed in. For a tenant, sign-in cookies carry the tenant in their name and key, so the cookie of a deployment that was one config has a different name. Import keeps accepting the **old cookie** for one session length (`identity.sessionHours`, default 8) from the time of the import, and only for this tenant. Sessions made after the move use the tenant's own name. When the time is up the old cookie is ignored, and nothing needs to be cleaned up. `tenants list` shows until when.

## What was not checked

Everything here is checked against fakes and stand-ins. Nothing was run against a live Jira, GitHub, Confluence or identity provider, and no multi-host deployment (a wildcard certificate, a proxy sending many hosts) has been tried: that is phase 9 of the design.
