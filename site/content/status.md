---

title: Status and limits
summary: What has been tested, what has not, and what {{name}} cannot do. Read this before you plan around it.
---

{{name}} is pre-release software. This page says plainly what is known and what is not.

## Everything so far was tested against stand-ins

Each part that talks to another system was built and tested against a stand-in written by the same people: a fake Jira, a fake GitHub, a fake GitLab, a fake Bitbucket, a fake Jira Server, a fake Azure DevOps, a fake Confluence, a fake sign-in provider. The tests are many, and the pages you see here were captured from the app running on sample data held in memory.

That is not the same as working against the real thing.

| Part                                          | What was checked                                                                                   | What was not                                                                                                                                                                                                       |
| :-------------------------------------------- | :------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Jira Cloud                                    | The requests and answers the adapter uses, against a stand-in built from Jira's documented shapes  | A real Jira site. Several answer shapes were written from memory of the REST API and are marked as unverified in [the Jira doc](doc:jira). Rank reading and the Jira bootstrap script are in this group            |
| Azure Boards                                  | Reads of slices, tasks, notes and links, and writing a note and tasks, against a stand-in          | A real Azure DevOps. The doc opens with a warning that every API shape was written from memory                                                                                                                     |
| Jira Server and Data Center                   | Reads of slices, tasks, notes and links, and writing a note and sub-tasks, against a stand-in      | A real Jira Server. The doc opens with a warning that every API shape was written from memory                                                                                                                      |
| GitHub                                        | Reads of pull requests, checks and comments, and writing a review, against a stand-in              | The real GitHub API, including acting as a GitHub App                                                                                                                                                              |
| GitLab, Bitbucket Cloud and Azure Repos       | Everything, against a stand-in                                                                     | A real GitLab, Bitbucket or Azure DevOps. Each doc opens with a warning that every API shape was written from memory                                                                                               |
| Prometheus and Grafana                        | Reading alerts, measures and dashboard links, against a stand-in                                   | A real Prometheus or Grafana. The doc opens with a warning that every address and answer shape was written from memory.                                                                                            |
| Deployments from GitHub and GitLab            | Reading deployments, environments and the DORA inputs, against a stand-in                          | A real GitHub or GitLab deployments API. The doc opens with a warning that every address and answer shape was written from memory                                                                                  |
| LaunchDarkly                                  | Reading a flag's state, its history and whether it still exists, against a stand-in                | A real LaunchDarkly. The doc opens with a warning that every address and answer shape was written from memory of its REST API                                                                                      |
| Postgres store                                | The same test suite on a SQLite file and on a Postgres schema. Part 1 only: a single-tenant server | A real hosted Postgres, a TLS connection, or more than one server process. Postgres was run only in the project's own CI and on one machine. Part 2 (the platform on Postgres, more than one process) is not built |
| Email through Resend                          | The message words, the refusals and the limits, against a stand-in                                 | Resend itself. The request was written from memory and nothing was ever sent. `rangefinder email test` is the first real proof                                                                                     |
| Hand to the cloud (cloud-agents)              | The sequence, the refusals and the spaces flow, against a stand-in                                 | A live cloud-agents. Its shapes were read from its source, not run. A cloud run needs organisation-level model credentials that are still being designed                                                           |
| Agent jobs, signed notes, merging as yourself | Each against stand-ins                                                                             | A real model or agent, a real Jira note edited by a person, or a real GitHub merge. Their API shapes were written from memory                                                                                      |
| Confluence                                    | Reading linked pages, against a stand-in                                                           | A real Confluence                                                                                                                                                                                                  |
| Sign-in                                       | OpenID Connect and proxy assertions, against a fake provider                                       | A real identity provider, a real identity-aware proxy                                                                                                                                                              |
| Many organisations on one deployment          | The whole flow through a listening server with fakes, and in a browser                             | A live multi-host deployment, a real certificate authority, DNS, or Docker. The compose file and the proxy configuration were not run                                                                              |
| Hand to agent                                 | The worktree, the pack, the branch, the refusals                                                   | The agent presets were not run against a real agent. The Claude Code preset's restrictions follow its documentation and have not been exercised                                                                    |
| Models                                        | The prompts and the handling of answers, with a stand-in                                           | A real model. No model was called in building or testing the site's pages                                                                                                                                          |

The way to find out is to run the Setup check against your own systems, and read what it says. It tries each connection, reads only, and reports what it could not do. The first real run is the real test, and it may find differences. If it does, those are bugs to report.

## What it cannot do

- **It holds no work.** Tickets, pull requests and documents live in your systems. If a system is down, the pages say so. There is no copy to fall back on.
- **Its notes are a record of convenience, unless you sign them.** The release decisions, the proof, the flag steps and the plan are kept as comments on tickets. Anyone who may edit comments in Jira can change them. The tracker's history shows that a comment was edited and by whom. Signed notes, which are off until an admin turns them on, let {{name}} say whether a note is still as it wrote it. That is advice, not a lock: it does not stop an edit, and it cannot see an older version put back.
- **It runs as one process.** Rate limits and caches are per process. A single-tenant server can keep its store in Postgres instead of a file (part 1 of clustering, [design](doc:design/clustering)), but a platform serving many organisations still runs as one process with files on one volume, and rolling updates must stay off. Part 2 is not built.
- **It sends almost no email.** Only where a platform admin sets up Resend, it tells a person that their sign-up was received, approved, rejected or expired: nothing about work, nothing on a schedule except the expiry notice. The Resend request was written from memory and has not been tried against Resend ([email](doc:email)).
- **It reads alerts and measures only where you connect them.** Prometheus and Grafana are read-only and optional, and only for a first diagnosis and the Setup check ([observability](doc:observability)). It reads no logs and keeps no metrics of its own.
- **It reads linked documents only where you allow it.** Without `documents` or a list of hosts it keeps the link and a line a person recorded, and reminds people when the line is old. With a list of hosts, the board walk checks that a link still answers. With a Confluence site connected, the Specify part reads the pages it is pointed to, from the spaces you allow ([documentation](doc:documentation), [specify](doc:specify)). It never judges whether a document still matches the code.
- **It has no pricing, plans or hosted service.** There is nothing to buy. You run it.

## What it will never do, by design

These are not gaps. They are the product.

- It never moves a ticket by itself: no schedule, model or rule moves one. A signed-in person can move their own work, as themselves, where `tracker.moves` allows it (Jira Cloud only).
- It never approves a pull request, and never merges one by itself. A signed-in person can merge a pull request as themselves, with their own GitHub account, where an admin turned it on (off by default, GitHub only).
- Its gates ask for a comment and never block. The one opt-in exception, off by default, is a commit status on a pull request that a team may choose to require in its own branch protection.
- It writes to your systems only as a signed-in person, with that person's own credential, after an explicit act.

## What it does and does not do to your work

| What                                      | Status                     | In plain words                                                                                                                                                                                |
| :---------------------------------------- | :------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Move a ticket                             | Built, on conditions       | A signed-in person moves their own work from the boards, with their own Jira account, where the config allows it. Jira Cloud only. Never by a schedule, a model or a rule                     |
| Gate comment                              | Built, advisory            | A move that breaks a rule asks for a comment, records it, and goes ahead                                                                                                                      |
| Approve a plan, record a release decision | Built, recorded            | A person approves a plan (recorded by the plan's hash, then its tasks are created) and a release owner records a release decision as a note                                                   |
| Merge a pull request                      | Built, on conditions       | A signed-in person merges from the review page, once, as themselves, with their own GitHub account, after a confirmation. Off by default, GitHub only, never by a schedule, a model or a rule |
| Approve a pull request                    | Not built, and will not be | Nothing approves or requests changes, with any credential                                                                                                                                     |
| Block a merge or a deployment             | Built, opt-in              | Gates advise and never prevent. Off by default, the review's result can be left as a commit status that a team may require in its own branch protection. Nothing else is blocked              |

## How to find out more

The [security model](/features/security/) says where trust sits. The [docs](doc:guide) are written from the same repository as the code and say what is and is not verified, page by page.
