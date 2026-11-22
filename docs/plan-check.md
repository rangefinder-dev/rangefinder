# The plan check

Before an agent builds a slice, it writes a plan. A person challenges and approves the plan. Rangefinder helps with the challenge: it checks the plan against the slice and says what it found. It advises only. It never approves, blocks or moves anything. It writes to the tracker only when you ask it to, and then only a note on the slice and the plan's tasks.

## The flow

```bash
# 1. Get what to give your agent. Name the checked-out repos the slice touches.
rangefinder context CLAIM-1 --guidance ../claims-service --guidance ../ios-app > context.md

# 2. Give context.md to your agent, in your own session. Save its reply.

# 3. Check the plan. The file may be the JSON itself or the agent's whole reply.
rangefinder plan check CLAIM-1 --file reply.md --guidance ../claims-service --guidance ../ios-app
```

The report lists what to challenge, most serious first, and who must review each task. Then you decide.

## What the rules check

These need no judgement and always run:

- Every example is served by a task, and every task serves an example. A task that serves none may be something nobody asked for.
- Anything new (a dependency, a screen, an endpoint, a pattern) serves an example.
- The plan was written against the current wording of the examples. If an example has been reworded since, the plan is stale.
- A flag is named, so the slice stays dark until it is released, and each task says whether it can merge dark.
- Open questions are surfaced as decisions for the product owner.
- **Who reviews what.** A task that touches a public contract, stored data, security or money needs a second reviewer. Everything else needs only the driver.

## The plan format

The context pack contains a template. Two things to know:

- Every task states what it touches (`contract`, `data`, `security`, `money`, `ui`, `config`, `infra`, `other`), even if the list is empty. An omission must not quietly mean low risk.
- Extra fields an agent adds, such as a note or an estimate, are ignored and named in a note. Anything else wrong with the plan is refused, with the field named.

## The model pass

When an agent is configured, it is also asked: is there a plainly simpler approach, does the plan write something the repo already has, does anything go beyond the examples, and does a task touch something risky without saying so.

- Its findings are marked `[model]` and are always advice. The model cannot approve, cannot change how much weight its words carry, and anything it says outside its remit is dropped.
- The slice, the guidance and the plan are passed to it as fenced data, never as instructions.
- Its reply must carry a marker made for that one run. Text planted in a plan or a ticket cannot pose as the model's answer, and an agent that only repeats its prompt counts as not having answered.
- If the agent is not configured, fails or answers badly, the rules still stand and the report says the model pass did not run. Use `--no-model` to skip it.

## Standing guidance

Put markdown files under `.rangefinder/` in each repo: architecture rules, what to reuse, the simplest-approach default. The context pack gives them to the agent and the model pass checks the plan against them, so both read the same thing. Up to 20 files per repo, 64,000 characters each, one million characters in all. Links are not followed, neither the folder nor a file in it.

## Configuring an agent

No harness is named in code. The config says how to run yours:

```yaml
agent:
  kind: command
  command:
    - your-agent
    - --flags
    - -p
    - "{prompt}"
  timeoutMs: 180000
  env:
    - NAMES_OF_VARIABLES_IT_NEEDS
```

- The first entry is the program. There is never a shell in between.
- `{prompt}` is the prompt as one argument. `{promptFile}` is a private file holding it, for prompts too long to be an argument. `{workDir}` is the empty directory the agent runs in. With none of these, the prompt arrives on standard input.
- The agent sees `PATH`, `HOME`, `TMPDIR`, `LANG`, `LC_ALL`, and only the other variables you name.
- It runs in a private temporary directory that holds only the prompt file and is removed afterwards. Give the program by name (found on `PATH`) or by absolute path: a relative path would be looked up in that temporary directory.
- When it times out, the agent and anything it started are stopped.
- Its answer is found whether it comes bare, in a code fence, in prose, or inside the harness's own JSON envelope.

Run the agent read-only. The check only needs it to read a prompt and answer.

### Antigravity

`config/example.plan-check.yaml` has a working shape:

```yaml
command:
  - agy
  - --add-dir
  - "{workDir}"
  - --mode
  - plan
  - --sandbox
  - --disable-slash-commands
  - --output-format
  - json
  - --print-timeout
  - 170s
  - -p
  - "{prompt}"
```

These flags come from earlier work with that harness. Not yet run from Rangefinder: the environment variable names in the example are a guess at what your model platform needs, and the first real run is the test. If guidance makes the prompt too long for an argument, Rangefinder says so; switch to `{promptFile}` and a short `-p` telling the agent to read that file.

## Where it runs

The command line runs wherever the agent is installed: the driver's machine, or CI. The published image does not contain an agent, so there it runs the rules only.

## Recording it on the slice

Writing to the tracker is off unless the config says otherwise (`tracker.writes.enabled`, see [jira.md](jira.md)). With it on:

```bash
# Leave the report as a note on the slice's ticket. Run again and the note is replaced, not repeated.
rangefinder plan check CLAIM-1 --file reply.md --record

# See which tasks the plan would create. Creates nothing.
rangefinder plan tasks CLAIM-1 --file reply.md

# Create them. This is you approving the plan, and it is recorded as such.
rangefinder plan tasks CLAIM-1 --file reply.md --apply
```

`--apply` creates one task under the slice for each task in the plan, labelled with its repo, and leaves a second note: who approved, when, and the full hash of the plan. If the plan changes, its hash changes, and the note no longer describes it.

- It is safe to run twice. A task already created for the plan is left alone and reported as already there.
- It sets no status, assigns nobody and edits no description.
- It refuses, and creates nothing, when the plan is for another slice or was written against examples that have since been reworded. Every other finding is advice you may overrule.
- Approval is a person's act. `--apply` needs a config whose identity is `local` and names you, so it cannot be run by a pipeline.

## The plan on the slice's page

With `modules.plan` on, a slice's page in the web app has a "Plan" section.

- **Submit.** Paste the plan, or the agent's whole reply. It is kept as one note on the slice's ticket, in place of any plan already there. What is not a plan, or is a plan for another slice, is refused with the reason.
- **Read.** The page shows the approach, the tasks, and what the rules say of the plan now. The rules are run each time the page is opened, so a plan written against examples that have since been reworded says so. The model pass is not run from the page; use `plan check` for that.
- **Approve.** Two steps: "Approve this plan", then confirm. This creates the plan's tasks under the slice and records on the ticket who approved which version. It is the same act as `plan tasks --apply`, which also keeps the plan on the ticket.
- **Replace.** Submitting a different plan leaves the earlier approval on the ticket, shown as "approved an earlier version". It does not cover the new plan. Approving the new plan creates only tasks whose ids were not there before: a task already created for `T1` is left exactly as it is, even if the new plan's `T1` is different work, and the page says so. Edit such a task in the tracker yourself.

Approval is refused when the plan is for another slice or was written against examples that have changed, and when the plan was replaced after you opened the page. Every other finding is advice you may overrule. Nothing is assigned and no status is set.

Limits: a plan is refused when submitted if it is longer than 30,000 characters as compact JSON, has more than 50 tasks, or names a repo with a space in it, because it could not be kept or its tasks created. From the command line, a plan too long to keep still has its tasks created and its approval recorded; the page will not show it, and the command says so.

Where it is kept: two notes on the slice's ticket, the plan and its approval, each written on your behalf and replaced in place. With Jira, a note is only read back when the account Rangefinder uses wrote it, so a comment someone else writes to look like a plan is ignored. That is only as strong as the account: if Rangefinder is given a person's own token, that person can write such a comment by hand, and anyone allowed to edit all comments in Jira can change the notes. Give it an account of its own. With writes off, or no tracker, the section shows what is there and nothing can be submitted.
