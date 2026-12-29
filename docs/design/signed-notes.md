# Signed notes: design

Companion to [design.md](design.md). The user's page for the feature is [../signed-notes.md](../signed-notes.md). This page says what was decided and why, and what it does not do.

## The problem

Rangefinder keeps its records (release decisions, proof, plans, flag steps, the specification, documentation checks, the gate log) as comments on tickets. Each is a comment written by Rangefinder's own account. Anyone who may edit that comment in the tracker can change its words, and it still says Rangefinder's account wrote it. Rangefinder could not tell its own writing from an edit. `release.md` said so: "a possible later step and is not built". This builds it.

## The design, in short

- Each note Rangefinder writes carries one more line above its marker line: a signature, an HMAC-SHA256 under a key the tracker never holds.
- The signature covers the **ticket key**, the **note's kind** (its marker) and the **note's words** (everything above the signature line, including the line that says who it was recorded for and, for a slice of stories, the line that names its slice).
- On reading, Rangefinder works out one of four states for each note and says it beside the note.
- It is advice. The state never hides a note, never makes one not count and never blocks a write.
- It is off by default. A config file names where the keys are (tier 1); an admin turns signing on and off from Settings (tier 2).

## Decisions

### 1. HMAC-SHA256, not a public-key signature

HMAC-SHA256 with a secret key, from Node's own `crypto`, with no new dependency. Rangefinder is both the signer and the only verifier, so a shared secret is enough and a public-key scheme would add keys to look after for nothing. The cost is stated under "Threat model": anyone who holds the key can forge, and the key must be kept as carefully as the tracker token.

### 2. What is signed

```
rangefinder-note/1
<ticket key>
<marker>
<the words, tidied>
```

The first line names the format, so a later format cannot be mistaken for this one. The ticket key and the marker come before the words and cannot contain a line break, so the text cannot be cut differently to give the same data. The key is the one on the ticket the comment is on (the story, for a slice of stories), as the adapter holds it.

**The words are tidied before they are signed**: each line's runs of white space become one space and its ends are trimmed, runs of blank lines become one, and blank lines at either end go. Three trackers store text three ways (Jira Cloud as a document, Jira Server in a `{noformat}` block, Azure Boards as HTML), and a tracker may reflow spacing. Without this, a harmless reflow would read as an edit and the state would cry wolf until nobody looked at it. The price: **a change to spacing alone is not seen as an edit.** A change to a word, a number, a name, a line added or taken away is.

### 3. The signature line

```
rangefinder-sig: v1 <key id> <43 characters of base64url>
```

It sits directly above the marker line (`rangefinder:<kind>`), which stays the last line, so every adapter still finds a note by its last line as before. `v1` is the format. Readers take it off before they read the words, so the words, who the note was recorded for, and the slice line come back exactly as they did.

### 4. A key for each deployment, or for each tenant, held outside the tracker

The config file names the keys; it never holds one:

```yaml
tracker:
  kind: jira # or jira-server, azure-boards
  noteSigning:
    keyEnv: RANGEFINDER_NOTE_KEY # the NAME of the secret holding the signing key
    keyId: k1 # written into each signature; default k1
    previous: # keys that no longer sign but still check
      - { id: k0, keyEnv: RANGEFINDER_NOTE_KEY_K0 }
    enabled: false # the file's value of the switch; the app can change it
```

- **Single tenant:** the key is an environment variable, like every other secret ([configuration.md](../configuration.md)).
- **Platform mode:** the same name is read through the tenant's own environment, which is the tenant's own vault first and then what the platform passed it (`tenantEnv`), as the tracker's token is. A tenant's key is its own secret, kept write-only in its own vault: never shared between tenants, and not readable by the platform admin. A tenant that wants a key of its own sets the secret under Settings, Secrets (the purpose "other"), and names it in its tracker's `noteSigning.keyEnv`.
- A key is any secret of at least 32 characters (`openssl rand -base64 32` makes one). A key that is named and missing, or too short, stops the tracker being built, with words that name the variable and never hold what it held.
- The key never appears in a config export, an error, a log line, a page or a note.

### 5. Rotation: a key id on each signature, and a set of previous keys

Each signature says which key made it (`k1` above). To rotate: make a new key, give it a new id, name it as `keyEnv` and `keyId`, and move the old key into `previous`. New and rewritten notes are signed with the new key; notes signed with the old key still check out as "written by Rangefinder" while its key is in `previous`. Notes are rewritten whenever they are next recorded, so they move to the new key as they are used. To retire an old key, delete it from `previous`: the notes still signed with it then read as "signed with a key that is no longer held". That is not an accusation of an edit: it says only that the signature cannot be checked.

Key ids must be different from each other (the config is refused otherwise). At most 8 previous keys are held.

### 6. What a reader shows

| State            | Words shown                              | When                                                                                                                                                                     |
| :--------------- | :--------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `signed`         | Written by Rangefinder                   | A signature line is there, its key is held, and it matches the ticket, the kind and the words.                                                                           |
| `edited`         | Edited since Rangefinder wrote it        | A signature line is there and its key is held, and it does not match; or it is not a signature line at all; or the comment is no longer in the shape Rangefinder writes. |
| `before-signing` | Written before signing was on            | Rangefinder's own note, with no signature line.                                                                                                                          |
| `key-unheld`     | Signed with a key that is no longer held | A signature line names a key id that is not the current key or a previous one.                                                                                           |

Nothing is shown while signing is off: a deployment that never turns it on sees no change on any page.

### 7. Notes written as a person are the person's own, and stay unsigned

A gate comment (a move that broke a gate, written with the person's own Jira connection, last line `rangefinder:gate-comment`) is the person's own comment. Rangefinder never holds the key to sign in a person's name, and signing it with the deployment's key would say Rangefinder wrote what a person did. So it is **not signed, and is shown as the person's own**: the slice page counts them apart ("2 gate comments were written by a person with their own connection. They are the person's own and are never signed."). Nothing about how those comments are read changes ([gate-log.md](../gate-log.md)).

### 8. A failed check is advice

A state other than "signed" changes nothing about how the note is read, used, counted or replaced. The page shows what the note says and, beside it, how far to trust it. A person decides. It matches the rule everywhere else in Rangefinder: it points out, people decide. Reading signatures is its own request, made only where signing is on, so a failure to read them leaves the page as it was and says so in one line.

## Threat model

**Who this is for.** A person who may edit comments in the tracker, who edits a note (to approve a release, to turn a failed proof into a pass, to change who recorded a decision), or who copies a note from one ticket to another.

| Attack                                                    | Result                                                                                                               |
| :-------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------- |
| Edit the words of a note                                  | "Edited since Rangefinder wrote it". They cannot make a signature for the new words without the key.                 |
| Write a new comment that looks like a note                | Not read at all, as before: a note counts only if our account wrote it.                                              |
| Rewrite our own account's comment in the tracker's editor | Reads as "edited" unless the signature checks.                                                                       |
| Copy a valid signed note onto another ticket              | "Edited": the ticket key is signed. The same for a copy under another kind of note: the kind is signed.              |
| Replay an old valid version of a note over the new one    | **Not detected.** An old version is a valid note: it was signed for that ticket and kind. See "What it does not do". |
| Take the signature line off a signed note                 | Reads as "Written before signing was on". **This downgrade is not detected.** See below.                             |
| Hold the signing key                                      | Can forge anything. Whoever holds the key is trusted as Rangefinder is.                                              |

**What it protects.** The integrity of what Rangefinder wrote, against someone who can edit tracker comments and cannot read Rangefinder's secrets. It does not protect against the server's operators, against anyone who can read the key (the process's environment, the tenant's vault, the platform's operators for a platform deployment's own secrets), or against a compromised Rangefinder process, which signs whatever it is asked to.

**It is not an audit trail.** It says a note is as Rangefinder wrote it. It does not say who asked Rangefinder to write it (the note's "recorded on behalf of" line is Rangefinder's statement, now one it cannot be changed from), and it keeps no history.

## What it does not do

- **Replay of an older version of the same note on the same ticket** is not detected. Detecting it needs a counter or a time inside the signature and somewhere to keep the latest, which Rangefinder, which keeps no state, does not have. The tracker's own history shows that a comment was edited, and when.
- **Taking the signature line off** makes a signed note read as "written before signing was on". A note cannot tell that it once had a signature. A later step could name a date from which every note must be signed (`signedFrom`), and read an unsigned note last written after it as edited. It is not built, because the tracker's "last written" time is the tracker's word, and it is not decided here whether to trust it for this.
- **Deleting a note** is not detected, signed or not. A deleted note reads as no note, as it always did.
- **Spacing-only edits** are not seen (decision 2).
- **A note a person wrote with their own connection** is not signed (decision 7).
- **Release issues, features and the memory (sample) tracker.** Every note the Jira Cloud, Jira Server and Azure Boards writers write through `upsertNote` (and, on Jira Cloud, `upsertItemNote`, `upsertFeatureNote` and the release-issue notes) is signed. The sample tracker holds notes in memory, with nothing to edit them, and is not signed.
- **Slices shown from several stories** (`tracker.platformStories`): the notes of such a slice are signed like any other, and each is verified on the story it is on. The slice page shows the notes on the key it is shown under; a note on another of its stories is not listed there.
- **It has not been run against a real tracker.** It is written against the stand-ins for Jira Cloud, Jira Server and Azure Boards, and the shapes those stand for are from memory (see each adapter's "not verified" section). The one part that depends on the real tracker is that it stores a note's text back as it was given; the tidying in decision 2 exists because that is not always so.

## Where it is in the code

| Part                                      | Where                                                                                          |
| :---------------------------------------- | :--------------------------------------------------------------------------------------------- |
| The signer, the states, the config schema | `packages/ports/src/note-signing.ts`                                                           |
| Signing on write                          | each tracker writer (`#writeNote` on Jira Cloud, `upsertNote` on the others)                   |
| Reading, taking the line off, verifying   | each adapter's `notes.ts` (`readNote`, `verifyOwnNotes`) and the tracker's `verifyNotes`       |
| The switch (tier 2)                       | `tracker.noteSigning.enabled` in `packages/compose/src/settings.ts`                            |
| Building the signer from the keys         | `makeNoteSigner` in `packages/compose/src/compose.ts`                                          |
| The slice page and the Setup check        | `GET /api/slices/:key/note-signing`, `SliceNoteSigning.tsx`, the tracker section of `check.ts` |
