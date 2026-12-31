# First diagnosis

The first ten minutes of an incident or of a red main-line build: what changed just before it, when it started, the errors someone pasted, and what is linked. Everything in it is read by rules and shown **with no model**. A model can be asked on top, only when you press its button, and what it says is shown apart, marked as from a model, as advice only.

**What is not read.** Logs are not read: Rangefinder has no access to them. The errors are what a person pasted, and the page says so every time. Alerts and measures are read only where an admin has connected Prometheus or Grafana ([observability.md](observability.md)), and then only the firing alerts and the measures the admin wrote. Who is affected is not known either. Deployments are not read, nor a flag switched in a flag service (what a connected flag service says is shown in the slice's Proof section and in "What changed recently", not here), nor configuration changed by hand.

## The pack

| What                         | Where it comes from                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| :--------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What changed                 | The same reading as "What changed recently" ([operate.md](operate.md)): merges, releases, flag steps and moves to Released. At most 15 are listed, with how many are not shown.                                                                                                                                                                                                                                                                                                                                                               |
| When it started              | The ticket's created time, or for a build the time it turned red, said with how it is known. A ticket is raised later than a thing starts, and the page says so.                                                                                                                                                                                                                                                                                                                                                                              |
| The errors                   | What a person pasted, up to 6,000 characters, cut and said so if longer. Shown as text, in a block, never run as anything.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Linked items                 | What was recorded on the incident as left behind. Links between tickets in the tracker itself are not read, and the page says so.                                                                                                                                                                                                                                                                                                                                                                                                             |
| Alerts, measures, dashboards | Only where `observability` is set ([observability.md](observability.md)): the alerts firing or pending now (at most 10 listed, the rest counted), each measure an admin wrote, read around the time the ticket was raised (at most 12), and up to 5 dashboard links. Each says its source and when it was read, and is shown as it was read: no model is asked about it by reading it. The queries are the admin's, never from the ticket or from what was pasted. A service that does not answer is a note, and the rest of the pack stands. |

Each piece is an item of evidence with an id (`E1`, `E2` ...) that the model's answer must cite.

## Where it is

- **The web page.** On an incident's page, **First diagnosis**, and under a red build on the Team board's top row. **Show the first ten minutes** shows the pack and asks no model. **Ask for a first diagnosis** is there only when an agent is configured, and says why not when none is.
- **The CLI.** `rangefinder diagnose <incident> [--file errors.txt] [--no-model]`, or `--build owner/name` for a red main-line build. Needs `modules.operate`. [docs/examples/first-diagnosis-errors.txt](examples/first-diagnosis-errors.txt) is sample pasted errors; with the demo data, `rangefinder diagnose OPS-1 --config config/demo.operate.yaml --file docs/examples/first-diagnosis-errors.txt --no-model` shows a pack.

## The model's part

It is asked for at most five hypotheses, each with how sure it is (`confidence`: low, medium or high, the model's own view and never a number), the evidence ids it rests on, what would confirm it, what would disprove it, a first check, and whether that check would change production (`changesProduction`; where it would, the page and `rangefinder diagnose` say "look twice"). It is also asked for the other causes it considered and why it set each aside (`setAside`, at most five), and, where the evidence does not support a conclusion, what else it would need to see (`needToSee`, at most five) instead of a guess. These follow the book's example prompt 18; the model still has no tools and cannot read logs. They are optional in the answer, so an answer without them reads as before. The answer is checked against the pack:

- A hypothesis that cites evidence not in the pack is dropped, and how many were dropped is said.
- One not in the shape asked for is dropped and counted; more than five are cut and counted; fields not asked for are ignored and counted.
- An answer that stopped part-way shows none of itself, and says so.
- It can add. It can never take anything out of the pack or hide it: the pack is built and shown before any model is asked, and the answer cannot alter it.
- The pack's text from the tracker or from a person is in a fenced block in the prompt and is data. Text in it that reads like an instruction is still only data. So are the alerts and measures: they are in the same block, each marked with the service it came from and when it was read, and the prompt says they are data and not instructions.

**Only an agent known to be read-only is asked.** A model API is (it is given no tools). The `claude-code` preset is (run with `--tools ""`). The `antigravity` preset is not known to be, so it is never asked. A command written out in the config is asked only if the config says `readOnly: true` on the agent: that is the config writer's promise that the command can do nothing but answer, and Rangefinder cannot check it. For any other agent the button is not there, the page says why, and shows the prompt as text for you to give to your own agent (`rangefinder diagnose` prints it).

What each does here:

| Agent                 | What is said of it                                                                                                                |
| :-------------------- | :-------------------------------------------------------------------------------------------------------------------------------- |
| none                  | No agent is configured, so only the pack is shown, with no model.                                                                 |
| `api`                 | The model API is called with the pack and has no tools to call.                                                                   |
| `claude-code`         | Run with `--tools ""` (no tools at all), permission prompts denied, and none of your own CLAUDE.md, skills, hooks or MCP servers. |
| `antigravity`         | Run with `--sandbox`, which is not known to remove its tools: the preset is not known to be read-only.                            |
| a written-out command | Whoever wrote the config vouches that it only answers. Rangefinder cannot check.                                                  |

In every case it is given only the pack in its prompt: no repo, no directory, no ticket beyond what is in the pack. `rangefinder check` prints this line for the configured agent.

## Keeping your own words

Nothing of the pack or of the model's answer is stored. If you want your own view kept, write it in **Your own words** on the incident's page and press **Save these words on the incident**. That is a note of kind `first-diagnosis` on the incident's ticket, written by you and only on that press:

```
First diagnosis of OPS-1, in the words of the person who wrote it: 2 entries.
```

with a data line `{version: 1, incident, entries: [{at, text}], dropped?}`. Each entry is at most 4,000 characters and needs a visible character; at most ten are kept, the oldest let go and counted. Zero-width and direction-changing characters (U+200B to U+200F, U+202A to U+202E, U+2066 to U+2069) and control characters other than a line break and a tab are taken out of saved words, and out of what the command line prints from a model or from pasted text, so that a line cannot be made to read as something else. This also takes out zero-width joiners and non-joiners, directional marks and embeddings, and controls, so emoji joined sequences and some Persian or Indic text lose those characters. Values of `agent.env` shorter than 4 characters are not scrubbed from what git or the agent says. Entries are added, never rewritten, a damaged or newer note is left alone, and a comment of the same shape by another account is ignored. There is no person's name in it. A build has no ticket, so no words are kept for one.

Reading it costs the page's own readings and nothing extra: the tracker requests for a pack are counted in a test against a fake Jira.
