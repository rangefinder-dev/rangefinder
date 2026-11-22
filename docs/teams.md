# Posting to Microsoft Teams

Rangefinder can post the walk-the-board summary into a Teams channel as a card: a title, the one sentence that matters most, the columns as a short table, and short lists whose items link to the slice in Rangefinder. It posts and does nothing else. It cannot read the channel, mention anyone or post anywhere else.

> **Not yet tried against a real channel.** The message Rangefinder sends follows Microsoft's published format for Workflows webhooks and Adaptive Cards. It has not been posted to a real Teams channel. Set it up in a test channel first, look at the card on the desktop and on a phone, and only then point it at the team's channel. The names of the menus below are also as Microsoft published them and may have moved.

> **Not yet wired in.** This page describes the Teams notifier package. Until the `teams` kind is accepted in a deployment's config, use the `webhook` notifier described in [configuration.md](configuration.md).

## Why a workflow

The old way, an "Incoming Webhook" connector on the channel, was switched off by Microsoft in May 2026. The supported way to post into a channel without registering an app is a workflow in the Workflows app (Power Automate) that starts when a web request arrives and posts a card.

## Setting it up

1. In Teams, open the channel. Choose the three dots beside its name, then **Workflows**.
2. Pick the template **Send webhook alerts to a channel**. If you would sooner build it yourself, make a workflow whose trigger is **When a Teams webhook request is received** and whose one step is **Post card in a chat or channel**.
3. Confirm the team and the channel, and create the workflow.
4. Teams shows the workflow's address. Copy it. It is long and ends in something like `&sig=...`.
5. Put the address in an environment variable where Rangefinder runs, for example `RANGEFINDER_TEAMS_WEBHOOK`. Keep it with your other secrets.
6. Name the variable in the config. The name goes in the file. The address never does.

```json
"notifier": { "kind": "teams", "urlEnv": "RANGEFINDER_TEAMS_WEBHOOK" }
```

| Setting     | Meaning                                                                                   |
| :---------- | :---------------------------------------------------------------------------------------- |
| `kind`      | `teams`.                                                                                  |
| `urlEnv`    | The **name** of the environment variable holding the workflow's address. Not the address. |
| `timeoutMs` | How long to wait for Teams to answer. Default 10000, at most 60000.                       |

Any other setting is refused. If you paste the address where the name belongs, the config is refused without the address being shown.

## The address is a secret

Anyone who has the address can post to the channel. Treat it like a password.

- Rangefinder reads it from the environment and never writes it to a log or an error message. A failure says "Teams answered 403" or "Teams could not be reached: the request timed out", and nothing about where it was sent.
- It must be an `https` address with no user name or password in it.
- If it leaks, delete the workflow and make a new one. That is the only way to change the address.

## What to expect

- **The message comes from the Workflows bot.** Its name and icon cannot be changed. The card's title says what it is.
- **The workflow belongs to the person who made it.** If that person leaves, or their account is switched off, the workflow stops and the messages stop with it. Have someone who will be around make it, or add a second owner to the workflow in Power Automate.
- **Private channels need the workflow to post as a user.** The bot cannot post into a private channel. In the "Post card in a chat or channel" step, set "Post as" to **User**. The card then appears under the name of the workflow's owner.
- **One try, never two.** Rangefinder sends each message once. If Teams does not answer in time, the message is not sent again, because it may have arrived and a second copy is worse than a missing one.
- **"Sent" means the workflow took it.** Teams answers as soon as the workflow starts. If the workflow then fails to post the card, Rangefinder cannot know. The workflow's run history in Power Automate shows what happened.

## What the card shows

- The title in bold, then the headline.
- The facts, such as each column and its count. At most 10.
- Up to 6 short lists of up to 10 items each. An item that names a slice links to it in Rangefinder.
- One button, such as "Open the board".

A message with no card is sent as plain lines of text, at most 30, so it still arrives.

Teams refuses a message larger than about 28 KB. Rangefinder keeps the whole message under 25,000 bytes. If a card would be larger, items are left off the end of the longest lists and the list says "and 3 more".

## Ticket titles cannot play tricks

The text in a card comes from your tracker, where anyone can write a ticket title. A card reads some Markdown, so a title written as a link, an image or a mention could otherwise show up as one in your channel.

Rangefinder stops that by swapping each character that means something in Markdown for one that looks alike and means nothing. A title of `[urgent] **fix** login` appears as `❲urgent❳ ∗∗fix∗∗ login`. A web address written in a title appears as text and is not a link. Characters that reverse the direction of text are removed.

The only links in a card are the ones Rangefinder makes itself, from the address of a slice or of the board, and only when that address is `https`.

One thing Rangefinder cannot rule out: some phones turn anything that looks like a web site name, an email address or a phone number into something you can tap, whatever the message says. Look at the card on a phone when you test it.

## If nothing arrives

| What you see                              | What to check                                                                                          |
| :---------------------------------------- | :----------------------------------------------------------------------------------------------------- |
| "The environment variable ... is not set" | The variable named by `urlEnv` is missing where Rangefinder runs.                                      |
| "must hold an https URL"                  | The variable holds something other than the workflow's address.                                        |
| "Teams answered 400"                      | The workflow did not accept the message. Check that its step is "Post card in a chat or channel".      |
| "Teams answered 401", "403" or "404"      | The address is wrong or the workflow was deleted or switched off. Copy the address again.              |
| "Teams answered 429"                      | Too many messages in a short time. Rangefinder does not try again; the next scheduled message will.    |
| "Teams could not be reached"              | The network between Rangefinder and Microsoft. The words after the colon are the network's own reason. |
| No error, and no card                     | Open the workflow's run history in Power Automate. A private channel needs "Post as: User".            |
