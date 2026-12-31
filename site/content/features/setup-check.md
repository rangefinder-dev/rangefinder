---

title: The Setup check
summary: Tries each connection the config names, read only, and says what works, what does not, and what to do.
---

[[shot setup-check]]

The Setup check tries each integration the config file names. It reads. It writes nothing to Jira, GitHub or anywhere else. For each part it lists what it tried and what came back: the config loaded, the modules on, the tracker reached and what it read from it, whether the account can read comments, whether the source control repositories are reachable, whether the sign-in provider answers.

Where a setting is not what the book suggests, it says so as a note, and says it advises. It also says where a value is missing and which setting to set.

Each section has its own **Check now** button, and the page has a "Check everything again" button. The same check runs on the command line as `{{command}} check`, which is how it runs in a pipeline.

It is the first thing to run on a new deployment, and the first thing to run when something looks wrong. Because every adapter was tested only against stand-ins, **the first run against your real systems is the real test.** See [status and limits](/status/).

Read more in [getting started](doc:getting-started) and [testing](doc:testing).
