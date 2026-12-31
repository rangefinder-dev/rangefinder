---

title: People, tokens and the audit log
summary: Sessions a person can end, a second-factor rule, SCIM from your identity provider, read-only access tokens, and an audit log that checks itself.
---

{{name}} keeps who may do what small and visible. Everything here is off or quiet until you set it, and none of it can move a ticket or approve anything.

## Sessions and a second factor

The server keeps a record of each sign-in. A person sees and ends their own on **My sessions**. An admin sees every open session on **Sessions and access**, ends one, ends all but their own, and deactivates a person: their sessions end at once and they cannot sign in until reactivated. A session has a lifetime and an idle time, bounded on a shared server by the platform. With `identity.requireMfa`, a sign-in is refused unless the provider says a second factor was used. That last part has not been tried against a real provider ([sign-in](doc:sign-in)).

## SCIM from your identity provider

Microsoft Entra ID or Okta can add, change and remove people and groups over SCIM 2.0, with a token of its own kind that an admin makes on the **SCIM** page. Removing a person deactivates them and keeps the row. A group gives member or viewer only where you named it, and never admin. Off unless you switch it on. Not run against a real Entra or Okta ([scim](doc:scim)).

## Access tokens and a read API

An admin makes read-only tokens on the **Access tokens** page, for a script or a dashboard. A token is shown once, expires, has a rate and can be limited to source ranges. It works only on the `GET` routes of `/api/v1/` and is refused anywhere else. The API has an OpenAPI 3.1 description. Off unless you switch it on ([api](doc:api)).

## The audit log

A fixed list of acts (sign-in, sessions ended, people deactivated, settings, secrets and connections changed, a ticket moved by a person, downloads of the log), each row chained to the one before by a hash. **Check now** on the **Audit log** page, or `{{command}} audit-log verify`, names the first broken row. Rows are kept for a number of days you set, can be downloaded as CSV or JSON, and can be sent to a signed webhook of your own. A row never holds a setting's value, a secret or ticket text ([audit-log](doc:audit-log)).

## What is not proved

All of it was tried against stand-ins and none against a real provider, client or receiver. The [first contact](doc:first-contact) page says what to try first, in order.
