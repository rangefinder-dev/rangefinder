# SCIM: provisioning people from your identity provider

SCIM 2.0 (RFC 7643 and 7644) lets your identity provider (Microsoft Entra ID, Okta and others) add people to Rangefinder, take them away and put them in groups, without anyone clicking. This page says what Rangefinder does with it, how to switch it on and how to set up each provider.

Not verified: it was written from the RFCs and from what is known of how Entra and Okta behave, and tested against stand-ins and the examples of the RFCs. **Nothing was run against a real Entra or Okta.** Where a step below names a screen or a field of a provider, it is from memory and the provider's own documentation is the authority.

## What it does and does not do

- **A person is an email address.** `userName` must be the address the person signs in with. It is the identity, it is kept in lower case and it cannot be changed once the person is made (a change is refused with `mutability`). There is no password anywhere: one sent in a request is never read, kept or returned, and the service says it does not support password changes.
- **Removing a person deactivates them.** `active: false`, a `DELETE` and a patch that sets `active` all do the same: the person is deactivated through the same path an admin's deactivation takes ([sign-in.md](sign-in.md)), so their sessions end at once and they are refused until they are let back in. Their row stays, with what the provider sent. **Nothing is ever deleted** for a person, and nothing of their work (the tracker is the source of truth for that) is touched.
- **Reactivation works.** `active: true` on a deactivated person lets them back in. The provider is the authority for the people it provisions: when it makes a person active (a new person sent as active, or one it changes from inactive to active), they are let in even if an admin had deactivated them by hand. An update that changes nothing about `active` does not undo an admin's deactivation. If you want someone kept out, deactivate them at the provider.
- **Groups give a role, only if you say so.** A group is only a name and a list of people. It gives a role only when a group name is in the list for that role (below). A group named nowhere grants nothing. A group's `DELETE` removes the group and who is in it, never a person; the people lose the role the group gave at once.
- **SCIM can never make an admin.** The roles it can give are **member** and **viewer**. Admins stay in the config file (`admins`, `roles.adminGroups`): a SCIM group named in `roles.adminGroups` gives nothing by that, and listing it in a SCIM role list gives member at most. SCIM creates no role the app does not have, and it never gives the platform admin role (the platform's admins are in the platform's own file).
- **The role takes the place of the default.** A person whose groups map to a role gets that role instead of `roles.defaultRole`. It never beats a list the file holds: an address in `admins` is an admin, and one in `roles.viewers` or `roles.members`, or a group in `roles.viewerGroups` or `roles.memberGroups` from a sign-in claim, comes first ([roles.md](roles.md)). Where a person's SCIM groups map to both roles, **the higher role wins** (member over viewer). This differs on purpose from the sign-in claim's rule, where the role that holds back wins.
- **It is not a sign-in.** The people it makes still sign in the way you set up ([sign-in.md](sign-in.md)). It adds and removes them and sets their role.
- **It writes nothing outside Rangefinder.** It never moves a ticket, approves or merges anything, and it never calls your tracker, source control or identity provider.

## Switching it on

SCIM is **off** until you switch it on.

- One server, one config file:

  ```yaml
  scim:
    enabled: true # off unless set
    maxPeople: 5000 # the most people active at once (also a setting); 5000 where nothing says
    memberGroups: [] # SCIM group names that give member (also a setting)
    viewerGroups: [] # SCIM group names that give viewer (also a setting)
  ```

  It needs a `store` (what the provider sends is kept there). Tokens use the same lifetime limit as access tokens (`api.tokenMaxDays`).

- A shared server (many organisations): the platform admin gives each tenant a number, **SCIM: the most people active at once**, on the tenant's page (`PUT /platform-api/tenants/<id>/limits` with `scimPeople`). A tenant with no number has no SCIM, whatever its own file says. A tenant's admin can only lower the number (the setting `scim.maxPeople`) and can never raise it. The Usage page shows each tenant's switch and number.

The settings an admin may change in the app are `scim.memberGroups`, `scim.viewerGroups` and `scim.maxPeople` ([settings.md](settings.md)). Whether SCIM is on at all is never one of them.

## The page

Admins have a **SCIM** page in the menu. It shows whether SCIM is on (and who decides if not), the address to give the provider, how many people and groups were provisioned (active and deactivated), when the provider last changed anything, the SCIM tokens (make and revoke), the two group lists and the groups the provider has sent with the role each gives now.

## The token

The provider authenticates with a bearer token of its own kind: `rfs_<id>_<secret>`. It is not an access token ([api.md](api.md)) and the two cannot be swapped: a SCIM token is refused on `/api` (`token_kind_mismatch`), and an access token (`rft_`) is refused on `/scim`. A token is made and revoked by a signed-in admin on the SCIM page, is **shown once**, and only its SHA-256 is kept. It has a label, an **expiry that is required** (365 days at most), a rate (600 a minute unless set) and a single scope, `scim:provision`. At most five SCIM tokens may be active at once, so one can be replaced before the old one is revoked. It is never in a log, an error, the audit log or an export. Make the token, copy it into the provider, and when it expires make another and revoke the old one.

Only the `Authorization: Bearer` header is read on `/scim/v2`. A signed-in person's session cookie is not a credential there.

## Setting up Microsoft Entra ID

In words, from memory (unverified): in the Entra admin centre, add an enterprise application for your own app (a "non-gallery" application), open its **Provisioning** page and set the mode to **Automatic**. Under **Admin credentials** give the **Tenant URL** as the address the SCIM page shows (it ends in `/scim/v2`) and the **Secret token** as the SCIM token, then press **Test connection**. In the attribute mappings for users, map the user's principal name or email address to `userName` (it must be the address the person signs in with) and keep `active` mapped to the account's enabled state. In the mappings for groups, map the group's name to `displayName` and its members to `members`. Assign the people or groups to the application (provisioning only sends who is assigned), switch provisioning **On** and wait for the first cycle. Then, in Rangefinder, put the group names that should give a role into the two lists on the SCIM page.

## Setting up Okta

In words, from memory (unverified): in the Okta admin console, add an application integration, open its **Provisioning** tab and choose **SCIM**. Enter the **SCIM connector base URL** (the address the SCIM page shows), set the **unique identifier field for users** to `userName`, tick the actions you want (push new users, push profile updates, push groups), and for authentication choose **HTTP Header** and paste the SCIM token. Press **Test connector configuration**. Then, under the provisioning settings of the application, enable **Create users**, **Update user attributes** and **Deactivate users**, make sure the username sent is the person's email address, assign people and groups to the application, and push the groups you want. Then, in Rangefinder, put the group names that should give a role into the two lists on the SCIM page.

## What the providers send, and what is tolerated

Entra and Okta each speak SCIM a little differently from the RFC and from each other. These are handled, and each has a test:

| What is sent                                                                                                            | What Rangefinder does                                                                                                                                                                                                              |
| :---------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| PATCH operation names in any casing (`Add`, `Replace`, `Remove`, `REPLACE`)                                             | Read without regard to case. Anything that is not add, replace or remove is refused                                                                                                                                                |
| `active` as the text `"True"` or `"False"` (Entra), or `true` or `false`                                                | Read as a yes or no, in any casing. Anything else (`"maybe"`, `1`) is refused with `invalidValue` and changes nothing: a value that is not clearly a yes never switches a person off or on                                         |
| PATCH with no `path` and a `value` object (`{ "active": false }`, Okta)                                                 | Each key of the object is set as if it had its own path. A key may be dotted (`name.givenName`) or begin with the core schema name                                                                                                 |
| A filter with the value in quotes: `userName eq "ann@example.com"`                                                      | Found, whatever the casing of the attribute name, of `eq` and of the address, and with extra spaces. Only `userName eq` for people and `displayName eq` for groups are supported; any other filter is refused with `invalidFilter` |
| `externalId`                                                                                                            | Stored and shown back. **Never trusted for identity**: nothing finds, links or deactivates a person by it, and a filter on it is refused                                                                                           |
| Attributes Rangefinder does not keep (`emails`, phone numbers, the enterprise extension, `title`, `groups` on a person) | Skipped without an error, because providers send many. `password` is skipped and never kept                                                                                                                                        |
| `members[value eq "id"]` as the path of a group `remove`, a `remove` of `members` with a list, or alone                 | Take that one person out, those people out, or everybody out of the group                                                                                                                                                          |
| A `PUT` that leaves `active` out                                                                                        | Leaves it as it was (a `POST` that leaves it out makes an active person)                                                                                                                                                           |
| A content type of `application/json` or `application/scim+json`, or none                                                | The body is read as JSON either way. Answers are `application/scim+json`                                                                                                                                                           |

Not supported, and said so in `ServiceProviderConfig`: bulk, sort, entity tags and password change. A filter other than the two above, `attributes` and `excludedAttributes` are not supported (the whole resource is always sent).

## The endpoints

Under `/scim/v2`, all with the token, none with a parameter anywhere but last in its path:

| Route                                                                                              | What                                                                          |
| :------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------- |
| `GET /ServiceProviderConfig`, `/ResourceTypes`, `/ResourceTypes/{id}`, `/Schemas`, `/Schemas/{id}` | What is supported                                                             |
| `GET /Users` (`filter`, `startIndex`, `count`), `GET /Users/{id}`                                  | List and read. `count` is at most 200                                         |
| `POST /Users`, `PUT /Users/{id}`, `PATCH /Users/{id}`                                              | Make, replace, change. A taken address is `409 uniqueness`                    |
| `DELETE /Users/{id}`                                                                               | **Deactivates**, answers `204`. The person stays                              |
| `GET /Groups`, `GET /Groups/{id}`, `POST`, `PUT`, `PATCH`, `DELETE /Groups/{id}`                   | The same for groups. A member is given by the SCIM `id` of a person made here |

Errors are the RFC 7644 error object (`schemas`, `status`, `scimType`, `detail`), in `application/scim+json`, with fixed words: an error never repeats what was sent. `401` has `WWW-Authenticate: Bearer`; `429` has `Retry-After`; every answer to a token carries `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`. The OpenAPI document is for the read API only ([api.md](api.md)); SCIM is described by its own `ServiceProviderConfig`, `ResourceTypes` and `Schemas`.

| Status | `scimType` or code                                                                        | Meaning                                                                                    |
| :----- | :---------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------- |
| 400    | `invalidSyntax`, `invalidValue`, `invalidPath`, `invalidFilter`, `mutability`, `noTarget` | The request could not be read, or asked for what is not allowed                            |
| 401    |                                                                                           | No valid token, or it is revoked or expired                                                |
| 403    |                                                                                           | SCIM is off here, a token of the wrong kind or scope, or the most active people is reached |
| 404    |                                                                                           | Nothing there                                                                              |
| 409    | `uniqueness`                                                                              | The address or the group name is taken                                                     |
| 413    |                                                                                           | The body is over 2 MB                                                                      |
| 429    |                                                                                           | Over the token's rate, or too many unknown tokens sent                                     |

## The history

These acts are in the audit log ([audit-log.md](audit-log.md)), in the same hash chain as the rest, never with a secret: `scim.token-created`, `scim.token-revoked`, `scim.user-provisioned`, `scim.user-deactivated`, `scim.user-reactivated` and `scim.group-mapped`. The first use of a SCIM token is `token.first-used`, as for an access token. Deactivating and reactivating also write `person.deactivated` and `person.reactivated`, as an admin's act does, and ending sessions writes its own rows. Who did it is shown as "SCIM token" with the token's label. A change of a person's name or other details is not written (the page shows when the provider last changed anything).

## Storage

Store schema version 10 (SQLite and Postgres) adds three tables: the people, the groups and who is in each. Nothing in them is a secret. The store is brought up to date when it is first opened by this version, and an older Rangefinder refuses a store written by this one.

## What is not covered

- Nothing was run against a real Entra or Okta, or any other provider.
- Postgres: the tables and statements are the ones SQLite runs, and the Postgres variant is exercised only by CI where a database is available.
- Bulk, sorting, entity tags, password change and filters beyond `eq` on the names above.
- Platform-level SCIM (for the platform admins themselves): the platform admin console has its own sign-in.
- A change of `userName` (a changed address at the provider): refused, so that the identity cannot move. The person must be deactivated and made again under the new address.
