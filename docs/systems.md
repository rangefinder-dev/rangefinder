# Systems you do not control

Most slices touch a system another team owns: billing, the customer record, a supplier's product. That team has fewer environments than you do, its own releases, and data you cannot wipe. Rangefinder does not reach any of those systems. What it does is small: it shows the team's **environment map**, says of every piece of evidence whether it was made **against a stand-in or the real system**, and gives the **data identifier** of each environment to whoever writes the tests. It points things out. Nothing here is a gate.

## The environment map

The map is config: a part of the config file, with a named owner. Rangefinder reads it and never writes it. There is no store behind it and no history of it.

```yaml
systems:
  environmentMap:
    owner: The technical lead
    lastChanged: 2026-11-20
    environments:
      - name: test
        talksTo: stand-in
        system: A stand-in for billing, in our own test environment
        dataIdentifier: Prefix every reference and customer name with RF-TEST-
        alwaysAvailable: true
        checkedAgainstRealOn: 2026-11-02
      - name: pre-production
        talksTo: real
        system: The shared billing integration environment, shared with three other projects
        dataIdentifier: Prefix every reference and customer name with RF-PRE-
        slotOwner: The billing team
        alwaysAvailable: false
```

| Setting                | Meaning                                                                                                    |
| :--------------------- | :--------------------------------------------------------------------------------------------------------- |
| `owner`                | Who keeps the map true: a role or a name. Required.                                                        |
| `lastChanged`          | The day the map was last changed, written by whoever changed the file. Optional.                           |
| `name`                 | The environment, by the name evidence is reported against: one of `release.environments`.                  |
| `talksTo`              | `stand-in` or `real`. One answer for each environment.                                                     |
| `system`               | What it talks to, in words: which system, which of its environments, who else shares it. Optional.         |
| `dataIdentifier`       | How this environment's test data is told from everybody else's. Optional.                                  |
| `slotOwner`            | Who owns the slot or the booking. Optional.                                                                |
| `alwaysAvailable`      | `false` where it has to be booked. Left out: not said.                                                     |
| `checkedAgainstRealOn` | A stand-in only: the day it was last checked against the real system. Optional; refused on a real one.     |

Text is plain, on one line. An unknown setting is rejected by name, as everywhere in the file. One to twenty environments, each named once.

**One answer for each environment.** Where an environment reaches the real thing for one system and a stand-in for another, say `stand-in` (an example proved there has not met every real system) and say which in `system`.

**Where it is shown.** On the read-only **Environments** page (`/systems`; the tab is there only where the file holds a map) and by `rangefinder check`, under "Systems you do not control". Both say who keeps the map and, "in config terms only", when it last changed: the `lastChanged` day if the file gives one, and otherwise that the file does not say. Rangefinder does not look at the file's date or keep an earlier copy. Every field left out reads "not said".

**The names line up with evidence.** `rangefinder evidence report --environment` takes one of `release.environments`, so those are the names the map uses. The page and `check` point out an evidence environment that is not on the map, and a map environment that no evidence is reported against. With `modules.release` off there is nothing to compare, and `check` says so. All of it is advice: the section is never a failure.

## Stand-in or real, on every piece of evidence

Evidence already records its environment. With a map, each evidence line in a slice's Proof section says "against a stand-in", "against the real system" or "stand-in or real: not known" (the environment is not on the map), and each column of the grid says it beside the environment's name.

A stand-in proves your side of the join; only the real system proves the join. So **an example proved only against a stand-in is pointed out**, on the slice's Proof section and beside the slice on a release's page: "Proved only against a stand-in: CLAIM-1-E2. ...". An example counts when it stands proved somewhere and every environment it stands proved in is a stand-in by the map. One proved in an environment the map does not name is not said to be: that is not known. Where the evidence of an environment that is no stand-in could not be read, nothing is said of any example.

A release's page also says, for each slice, what the environment it is to be proved in talks to ("Evidence in pre-production is against the real system.").

**No gate reads any of this.** It does not change whether a slice is proved, which group it falls in, the three documents, or the pack's hash, so a decision made before the map existed still stands on the same pack. With no map, nothing is said and every answer is what it was.

## The data identifier in the context pack

Where the map gives an environment's `dataIdentifier`, the context pack ([plan-check.md](plan-check.md)) gains a short "Test data" section listing each, by environment, as information: an agent writing tests will not know the convention unless it is told. With no map, or a map that gives none, the pack is byte for byte what it was. The same section is in the pack the server drafts from.

## Keeping the stand-in honest is the team's job

A stand-in is only worth trusting while it still answers as the real system does. The way to know is a small set of checks, run on a schedule, that send the same requests to both and compare the answers (contract tests). When they differ, the other system has changed and the stand-in is now wrong.

**Rangefinder does not run that check, schedule it, or read its result.** It is the team's own scheduled job. What Rangefinder offers is one optional date in the file, `checkedAgainstRealOn`, and one line: a stand-in environment that names no date is said to on the Environments page and by `check` ("No date is given for when this stand-in was last checked against the real system."). The date is whatever the file says. Rangefinder does not judge how old it is.

## Not built

- Booked slots on the Release board, and a marker on a task that waits for the real system.
- Generating the map from the configuration of the systems themselves. The map here is written by hand, by its owner.
- More than one answer for an environment (one for each system it talks to).
- Any reading of another team's system, calendar or environment.
