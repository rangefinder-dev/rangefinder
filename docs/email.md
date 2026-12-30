# Email

Rangefinder can send a few fixed messages to the person who asked for something in it. Today that means one thing: telling a person what became of their **sign-up** on a deployment that serves many organisations. It is off unless you set it up, and a deployment that never does is unchanged.

> **The Resend request shape was written from memory and has not been tried against Resend.** No test sends anything anywhere. Run `rangefinder email test --to you@example.com` once after setting it up: it is the first real proof.

The reasoning, and what is deliberately not built, is in [design/email.md](design/email.md).

## What is sent

| When                                                         | To                          | What it says                                                      |
| :----------------------------------------------------------- | :-------------------------- | :---------------------------------------------------------------- |
| A sign-up in `approval` mode is made and waits               | The person who signed up    | It was received, and is waiting for a person who runs the service |
| A platform admin approves it                                 | The same person             | It was approved, with the link to the tenant's own address        |
| A platform admin rejects it                                  | The same person             | It was not approved and has been removed                          |
| It waited longer than `signup.pendingTtlDays` and is removed | The same person             | It expired and has been removed                                   |
| An admin runs `rangefinder email test --to ADDRESS`          | The address the admin typed | One fixed test message                                            |

That is all. **Nothing is sent about tickets, pull requests, releases, reviews or any work**, and nothing is sent from a model's or a document's words. The words are fixed. The only things put in them are the tenant's address (for example `acme`) and, in the approval message, its host. The organisation's name is not used, because it is free text.

`open` and `invite` sign-ups are ready at once and send nothing. A tenant a platform admin made by hand sends nothing. A single-tenant deployment has no sign-up, so it sends no system mail yet.

**The one scheduled message.** The server looks through waiting sign-ups about once an hour and removes the ones that expired. That is the **only** thing that runs on a schedule and sends an email, and it sends the expiry notice and nothing else. The same notice is sent when a platform admin presses Remove expired sign-ups, when `rangefinder tenants expire` is run, and when someone signs up (which first removes the expired ones). Nothing else on a schedule sends email: the morning board summary goes to the chat notifier, and the Learn reminders stay in the app.

## Set it up

Platform deployment (many organisations). In the platform file, under `platform`:

```yaml
platform:
  adminHost: platform.rf.example
  admins: [pat@example.com]
  identity: { ... }
  email:
    kind: resend # or none (the default): nothing is sent
    keyEnv: RESEND_API_KEY # the NAME of the variable that holds the Resend API key
    from: noreply@mail.rf.example # a sender on a domain you have verified with Resend
    fromName: Rangefinder # optional, shown beside the address
    replyTo: help@rf.example # optional; left out, replies go to "from"
    timeoutMs: 10000 # optional
    limits: # optional; these are the defaults
      perAddressPerDay: 3
      perTenantPerDay: 5
      dailyCap: 200
```

Set `RESEND_API_KEY` in the server's environment, and keep it out of every tenant's `passEnv`. It is the platform's own variable and is refused for a tenant whatever `platform.passableEnv` says. A key that is missing does not stop the server or sign-up: the health panel says which variable to set.

Verify the sender's domain with Resend first (its DNS records are yours to add; Rangefinder makes none). Then try it:

```bash
rangefinder email test --platform platform.yaml --to you@example.com
```

It sends **one** fixed test message to that address, only now, and says whether the provider took it. "Taken" means the key and the sender were accepted. It does not show that the message reached an inbox. It prints neither the key nor the address.

Single-tenant deployment. The same section, at the top of the config file:

```yaml
email:
  kind: resend
  keyEnv: RESEND_API_KEY
  from: noreply@mail.example.com
```

A single-tenant deployment sends no system mail yet, so this section serves the Setup check and `rangefinder email test --to ADDRESS` (with `--config`). A tenant on a shared server may **not** set `email`: the platform has the one sender, and a sender of a tenant's own is a follow-up.

A generic example is in [examples/multi-tenant/platform.yaml](examples/multi-tenant/platform.yaml) and [config/example.email.yaml](../config/example.email.yaml).

## What keeps it safe

- **Only to an address a person typed into this product's form.** The recipient of a sign-up message is the address the person signed up with. The test command mails the one address its admin typed.
- **One message, one address.** A recipient that is a list, has a name part (`Ada <ada@...>`) or has a line break is refused before anything is sent. A subject with a line break is refused too.
- **Limits, and no repeats.** At most 3 messages a day to one address (aliases are made alike as the sign-up quota makes them: `ada+x@` is `ada@`, and dots at Gmail), at most 5 about one tenant, at most 200 in all, and the same kind of message about the same tenant to the same address is not sent twice in a day. The counts are kept in the running process: a restart forgets them, and `tenants approve`, `reject` and `expire` are separate processes with counts of their own.
- **No tracking and no stray links.** Plain text only. The one link is the tenant's own host, in the approval message.
- **A failure never blocks.** Sending is handed over and not waited for, tried once and never retried (a retry could mail a person twice). A sign-up, an approval or a rejection goes through whatever the provider does. The failure shows in the platform health panel and in the log.
- **The key stays secret.** It is read from the variable you name, sent only to Resend as a bearer key, and never put in an error, a log, the audit log or the Setup check. Errors say what kind of thing went wrong and never quote Resend, the key or an address. The audit log records no email at all.
- **Outbound through the guard.** The call goes through the platform's guarded fetch (the deny list and a connection pinned to the address that was checked). The Resend address is fixed in the program, not a setting.

## Where you see it

- **Platform health panel** (and `GET /platform-api/health`, the `notes` list): a line when the key's variable is missing, and a line when the last message could not be sent, with the reason in fixed words: the key was not accepted, the provider could not be reached, the provider asked us to slow down, a limit is used up. Email left out shows nothing.
- **Setup check, "Email"** (single-tenant, when `email` is set): whether the variable is set and looks like a key and the sender address is set. **Whether Resend accepts the key is "not known"**: the page sends nothing, and Resend is not known to offer a read-only check that works for every key. `rangefinder email test --to ADDRESS` is the way to find out.
- **First contact:** [first-contact.md](first-contact.md) has the step.

## What was not checked

Everything is checked against stand-ins: `FakeMailer` and a fake `fetch` standing in for Resend. The request shape, the status codes, the sender-domain rules and what Resend does with a message were written from memory. No real key, account, domain or inbox was used. How a message looks in a mail program was not seen.
