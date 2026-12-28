---

title: Dark code and feature flags
summary: What is merged and switched off, what is on for whom, and what is proved where.
---

[[shot proof-dark-flag]]

The book's way of working merges unfinished work to the main line every day, behind a flag that is off. That is what "dark" means. {{name}} makes it visible.

## Dark

A slice's tasks carry a label, "dark" by default. The page says: merged and inactive, by the label, and which tasks. Whether the work is actually merged is read from source control and said as known or not known.

## The flag

Each slice has one flag, with one name, recorded from the approved plan or by a person. The name is shown wherever the flag is. How a flag widens is set by `release.flagLevel`:

| Level            | Meaning                                  |
| :--------------- | :--------------------------------------- |
| `none`           | No flag. Proof counts without one        |
| `all-or-nothing` | Off or on for everyone                   |
| `targeted`       | On for named people or groups            |
| `gradual`        | Widens in steps: testers, some, everyone |

A person records each step of the flag in the app. When the flag is recorded on for everyone, the move to Released is offered. It is never made for them.

## Proof, by environment and by flag

The Proof table shows each example, in each environment, with the flag on or off. Evidence comes from a build (`{{command}} evidence report`) or from a person by hand, and says which it was. With an environment map, each piece of evidence says whether it was made against a stand-in or the real system, and an example proved only against a stand-in is pointed out.

## Removing the flag

Released is not done. Once the Learn decision is made, the page prompts for the flag-removal task.

Read more in [proof and release](doc:release), [learn](doc:learn) and [systems you do not control](doc:systems).
