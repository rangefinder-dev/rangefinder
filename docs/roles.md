# Roles

Three roles, and the config file alone says who has which. Nothing in the app can give anyone a role.

| Role       | May                                                                                                                                                    |
| :--------- | :----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **viewer** | Look at everything. Nothing is changed as them or for them: no move, claim, rank, note, plan, review run, decision, model call, connection or setting. |
| **member** | Everything the config switches on. This is everybody signed in, until `roles` says otherwise.                                                          |
| **admin**  | What a member may, and change settings and secrets from the app ([settings.md](settings.md)).                                                          |

Release decisions are separate: only `release.owners` may record them ([release.md](release.md)), and a viewer cannot, whoever they are.

## Config

```yaml
admins:
  - ann@example.com # the existing list: by address
roles:
  defaultRole: member # or viewer: everyone not named below can only look
  viewers: [vic@example.com]
  members: [mo@example.com] # only worth listing when defaultRole is viewer
  viewerGroups: [readers]
  memberGroups: [builders]
  adminGroups: [rangefinder-owners]
identity:
  # ... as for your sign-in, and, when roles names groups:
  claims:
    groups: groups # the claim of the sign-in that lists a person's groups
```

A person's role is the first of these that fits:

1. **admin**: their address is in `admins`, or one of their groups is in `roles.adminGroups`.
2. **viewer**: their address is in `roles.viewers`, or a group is in `roles.viewerGroups`.
3. **member**: their address is in `roles.members`, or a group is in `roles.memberGroups`.
4. Otherwise `roles.defaultRole`.

So a person in a viewer group and a member group is a viewer: where two lists disagree, the one that holds back wins. Admin comes first because listing someone as admin is deliberate.

## Where the groups come from

From a claim of the signed assertion or ID token, named by `identity.claims.groups`, with any identity kind except `local` (which has one person, and refuses `roles`). The claim may be a list of names or one name. Only the groups that `roles` mentions are kept, so a person who is in two hundred groups at the provider costs nothing. With `identity.kind: oidc` the kept groups are in the session cookie, so a change of someone's groups at the provider shows when they next sign in (up to `sessionHours`); with a proxy or load balancer it shows on their next request.

## What an address is worth

An address makes someone an admin, or a member when the default is viewer, only when the sign-in vouches for it (`email_verified: true`), unless `identity.adminsNeedVerifiedEmail` is switched off. An address that makes someone a **viewer** needs no proof, because it takes rights away: a person whose address is not vouched for must not come out better off. A group needs no proof either; it comes in the signed sign-in.

## What a viewer sees

A line at the top of every page says the role is viewer. Under it everything reads as usual. A change attempted anyway (a button that is still drawn, a request made by hand) is refused with `read_only` and nothing is done. Signing out still works.

## Checking it

`rangefinder check` says, under Identity, the default role and how many addresses and group names are listed, and says so when the default is viewer and nobody can be a member.

## Tokens are not a role

An access token ([api.md](api.md)) or a SCIM token ([scim.md](scim.md)) is a service principal, not a person, and has no role. It is never an admin and cannot be made one by `admins`, `roles` or a group: it reads the `GET` routes of `/api/v1/` that its scopes allow, and every other route refuses it. Only a signed-in admin makes, lists or revokes tokens.

## SCIM can give a role

Where your identity provider provisions people over SCIM ([scim.md](scim.md)), the groups a person is in there can give a role: `scim.memberGroups` gives member and `scim.viewerGroups` gives viewer (the file's `roles.memberGroups` and `roles.viewerGroups` count too). That role takes the place of `roles.defaultRole` for that person. It never beats a line above (an admin address, a viewer or member address list, a group from the sign-in claim), it is never admin, and where a person's groups give both, member wins. Nothing else in this page changes.

## What roles are not

They are not per-team or per-project permissions, and they do not limit what a person can read: a viewer reads whatever a member reads. The tracker and source control still decide what each person's own credential may do; roles only decide whether Rangefinder will act at all.

## Sessions and deactivation

Every signed-in person, a viewer too, can see their own open sessions on **My sessions** and end any of them (`GET /api/me/sessions`, `POST /api/me/sessions/end-all`, `POST /api/me/sessions/end`, body `{ "id" }`). That changes nothing but their own sign-in, so it is open to viewers. Admins see and end anyone's sessions, end all but their own, and deactivate or reactivate a person by address, on **Sessions and access** (`GET /api/sessions`, `POST /api/sessions/revoke`, body `{ "id" }`, `POST /api/sessions/revoke-person`, `POST /api/sessions/revoke-all`, `GET /api/people/deactivated`, `POST /api/people/deactivate`, `POST /api/people/reactivate`). An admin cannot deactivate themselves. A deactivated person's sessions end at once and their sign-in is refused with "this account has been deactivated" until an admin reactivates them. See [sign-in.md](sign-in.md).
