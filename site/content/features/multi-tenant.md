---

title: The multi-tenant platform
summary: One deployment serving many organisations, each with its own connections, settings, secrets, admins and sign-in, behind strict walls.
---

[[shot platform-tenants]]

One deployment can serve many organisations, called tenants. Each is found by the host name of the request and gets its own Jira (or Jira Server, or Azure Boards), GitHub (or GitLab, Bitbucket or Azure Repos) and Confluence connections, settings, store, secrets, admins, sign-in, schedule and limits.

**The platform holds no tenant's work.** Each tenant's work stays in its own Jira, GitHub and Confluence. A tenant's data is the settings and the secrets it keeps in its own encrypted store.

## The platform admin

A page and an API, on a host of their own, to make, change, suspend, resume and delete tenants. A platform admin sees names, hosts, status and health. They cannot see any tenant's work, settings or secrets. Every act is written to an append-only platform audit log.

## The walls

- **Per-tenant encryption.** Each tenant's vault has its own data key, sealed under the platform key. Rotating the platform key seals each data key again and changes nothing else.
- **Per-tenant sign-in and cookies.** Cookies are host-only, with the tenant in the name and in the key. A sibling tenant's page cannot set or replace them.
- **Per-tenant limits.** Request rates, outbound request budgets and model-call budgets are separate, so one tenant cannot starve another. A platform admin sets a tenant's own numbers and sees what each has used on the **Usage** page, and gives a tenant the right to use access tokens and SCIM by number.
- **Bounds the platform sets.** The longest session and idle time, how long the audit log may be kept and whether it may be sent on, and whether a tenant may send its own telemetry to a collector.
- **Outbound guard.** A tenant's connections are checked against a deny list of internal addresses, and the connection is pinned to the address that was checked.

The full list, with the reasoning, is in [the security model](/features/security/).

## Single tenant is unchanged

A deployment with one config file is unchanged and never needs any of this.

## Try it

[Run it locally with two hosts](doc:multi-tenant-quickstart): `*.localhost`, no Docker. To deploy, see [deploying many tenants from the image](doc:deploy-multi-tenant) and [operations](doc:operations-multi-tenant). Note the status: this was checked against fakes, in a browser, and not on a live multi-host deployment. See [status and limits](/status/).

Read more in [serving several organisations](doc:multi-tenancy).
