# Design: email

Status: built (this change). The Resend API shape is **from memory and untested**: no real Resend account, key or request was used in building or testing it. How to use it is in [../email.md](../email.md).

## The problem

Nothing is sent today. A person who signs up gets a page and nothing else. When a platform admin approves a waiting sign-up, rejects it, or lets it expire, the person is not told, and has to come back and look. That is the gap. It is not a wish for a mailing system.

## What is built, and what is not

Built: a small way to send **system mail**: a few fixed messages to the person who asked for something in this product, about that thing. One provider, Resend. One sender for the whole platform.

Not built, on purpose:

- **A sender of a tenant's own.** A tenant could one day send its own mail from its own domain and key. That needs a place for the tenant's key (its vault), a domain check, a per-tenant limit and a decision about who a tenant may mail. It is a follow-up. For now a tenant's config may not set `email` on a shared server (`notForSharedHosting` refuses it), and the platform's sender mails only about sign-up.
- **Tenant invites.** `signup.mode: invite` today means a shared code from an environment variable. There is no per-person invitation to send, so there is nothing to mail. If invitations to named people are added, they would come here as one more fixed message.
- **A verification email.** The address a person signs up with is already verified by the platform's sign-in (`emailVerified`). A message asking them to verify it again would add nothing. What is sent for a waiting sign-up is a confirmation that the request was received, not a link to click.
- **Digests, reminders, alerts, notifications of any work.** Never. Work state lives in the tracker. The Learn page's reminders stay in the app.
- **Another provider, attachments, templates an admin can edit, html, tracking.**

## The rules, and where each is kept

| Rule                                                                | Kept by                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| :------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Only to an address a person typed into a form of this product.      | The recipient of every system message is the address the person signed up with (their verified sign-in address, kept as the tenant's `createdBy`). `SignupNotices` takes that address and nothing else. The only other recipient is the one an admin types after `--to` in `rangefinder email test`. No code reads an address from a ticket, a document or a model, and a test reads the source to name the few files that may use the mail layer at all. |
| Never built from ticket, document or model content.                 | Fixed templates (`systemMessage`). The only values put in them are the tenant's address (a checked slug of lower case letters, digits and hyphens) and, in the approval message, its host. The organisation's **name** is free text and is not used. A value that is not what it must be makes the message `bad_message`, and nothing is sent.                                                                                                            |
| Fixed templates in plain words.                                     | Plain text, no html is built today (the port has an optional `html` field for later).                                                                                                                                                                                                                                                                                                                                                                     |
| No tracking, and no link but the product's own tenant host.         | One link, in the approval message: `https://<tenant host>/`. No pixel, no redirect link, no other address. The sign-up page is named in words, not linked.                                                                                                                                                                                                                                                                                                |
| Per-address and per-tenant limits, a daily cap, no repeats.         | `SystemMail`: at most 3 messages a day to one address (aliases folded as the sign-up quota folds them: `plusAddressing` and `ignoreDotsAt`), 5 a day about one tenant, 200 a day in all (all three set in `platform.email.limits`), and the same kind of message about the same tenant to the same address is never sent twice in a day. A message is counted when it is tried, not when it is taken, because a send that timed out may still have gone.  |
| No email on a path started by a schedule, except the expiry notice. | See below.                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| A failure never blocks sign-up.                                     | Sending is handed over and not waited for. A refusal is a value, never an error. It shows in the platform health panel and in the log, in fixed words.                                                                                                                                                                                                                                                                                                    |
| The key is never in an error, a log or the audit.                   | The key is read from an environment variable named in the file. It is checked to be one token of printable characters, and held in the adapter. Errors name the variable and never the value. The audit log has no email entry at all: nothing in it says who was mailed. The Setup check takes the key out of anything it says, bare and as a bearer value.                                                                                              |
| Every outbound call goes through the guarded fetch.                 | The adapter takes a `fetch`. The platform gives it `PlatformLimits.platformFetch()`: the deny list and a pinned connection, with no tenant's budget. The Resend address is fixed in the adapter and is not a setting, so a setting cannot point the key somewhere else.                                                                                                                                                                                   |
| No new runtime dependency.                                          | The adapter is a workspace package that uses `fetch`, `zod` (already used) and the ports. No package was added to the lockfile from outside.                                                                                                                                                                                                                                                                                                              |

### No email on a schedule, except the expiry notice

Said plainly: **the server's hourly look at waiting sign-ups removes the ones that waited too long, and that is the one scheduled act that sends a message** ("your sign-up expired"). The same message is sent when a platform admin presses Remove expired sign-ups, when `rangefinder tenants expire` is run, and when the next person signs up (each of which removes the expired ones first). Nothing else runs on a schedule and sends: the morning board summary posts to the chat notifier and not by email, the Learn reminders are shown in the app, and the Setup check never sends. A test reads the source to keep the list of files that can mail short.

The expiry notice is bounded like every other message: the per-address limit, the daily cap and the repeat rule apply to it, so a backlog of expired sign-ups cannot become a flood.

## The pieces

- **`Mailer` port** (`packages/ports/src/mailer.ts`): `send({ to, subject, text, html? })` returns `{ outcome: 'accepted' }` or `{ outcome: 'refused', reason }`. The reasons are fixed codes with fixed words (`MAIL_REFUSAL_WORDS`): the message was not well formed, no sender is set up, the provider did not accept the key, the provider refused the message, the provider asked us to slow down, the provider could not be reached, a repeat was held back, a limit is used up. There are no attachments, copies, lists or templates in the port. `mailMessageProblem` refuses a recipient that is not one plain address (a list, a name part, a line break), a subject with a line break (header injection), control characters, and a message over its size.
- **Resend adapter** (`packages/adapter-mailer-resend`): one `POST` of JSON to `https://api.resend.com/emails` with `Authorization: Bearer <key>`, `from` (with an optional display name), `to`, `subject`, `text`, optional `html` and `reply_to`. `redirect: 'error'`, a timeout (default 10 seconds), a body cap (64,000 bytes), exactly one attempt (never a retry: a timed-out send may have gone, and a retry would mail a person twice). The answer's body is never read. A refusal is chosen by the status number alone: 401 or 403 is the key, 429 is slow down, 5xx is unavailable, any other is the message refused. A network error, timeout or refused redirect is "could not be reached", with none of the error's words kept.
- **A fake** (`test-support/fake-mailer.ts`): `FakeMailer` keeps what it is handed, and `fakeResend` stands in for Resend as a `fetch` that records requests. No test reaches the network.
- **System mail** (`packages/compose/src/system-mail.ts`): the templates, the limits and the repeat rule, the health and its words. `SignupNotices` is the small interface the sign-up and platform admin code use: `received`, `approved`, `rejected`, `expired`.
- **Wiring.** `platform.email` in the platform file builds the sender (`platformMail`). `TenantSignup` tells a person their waiting request was received. `PlatformAdmin` tells them when it is approved, rejected or expired, reading the address from the tenant's record before the record is removed. An `email` section in a single config file builds the same sender for the Setup check and `rangefinder email test`.
- **Setup check** section "Email" and **platform health** line. See below.

## What is sent, to whom, and when

| When                                                     | To                       | Kind                                      |
| :------------------------------------------------------- | :----------------------- | :---------------------------------------- |
| A sign-up in `approval` mode is made and waits           | The person who signed up | `signup-received`                         |
| A platform admin approves it (page or `tenants approve`) | The same person          | `signup-approved`, with the tenant's link |
| A platform admin rejects it                              | The same person          | `signup-rejected`                         |
| It waited longer than `pendingTtlDays` and is removed    | The same person          | `signup-expired`                          |
| An admin runs `rangefinder email test --to ADDRESS`      | The address typed        | `test`                                    |

`open` mode makes the tenant at once and sends nothing: the person is already looking at it. A tenant a platform admin made by hand has no sign-up person and sends nothing. In a single-tenant deployment there is no sign-up, so no system message is sent yet: the `email` section there is for the Setup check and the test command, and for the messages that will come when something there needs one.

## Single tenant

The `email` section of the config file (same shape as `platform.email`) builds the sender. It is used by the Setup check and `rangefinder email test`. No system message is sent in a single-tenant deployment today, so setting it does not make anything start sending. This is deliberate, and said in the Setup check.

## Setup check and health

- **Setup check, "Email"** (single-tenant, only when `email` is set): whether the key's variable is set and looks like a key, and the sender address is set. **Whether Resend accepts the key and the sender address is "not known"**, because this page sends nothing and Resend is not known to offer a read-only call that works for every key (listing domains needs a key with more than sending rights, so using it would call a working sending-only key broken). The page says to run `rangefinder email test --to ADDRESS`, which sends **one** fixed test message only when an admin runs it by hand, and says only that the provider took it, never that it reached an inbox.
- **Platform health panel** (`GET /platform-api/health`, the `notes` list): a line when the key's variable is missing, and a line when the last send could not be made, in fixed words. Email left out is a choice and shows nothing.

## What is not remembered

The counts (per address, per tenant, per day, repeats) are kept in the process, not in the platform store. A restart forgets them, and the `tenants approve`, `reject` and `expire` commands are separate processes, each with its own counts. The worst case is that a person is told twice in a day after a restart, and the events that cause a message happen once (a tenant is approved once). Keeping the counts in the platform store is a follow-up.

## Unverified

The Resend request shape (URL, bearer key, `from`, `to` as a list, `subject`, `text`, `html`, `reply_to`) and its status codes are from memory and have **not** been tried against Resend or its current documentation. The first real send is the proof: run `rangefinder email test`. Nothing here sends mail to a real address in any test.
