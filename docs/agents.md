# Agents: the model half of the checks

The plan check and the review each have two halves. The rules always run. The model half runs only when an `agent` is configured, and its answer is only ever advice: it is validated, bounded, marked as coming from a model, and can approve or change nothing.

There are three kinds.

| `agent.kind` | What it is                                                         | What it needs                                                                  |
| :----------- | :----------------------------------------------------------------- | :----------------------------------------------------------------------------- |
| `none`       | No model. The default. Checks run their rules only.                | Nothing.                                                                       |
| `command`    | A headless agent harness, run as a program. By preset or in full.  | The program installed where Rangefinder runs, and signed in (or given a key).  |
| `api`        | A model asked directly over its HTTPS API. One request per prompt. | A key in an environment variable, the model's id, and the network to reach it. |

Which to choose: if the people running Rangefinder already have a harness installed and signed in, use `command` and nothing new needs a key. If Rangefinder runs somewhere with no harness (a server, CI, the published image), use `api`.

Whichever you choose, try it:

```bash
rangefinder check --agent
```

## Trying it: `check --agent`

`rangefinder check` describes the agent and, on its own, does not run it: the section says "Not tested: run with --agent to send one small prompt". That is off by default because it costs a little money and some time.

One thing is said without `--agent`, because it needs nothing sent: a model API whose key is not set, or is not a key, is a problem in the Agent section ("The agent cannot answer: the environment variable ... (agent.apiKeyEnv) is not set"). It stops nothing else. The slices, the board, the server and the rules half of every check need no model and run as usual; only the model half is left out until the variable is set.

With `--agent`, the agent is sent one prompt, "Reply with the single word: ready", and the section says either that it answered and in how long, or why it did not, with what to do:

| What it says                                             | What it means                                                                                                                             |
| :------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------- |
| `It answered in 2.4 seconds`                             | The agent can be run, is signed in, and the model replied.                                                                                |
| `the agent command "..." was not found`                  | The program is not on the `PATH` Rangefinder runs with. Install it or give an absolute path.                                              |
| `the harness said: ...`                                  | The harness ran and reported a failure of its own. The words after the colon are the harness's, not Rangefinder's. Run it by hand to see. |
| `the agent exited with code ...`                         | The program failed. With the `claude-code` preset, an older Claude Code that does not know the preset's flags looks like this.            |
| `the model API answered 401` or `403`                    | The key was refused.                                                                                                                      |
| `the model API answered 404`                             | The model id is wrong, or the address is.                                                                                                 |
| `the model API answered 400 (unsupported_parameter)`     | With `openai-compatible`: most likely the name of the token limit. Set `agent.tokenLimitField`.                                           |
| `the model API answered 429`, `503` or `529`             | Rate limited or busy, after one retry where there was time for one. Try again later.                                                      |
| `the answer was cut off`, `the model declined to answer` | The model stopped before it had finished, or refused. Neither is an answer.                                                               |
| `timed out`, `did not answer within the time limit`      | No answer within `timeoutMs`. A harness waiting to be signed in looks like this too.                                                      |

Where an API sends words of its own with a refusal, they follow as `the API said: ...`: one line, at most 200 characters, there to be read and nothing more. The advice under each problem is chosen from a short code the adapter gives the failure, never from those words or a harness's, so text from outside cannot steer it. The one exception is small and harmless: when a harness's words are Claude Code's for not being signed in ("Not logged in", "Authentication error"), how to sign in is added to the general advice.

The answer itself is never printed, and neither is any key. The command exits with 1 when the agent did not answer. The check gives the agent its own `timeoutMs` and five seconds over, whichever kind it is.

## `command`: a harness, by preset

```yaml
agent:
  kind: command
  preset: claude-code # or: antigravity
  model: some-model-name # optional; passed with the preset's model flag
  timeoutMs: 180000
  env:
    - NAMES_OF_VARIABLES_IT_NEEDS
```

A preset stands for a command, kept in one table in `packages/adapter-agent-command/src/presets.ts`. Give exactly one of `preset` or `command`.

| Preset        | The command it stands for                                                                                                                                                                                | `model`                |
| :------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------- |
| `claude-code` | `claude -p --output-format json --tools "" --no-session-persistence --disable-slash-commands --strict-mcp-config --permission-mode plan --permission-prompts none --safe-mode`, prompt on standard input | Adds `--model <model>` |
| `antigravity` | `agy --add-dir {workDir} --sandbox --disable-slash-commands --output-format json --print-timeout 170s -p {prompt}`                                                                                       | `--model`              |

- **`claude-code`.** `--tools ""` means the model has no tools: it is given the prompt and can only write text back. `--permission-prompts none` denies anything that would still ask for permission, since nobody is there to answer. `--safe-mode` starts it without the customisations of whoever it runs as (CLAUDE.md, skills, plugins, hooks, MCP servers, custom commands and agents) while leaving sign-in working; settings managed by an administrator still apply. The remaining flags keep it from saving a session, loading commands, or starting MCP servers. `--bare` is deliberately not used. The prompt goes on standard input, so a long prompt is fine. It uses the sign-in of the user Rangefinder runs as (found under `HOME`, which is always passed), or a key: name its variable in `env`.
  The flags were read from `claude --help` of Claude Code **2.1.330** (the constant `CLAUDE_CODE_FLAGS_READ_FROM` beside the table). An older version may not know `--safe-mode` or `--permission-prompts` and will refuse to start, which shows as "the agent exited with code ...". Update Claude Code, or write the command out without the flags your version lacks.
- **`antigravity`.** The prompt is an argument on the command line. Two things follow. While the harness runs, other users of the same machine can see the prompt in the process list (`ps`), and a prompt holds ticket text, the plan and parts of the diff: on a shared machine, write the command out with `{promptFile}` instead. And a prompt over about 100 KB is refused, with words saying what to do: in place of the preset, write the same command out with `{promptFile}` where the preset has `{prompt}` (the table above is the command), or use an agent that takes the prompt another way. Set `timeoutMs` a little above its own 170 second limit, such as 185000. `model` is passed as `--model`, as `agy --help` lists it; `agy models` shows the names it accepts.

### What the harness can see of the environment

Whether by preset or written out, the child process gets:

- `PATH`, `HOME`, `TMPDIR` and the locale (`LANG`, `LC_ALL`);
- who it runs as and where that person keeps things (`USER`, `LOGNAME`, the `XDG_*` directories, and their Windows equivalents). A harness that keeps its sign-in in the system keychain finds it by user name; without this it reports an expired or missing sign-in even though it works when you run it by hand;
- how to reach the network (`HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY`, `NO_PROXY`, `NODE_EXTRA_CA_CERTS`, `SSL_CERT_FILE`, `SSL_CERT_DIR`). A proxy address can hold a password, so its value is taken out of anything the agent says before it is shown;
- the variables named in `env`.

Nothing else is passed: none of Rangefinder's own secrets (the tracker's and source control's tokens) reach it. If a harness works by hand and not from Rangefinder, the difference is a variable it needs that is not in this list: name it in `env`.

```yaml
agent:
  kind: command
  preset: claude-code
  env:
    - SOME_VARIABLE_THE_HARNESS_NEEDS
```

A harness that cannot reach its model for want of these fails with a network error of its own, or times out.

The values of the variables named in `env` are treated as secrets: where a harness repeats one (of eight characters or more) in what it prints, it is replaced with `[removed]` before any of that text is shortened and passed on as the reason for a failure.

## `command`: any other harness, written out

There is no preset for Codex, Gemini CLI or others, because nobody on this project has read their help, and a guessed flag is worse than none. Any harness that takes a prompt and prints an answer works through `command`:

```yaml
agent:
  kind: command
  command:
    - your-agent
    - --its-read-only-flag
    - --its-print-flag
    - "{promptFile}"
  timeoutMs: 180000
  env:
    - NAMES_OF_VARIABLES_IT_NEEDS
```

- The first entry is the program. There is never a shell in between.
- `{prompt}` is the prompt as one argument (at most about 100 KB). `{promptFile}` is a private file holding it. `{workDir}` is the directory the agent runs in. With none of these, the prompt arrives on standard input.
- The agent sees the short list above (path, home, who it runs as, the network settings) and only the other variables you name.
- It runs in a private temporary directory that holds only the prompt file and is removed afterwards. Give the program by name (found on `PATH`) or by absolute path: a relative path would be looked up in that temporary directory.
- When it times out, the agent and anything it started are stopped.
- Its answer is found whether it comes bare, in a code fence, in prose, or inside the harness's own JSON envelope.
- A harness that reports its own failure has failed. Its envelope, a JSON object with `type: "result"` and either `is_error: true` or a `subtype` starting `error`, becomes "the agent reported an error: ..." with the first 200 characters of what it said, as one line, whatever its exit code. That text is never read as the model's answer. The envelope is looked for as the whole output, as the last line that opens an object, and as the last element when the output is one JSON array. An object without `type: "result"` is not an envelope, so a model asked for JSON of its own is not mistaken for a failed harness.

## `api`: a model API, no harness

```yaml
agent:
  kind: api
  provider: anthropic # or: openai-compatible
  model: your-model-id # required; no default is guessed
  apiKeyEnv: RANGEFINDER_MODEL_KEY
  baseUrl: https://api.anthropic.com # optional for anthropic; required for openai-compatible
  maxOutputTokens: 4000 # 256 to 32000
  timeoutMs: 120000 # how long one answer may take, retry included
  # tokenLimitField: max_completion_tokens # openai-compatible only; the default is max_tokens
```

An API has no tools and reads nothing but the prompt. That is all the checks need: everything the model should see is already in the prompt, fenced.

| Setting           | Meaning                                                                                                                                                 |
| :---------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `provider`        | `anthropic`: the Messages API. `openai-compatible`: the chat-completions shape, as OpenAI, company gateways, LiteLLM, vLLM and similar speak it.        |
| `model`           | The model's id as the API names it. Required.                                                                                                           |
| `apiKeyEnv`       | The **name** of the environment variable holding the key. A key pasted here is refused without being repeated.                                          |
| `baseUrl`         | Where the API is, without the request's own path. See below.                                                                                            |
| `maxOutputTokens` | The most the model may write. Default 4000.                                                                                                             |
| `timeoutMs`       | How long one answer may take, retry included. Default 120,000.                                                                                          |
| `tokenLimitField` | `openai-compatible` only: the name the limit goes under in the request, `max_tokens` (the default) or `max_completion_tokens`. Refused for `anthropic`. |

`baseUrl`:

- `anthropic`: defaults to `https://api.anthropic.com`. Give your own only for a proxy in front of it, and leave off `/v1` and `/v1/messages`: the adapter adds `/v1/messages`, and an address that already ends in either is refused.
- `openai-compatible`: required, and includes the path prefix, such as `https://gateway.example/v1`. Leave off `/chat/completions`: the adapter adds it, and an address that already ends in it is refused.
- It must be https. Plain http is allowed only for a model server on the same machine: `http://localhost`, `http://127.0.0.1` and `http://[::1]`.
- No credentials, no query, no fragment, and no spaces, control characters, `@` or `\` anywhere in it. What is refused is never repeated in the message, since an address is where a credential gets pasted.
- It is kept as its origin and path with trailing slashes removed, so what `rangefinder check` shows is exactly where requests go.

`tokenLimitField`: some newer models behind the chat-completions shape take `max_completion_tokens` and refuse `max_tokens`; many gateways and local servers know only `max_tokens`. Nothing is tried twice to find out. If the API answers 400 with `unsupported_parameter`, `check --agent` names this setting.

What is sent:

- `anthropic`: `POST {baseUrl}/v1/messages` with the headers `x-api-key`, `anthropic-version: 2023-06-01` and `content-type: application/json`, and the body `{ model, max_tokens, messages: [{ role: "user", content: <prompt> }] }`. The answer is the text items of `content`, joined.
- `openai-compatible`: `POST {baseUrl}/chat/completions` with `Authorization: Bearer <key>`, and the body `{ model, max_tokens, messages: [{ role: "user", content: <prompt> }] }` (with `max_completion_tokens` in place of `max_tokens` when `tokenLimitField` says so). The answer is `choices[0].message.content`.

How it behaves:

- A redirect is never followed, so the key goes to the configured address and nowhere else.
- Only a finished answer is an answer, and "finished" is a short list. `anthropic`: a `stop_reason` of `end_turn` or `stop_sequence`. `openai-compatible`: a `finish_reason` of `stop`, or none given. Anything else is refused in words, because an answer that did not finish cannot be validated: `max_tokens`, `length` and `model_context_window_exceeded` as "the answer was cut off" (raise `maxOutputTokens`, or give the check less to read); `refusal` and `content_filter` as "the model declined to answer"; any other reason, including one invented after this was written, as "the model stopped for a reason this adapter does not know (...)", naming the reason only when it is a plain lower-case name.
- There is one time limit for one answer. `timeoutMs` covers the request, the reading of the response, and the retry with its wait when there is one. The worst case is `timeoutMs`, not twice that.
- A 429, 503 or 529 is tried once more, after the wait the API asks for: at most 20 seconds, one second when it does not say, and never less than a quarter of a second even when it says zero. The retry is made only when that wait leaves time for an answer within `timeoutMs`; otherwise the busy answer is reported as it is. Nothing else is retried.
- A refusal is reported as its status and the API's name for the kind of error, such as "the model API answered 401 (authentication_error)". The kind is passed on only when it is a short lower-case token. The API's own message follows as "the API said: ...": one line, at most 200 characters, with control and format characters removed.
- The key is in no error or log. Anything taken from a response has the key replaced with `[removed]` before it is made one line and shortened, so a server that repeats the key back cannot leave part of it in a message. A body that is not JSON is never quoted at all.
- An answer larger than 4 MB is not read.

Not built: the native APIs of Amazon Bedrock and Google Vertex AI, which need each cloud's request signing. A gateway that speaks the OpenAI shape in front of them works today with `openai-compatible`.

## Where an agent is used besides the checks

- **First diagnosis** asks the agent for hypotheses on top of a pack built with no model. It is given only the pack, shown as advice from a model, and stores nothing. What each preset does there is in [diagnosis.md](diagnosis.md), and `rangefinder check` prints it.
- **Hand to agent** starts the agent in a git worktree of your own checkout to edit files, on your own machine, in `run` mode. Only a preset with an edit command can: `claude-code` is given Read, Grep, Glob, Edit and Write and no shell; `antigravity` is refused; a written-out command needs its own `editCommand`. What each restricts, and what it does not, is in [handoff.md](handoff.md).

## Jobs: runs you can leave

A run of a model or an agent that may be long (the plan check's model pass, a draft, the scheduled document check) can be started as a **job**: it goes on in the server, you may close the page, and you collect what it found later from the slice's page, the Jobs page or `rangefinder jobs`. A job can be cancelled; the agent is stopped through the request's `signal`. See [agent-jobs.md](design/agent-jobs.md). Nothing about a real agent preset is proved by it: the tests use stand-ins.

## Where a different model is used

At the highest tier, the second check of a review ("try to prove it wrong") can be made by a different agent than the one that raised the findings: set `review.disprove.highTierAgent` ([configuration.md](configuration.md)). It takes the same `command` or `api` block as `agent`. It adds no calls: the same checks go to the other agent. A person reviews a high-risk change in any case.

## Reading repos: the explore capability

Drafting a plan ([plan-check.md](plan-check.md)) needs more than answering a prompt: the agent has to read checked-out repos. That is a separate, optional capability, and it is read-only by contract: an agent with no command meant to read and do nothing else does not have it, and drafting then says so instead of falling back to something weaker. The contract is somebody's word, not a proof. For the preset it is this project's, as far as the table and [plan-check.md](plan-check.md) say and no further; for a command written out it is the word of whoever wrote the config.

| Agent                  | Can it read repos?         | Why                                                                                                                              |
| :--------------------- | :------------------------- | :------------------------------------------------------------------------------------------------------------------------------- |
| `claude-code` preset   | Yes                        | Run with three built-in tools that only read. Not proven to read only what it is given. The command is below.                    |
| `command`, written out | Only with `exploreCommand` | Rangefinder cannot tell what a command it has never seen can do. Writing an `exploreCommand` is you vouching that it only reads. |
| `antigravity` preset   | No                         | Nobody on this project has verified a mode of that harness that can read a checkout and change nothing.                          |
| `api`                  | No                         | A model API is sent a prompt and sends text back. It has no way to read a checkout.                                              |
| `none`                 | No                         | There is no agent.                                                                                                               |

**`claude-code`.** The command, with one `--add-dir` for every checkout:

```
claude -p --output-format json --tools "Read Grep Glob" --no-session-persistence --disable-slash-commands --strict-mcp-config --permission-mode plan --permission-prompts none --safe-mode --add-dir <dir 1> --add-dir <dir 2>
```

It is run in a private, empty temporary directory, which is removed afterwards, with the prompt on standard input. `--model <model>` follows `claude` when a model is configured. It is the plain preset's command with one difference: `--tools "Read Grep Glob"` in place of `--tools ""`, so the model is given three tools, each of which only reads. There is no Bash, Edit, Write or web tool for it to call. Everything else is as for any agent run: no shell, the same short list of environment variables, the same limit on output, a harness's own error envelope read as a failure, secrets taken out of anything passed on, and the time limit from `plan.draft.timeoutSeconds`. If the request that asked for the draft is withdrawn, the agent and everything it started are stopped.

Why it never starts inside a checkout: a harness takes settings, hooks, instructions and MCP servers from the directory it starts in, and a checkout holds whatever was last pulled. The Claude Code CLI reference says `--add-dir` grants file access to a directory and that most `.claude/` configuration is not discovered from directories added that way. That is the reason every checkout is passed by flag and none is the working directory. **Read from the online CLI reference, 2026-11-24, not run.**

What is known, and what is not:

- Known from the reference: `--tools` restricts which built-in tools exist, and the reference shows the space-separated form (`--tools "Bash Read"`); `--add-dir` grants file access.
- The rest of the seal was read from `claude --help` of Claude Code 2.1.330, as for the plain preset.
- **Not proven: that Claude Code confines Read, Grep and Glob to the directories it is given.** A draft can therefore contain anything the person running Rangefinder can read. Read a draft before keeping it.
- **This command has not been run by this project**, against any version. [plan-check.md](plan-check.md), "Prove it before you trust it", has the steps for a person to run once by hand.

**A harness written out.** Add `exploreCommand` beside `command`:

```yaml
agent:
  kind: command
  command:
    - your-agent
    - --its-print-flag
  exploreCommand:
    - your-agent
    - --its-read-only-flag
    - --its-print-flag
    - "--dir={dirs}"
```

- It is run in a private, empty temporary directory, never in a checkout, and that directory is removed afterwards. The checkouts reach it only where `{dirs}` puts them.
- Every entry that holds `{dirs}` is repeated once for each directory: `"{dirs}"` gives each directory as an argument of its own, `"--dir={dirs}"` a flag for each. At least one entry must hold it.
- The prompt always arrives on standard input. `{prompt}`, `{promptFile}` and `{workDir}` are refused here.
- It is only used with `command`, never with a preset.
- Use the harness's own flags for read-only and no tools that write or run. Rangefinder adds no sandbox of its own and cannot check what your command can do: **you vouch that it only reads**, and the slice's page and `rangefinder check` say exactly that, not "read-only". Read your harness's help before writing it, and find out whether it loads configuration from the directories it is given.

## Run it read-only

The checks only need the agent to read a prompt and answer. Give it no more than that:

- With a preset, this is done for you: under `claude-code` the model has no tools (three that only read, when it is drafting a plan from your checkouts, started outside them), `antigravity` runs sandboxed, in an empty working directory of its own (its plan mode has no effect when slash commands are off, so it is not asked for).
- With `command`, use the harness's own flags for read-only, no tools and no saved session. Never use a flag that skips its permission checks.
- With `api`, there is nothing to restrict: the model can only write text back.
- Name in `env` only the variables the harness needs. It gets no others.
- Prefer a harness that takes the prompt on standard input or from `{promptFile}` on a machine other people use: `{prompt}` puts it on the command line, where they can read it while the harness runs.

Text from tickets, plans and diffs is fenced before it reaches the model, and what comes back is validated and can only ever be advice. Read-only is the second lock, for the day the first one fails.

## What has and has not been tried

| What                          | State                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| :---------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `command`, written out        | Tested against stand-in programs. No real harness has answered a real check.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `claude-code` preset          | Flags read from `claude --help` of Claude Code 2.1.330; an older version may reject them. An earlier form of the preset, without `--safe-mode` and `--permission-prompts none`, was run once from `check --agent` on a machine that was not signed in: Claude Code accepted those flags and answered "Not logged in", which was reported as a failure. The two newer flags were read from the help and **have not been run with a prompt**. **Nothing has been run end to end with credentials**, so a real answer has not been seen. |
| `antigravity` preset          | Flags as `agy --help` lists them, `--model` included. Run once from Rangefinder: it started and reached the model platform, which refused the model asked for; **no answer has come back yet.** The variable names in the examples are a guess at what your model platform needs.                                                                                                                                                                                                                                                     |
| `api`, `anthropic`            | Built from the API's documentation and tested against a stand-in. **No real request has been made.**                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `api`, `openai-compatible`    | The same: from documentation, against a stand-in, **no real request**. Some newer models are documented as wanting `max_completion_tokens` in place of `max_tokens`: `tokenLimitField` chooses, and nothing has shown which real servers need which. The stop reasons and error kinds the adapter knows are likewise from documentation.                                                                                                                                                                                              |
| Reading repos to draft a plan | The `claude-code` command for it and a written-out `exploreCommand` are tested against stand-in programs. **No real harness has been run to read a repo**, and the claude-code flags for it have not been run at all. Whether Claude Code keeps its reading to the directories it is given is not known.                                                                                                                                                                                                                              |
| The quality of real findings  | Unknown until the first trial run. The model half is tested with stand-in answers.                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

In each case the first real run is the test, and `rangefinder check --agent` is the cheapest way to make it.

## Where it runs

`command` runs wherever the harness is installed: the driver's machine, or CI. The published image contains no harness, so there use `api`, or leave the agent out and run the rules only.

`config/example.agents.yaml` has every shape on this page, ready to copy.
