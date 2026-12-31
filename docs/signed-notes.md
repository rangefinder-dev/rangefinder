# Signed notes

Rangefinder keeps its records as comments on tickets: release decisions, proof, plans, flag steps, the specification, documentation checks and the gate log. Each is a comment written by Rangefinder's own account in the tracker. Anyone who may edit that comment can change its words, and it still says Rangefinder's account wrote it.

**Signed notes** let Rangefinder tell its own writing from an edit. Each note it writes carries a signature, and the slice's page says whether each note is still as Rangefinder wrote it. It is off by default, and it is advice: a note that fails the check is still shown, still counts and is still replaced as usual.

The reasons, the threat model and what it does not do are in [design/signed-notes.md](design/signed-notes.md).

Works with Jira Cloud, Jira Server and Data Center, and Azure Boards. The sample data (`tracker.kind: memory`) has nothing to edit it and is not signed.

## What you see

On a slice's page, under History, **Who wrote the notes** lists each of Rangefinder's notes on the ticket by its kind, with one of four states:

| State                                    | What it means                                                                                                                                      |
| :--------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------- |
| Written by Rangefinder                   | The note is as Rangefinder wrote it, on this ticket.                                                                                               |
| Edited since Rangefinder wrote it        | Its words are not the ones Rangefinder signed. Read it as what a person has since written. A note copied from another ticket reads this way too.   |
| Written before signing was on            | There is no signature: it was written when signing was off, so nothing says whether it has been edited. It is signed the next time it is recorded. |
| Signed with a key that is no longer held | The note names a key that this deployment does not hold, so it cannot be checked. This is not a finding that it was edited.                        |

Nothing is drawn while signing is off, and nothing is asked of the server, so a deployment that never turns it on sees no change.

**Gate comments are a person's own and stay unsigned.** A comment written when a move broke a gate is written by the person with their own Jira connection, not by Rangefinder's account ([gate-log.md](gate-log.md)). Rangefinder does not hold a key for a person, so it neither signs those nor says it wrote them. The page counts them apart.

**The Setup check** says whether signing is on, which key signs and which keys are held for checking, and, for the first slice it reads, how many of its notes are in each state. It never reports a state as a problem with the setup.

## Turning it on

1. Make a key, once. Any secret of at least 32 characters will do: `openssl rand -base64 32`.
2. Keep it where the other secrets are kept: an environment variable (single tenant), or a secret saved under Settings, Secrets (a tenant of a shared server; see below).
3. Name it in the config file, under the tracker:

```yaml
tracker:
  kind: jira # or jira-server, or azure-boards
  # ...
  writes: { enabled: true }
  noteSigning:
    keyEnv: RANGEFINDER_NOTE_KEY # the NAME of the secret that holds the key, never the key
    keyId: k1 # written into each signature so a note says which key signed it (default k1)
    previous: [] # keys that no longer sign but still check: see "Changing the key"
```

4. Open Settings and turn on **Sign the notes Rangefinder writes** (tier 2: an admin can change it without a redeploy; see [settings.md](settings.md)). The file's own value is `noteSigning.enabled: false`.

From then on, each note Rangefinder writes carries a signature. **Notes written before are not changed**: they read as "written before signing was on", and are signed the next time they are recorded. Turning it off stops signing new notes and removes the section from the page; notes already signed keep their signature line, and it is taken off when they are next written.

A key that is named and not set, or is shorter than 32 characters, stops the tracker being built, with a message that names the variable. It never says what the variable held.

The setting appears on the Settings page only where the file names a key under `tracker.noteSigning` and the tracker is Jira, Jira Server or Azure Boards. Otherwise the page says why it does not apply.

### On a shared server

Each tenant has its own key. `keyEnv` is read as every secret name is: from the tenant's own vault first, then from what the platform passed the tenant ([multi-tenancy.md](multi-tenancy.md)). The vault is write-only: a key can be set and replaced and never read back, and it is never shared with another tenant. A tenant sets the secret under Settings, Secrets (saved with the purpose "other") and names it in its tracker's `noteSigning.keyEnv` in its config.

## Changing the key

1. Make a new key and give it a new id (`k2`).
2. Set `keyEnv` and `keyId` to the new key, and move the old one into `previous`:

```yaml
noteSigning:
  keyEnv: RANGEFINDER_NOTE_KEY_2
  keyId: k2
  previous:
    - { id: k1, keyEnv: RANGEFINDER_NOTE_KEY }
```

3. Restart (or, on a shared server, save the tenant's settings). Notes signed with `k1` still read as "written by Rangefinder". New and re-recorded notes are signed with `k2`.
4. When enough notes have been recorded again, or when the old key is thought to be exposed, delete it from `previous`. Notes still signed with it then read as "signed with a key that is no longer held".

If a key is exposed, anyone who has it can forge a signature. Replace it, and remove it from `previous` at once. Notes it signed then read as "no longer held", which is true: they cannot be trusted any more than a note with no signature.

## What a signature covers

The ticket's key, the kind of note, and the note's words (including the line that says who it was recorded for, and, for a slice shown from several stories, the line that names its slice). So:

- A change to a word, a number or a name reads as an edit.
- A note copied onto another ticket, or made to stand as another kind of note, reads as an edit: the ticket and the kind are signed.
- A change to spacing alone does not read as an edit. Trackers store text in their own ways and may reflow it.

**What it cannot see.** A note replaced by an older, valid version of itself on the same ticket still reads as written by Rangefinder. A signature line taken off a note leaves it reading as "written before signing was on". A deleted note reads as no note, as before. Anyone who holds the key can forge. These limits are the reasons it is advice and not a gate: see [design/signed-notes.md](design/signed-notes.md).

## What it asks of the tracker

Signing adds one line to each note and nothing else to what is written. Reading the states is one pass over the ticket's comments, asked only by the slice's page and the Setup check, and only while signing is on. It only reads. It was written against the stand-ins for Jira Cloud, Jira Server and Azure Boards, and **has not been run against a real tracker**: whether a real tracker stores the note's text back as it was given is the part to watch on first use. The signature tidies spacing for that reason.
