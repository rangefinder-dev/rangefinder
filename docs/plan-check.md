# The plan check

Before an agent builds a slice, it writes a plan. A person challenges and approves the plan. Rangefinder helps with the challenge: it checks the plan against the slice and says what it found. It advises only. It never approves, blocks or changes anything, and in this version it writes nothing to the tracker.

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

## The model pass

When an agent is configured, it is also asked: is there a plainly simpler approach, does the plan write something the repo already has, does anything go beyond the examples, and does a task touch something risky without saying so.

- Its findings are marked `[model]` and are always advice. The model cannot approve, cannot change how much weight its words carry, and anything it says outside its remit is dropped.
- The slice, the guidance and the plan are passed to it as fenced data, never as instructions.
- If the agent is not configured, fails or answers badly, the rules still stand and the report says the model pass did not run. Use `--no-model` to skip it.

## Standing guidance

Put markdown files under `.rangefinder/` in each repo: architecture rules, what to reuse, the simplest-approach default. The context pack gives them to the agent and the model pass checks the plan against them, so both read the same thing. Up to 20 files per repo, 64,000 characters each. Links out of the folder are not followed.

## Configuring an agent

No harness is named in code. The config says how to run yours:

```json
"agent": {
  "kind": "command",
  "command": ["your-agent", "--flags", "-p", "{prompt}"],
  "timeoutMs": 180000,
  "env": ["NAMES_OF_VARIABLES_IT_NEEDS"]
}
```

- The first entry is the program. There is never a shell in between.
- `{prompt}` is the prompt as one argument. `{promptFile}` is a private file holding it, for prompts too long to be an argument. `{workDir}` is the empty directory the agent runs in. With none of these, the prompt arrives on standard input.
- The agent sees `PATH`, `HOME`, the locale, and only the other variables you name.
- Its answer is found whether it comes bare, in a code fence, in prose, or inside the harness's own JSON envelope.

Run the agent read-only. The check only needs it to read a prompt and answer.

### Antigravity

`config/example.plan-check.json` has a working shape:

```json
"command": ["agy", "--add-dir", "{workDir}", "--mode", "plan", "--sandbox",
            "--disable-slash-commands", "--output-format", "json",
            "--print-timeout", "170s", "-p", "{prompt}"]
```

These are the flags One Lens used. Not yet run from Rangefinder: the environment variable names in the example are a guess at what your Vertex setup needs, and the first real run is the test. If guidance makes the prompt too long for an argument, Rangefinder says so; switch to `{promptFile}` and a short `-p` telling the agent to read that file.

## Where it runs

The command line runs wherever the agent is installed: the driver's machine, or CI. The published image does not contain an agent, so there it runs the rules only.

## Not yet

- Recording the plan, the check and the approval on the slice's ticket, and creating tasks from the approved plan. That is the next part, and the first time Rangefinder writes to the tracker.
- The same check in the web app.
