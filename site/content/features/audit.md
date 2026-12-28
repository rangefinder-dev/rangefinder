---

title: Audit
summary: Tickets that may not need to be open, each with the facts that point to it. It changes nothing.
---

[[shot audit]]

An audit reads the slices in flight, their tasks and features, and the pull requests that mention them, and points out tickets that look as if they may not need to be open any more. It is for a team that suspects its tracker has drifted from the work and wants evidence to tidy up with.

**It changes nothing.** It reads the tracker and source control and has no way to write to either. It never closes, moves or comments on a ticket. Each finding is a fact and a "worth a look": a pull request that merged weeks ago, a task still open on a slice that is released. A person who knows the work decides.

Run it on the page, or `{{command}} audit` for a report in files, or as JSON.

Read more in [audit](doc:audit).
