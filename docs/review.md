# Reviewing a pull request

The review shows people what matters in a change so they can spend their attention there, instead of reading every line of a diff. It advises. It never approves, requests changes or blocks, and the people named as reviewers still decide.

## Run it

```bash
rangefinder review your-org/claims-service#42                 # print it; writes nothing
rangefinder review your-org/claims-service#42 --publish       # also leave it on the pull request
```

| Option          | Meaning                                                                                        |
| :-------------- | :--------------------------------------------------------------------------------------------- |
| `--slice <key>` | The slice the change belongs to, when it cannot be worked out.                                 |
| `--file <path>` | The plan for that slice. The review then says what was built but not planned, and the reverse. |
| `--no-model`    | The rule-based part only.                                                                      |
| `--publish`     | Leave one summary comment and the inline findings.                                             |
| `--json`        | The whole result as JSON.                                                                      |

It needs `sourceControl` configured ([github.md](github.md)). The model part needs `agent` configured ([plan-check.md](plan-check.md#the-model-pass) describes the setting); without one, the rule-based part still runs and the report says the model pass was skipped.

## What is in it

**By rule, always.** No model is involved, so the same diff always gives the same answer.

- Files sorted into public contracts, production flows, tests and configuration.
- A test matrix: tests that assert nothing, tests that only check their own mocks, source files changed with no changed test of the same name.
- Attention signals: guards that were removed, high-risk changes the description does not mention, shortcuts left in (`TODO`, "for now") with no limit or trigger, files changed that the description said were out of scope.
- Example coverage, when the slice is known: which examples a changed test names. A slice built over several pull requests is expected to look partly uncovered in each one.

**From the model, when an agent is configured.** Only the lenses the diff triggers are run (correctness, adversarial, security, tests, structure, architecture, contracts, intent and others; 15 in all). Each finding has a risk, a lens, the file and lines, what is wrong and a suggested action. Findings are ranked, at most five nits are kept, and a finding that does not point at lines actually in the diff is dropped.

## The slice

The review looks for the slice in the keys the pull request mentions in its title, branch name and description: first a key that is a slice, then the slice of a task. If nothing matches, the review runs without one and says so. If the tracker is down, the review still runs.

## Guidance

The repo's `.rangefinder/*.md` files are given to the model as the team's standing rules. They are read from the pull request's **base** branch, not from the change, so a pull request cannot rewrite the rules it is judged by.

## Publishing

`--publish` writes two things, both as comments:

- **One summary comment** in the conversation. A later run replaces it; there is never a second.
- **One inline comment per finding** that names lines of the diff. The same comment on the same line is not repeated. A model that words a finding differently on a later run will leave a second comment beside the first. If the pull request has moved on since it was read, nothing inline is posted and you are told to run it again.

Everything written says on whose behalf. With `identity` set to `local` that is the user the config names; with any other identity it says "an automated run". For a pipeline, either use a non-local identity or name the pipeline as the local user.

## Run it on every pull request

[examples/review-workflow.yml](examples/review-workflow.yml) is a GitHub Actions workflow for a team's repo. Copy it in, add the config file and secrets it names, and each pull request gets a review that is updated on every push.

## How untrusted text is handled

A diff, a description and a ticket are all text someone else wrote, and may contain instructions aimed at the model. They are fenced as data with a marker made fresh for each run, the model is told what the fence means, and its answer is checked against a strict format before anything is shown. The answer must also carry that run's marker, which is stripped from everything the model is shown, so an "answer" planted in a diff is never taken for the model's. Text from the diff or the model is made inert before it is posted: no mentions, links, images, tags or references to other issues. The worst a hostile change can do is cause a wrong or missing piece of advice. It cannot make Rangefinder approve, merge or write anywhere else, because there is no code that does those things.

## Not yet proved

- No real agent has been run through this yet. The model part is tested with stand-in answers, so the quality of real findings is unknown until the first trial run.
- Inline comment placement is tested against a stand-in for GitHub, not GitHub itself.

## Not built yet

- A review screen in the web app, with block, comment or dismiss per finding and one publish.
- The roll-up of findings across all of a slice's pull requests. The slice page lists the pull requests and their states today, not their findings.
