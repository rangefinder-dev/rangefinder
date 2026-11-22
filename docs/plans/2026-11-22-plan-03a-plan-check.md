# Plan 3a: the plan check, advising only

Part one of the plan gate (design 6.2 to 6.4). Nothing is written to the tracker in this part: the driver gets a context pack for their agent, the agent returns a plan, and Rangefinder checks the plan and says what it found. Recording the plan and its approval on the ticket, and creating tasks from it, is part 3b.

## Why split

Writing to a client's Jira deserves its own review. Checking a plan needs no write access at all, and is useful on its own from the first day.

## What is built

1. **Plan format** (`core`): a versioned schema for what the agent returns, and a hash of it.
2. **Rules** (`core`, pure): every example served by a task; every task serving an example; nothing introduced that no example asks for; the plan written against the current wording of the examples; a flag named; open questions surfaced; each task given a risk and a review route.
3. **Agent runtime port** (`ports`) and a **command adapter** (`adapter-agent-command`): runs any headless agent as a command. No harness is named in code. Antigravity is the first documented configuration.
4. **Model pass** (`plan`): asks the agent whether the plan is the simplest that satisfies the examples and whether it reuses what the repo has. Its answer is validated against a schema. If the agent is absent, fails or answers badly, the rules still stand and the report says the model pass did not run.
5. **Context pack** (`plan`): intent, examples, standing guidance from `.rangefinder/` in the repos given, and the plan format.
6. **Command line**: `rangefinder context <slice>` and `rangefinder plan check <slice> --file plan.json`.

## Rules for the builder

- Slice text, guidance files and the plan are untrusted input to the model: fenced with a random marker, and the answer is schema-validated.
- The agent runs with no shell, in an empty temporary directory, with only the environment variables the config names.
- The check advises. It never blocks, approves, moves or writes.
