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

With `--agent`, the agent is sent one prompt, "Reply with the single word: ready", and the section says either that it answered and in how long, or why it did not, with what to do:

| What it says                                    | What it means                                                                                |
| :---------------------------------------------- | :------------------------------------------------------------------------------------------- |
| `It answered in 2.4 seconds`                    | The agent can be run, is signed in, and the model replied.                                   |
| `the agent command "..." was not found`         | The program is not on the `PATH` Rangefinder runs with. Install it or give an absolute path. |
| `the agent reported an error: ...`              | The harness ran and said it failed, most often because it is not signed in.                  |
| `the model API answered 401` or `403`           | The key was refused.                                                                         |
| `the model API answered 404`, `model_not_found` | The model id is wrong, or the address is.                                                    |
| `the model API answered 429`, `503` or `529`    | Rate limited or busy, after one retry. Try again later.                                      |
| `timed out`                                     | No answer within `timeoutMs`. A harness waiting to be signed in looks like this too.         |

The answer itself is never printed, and neither is any key. The command exits with 1 when the agent did not answer.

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

| Preset        | The command it stands for                                                                                                                                          | `model`                |
| :------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------- |
| `claude-code` | `claude -p --output-format json --tools "" --no-session-persistence --disable-slash-commands --strict-mcp-config --permission-mode plan`, prompt on standard input | Adds `--model <model>` |
| `antigravity` | `agy --add-dir {workDir} --mode plan --sandbox --disable-slash-commands --output-format json --print-timeout 170s -p {prompt}`                                     | Not accepted           |

- **`claude-code`.** `--tools ""` gives it no tools at all, so it can read and change nothing; the other flags keep it from saving a session, loading skills or commands, or starting MCP servers. The prompt goes on standard input, so a long prompt is fine. It uses the sign-in of the user Rangefinder runs as (found under `HOME`, which is always passed), or a key: name its variable in `env`.
- **`antigravity`.** The prompt is an argument, so a prompt over about 100 KB is refused with words saying so; write the command out with `{promptFile}` if guidance makes prompts that long. Set `timeoutMs` a little above its own 170 second limit, such as 185000. No model flag is known here, so `model` is refused with this preset.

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
- The agent sees `PATH`, `HOME`, `TMPDIR`, `LANG`, `LC_ALL`, and only the other variables you name.
- It runs in a private temporary directory that holds only the prompt file and is removed afterwards. Give the program by name (found on `PATH`) or by absolute path: a relative path would be looked up in that temporary directory.
- When it times out, the agent and anything it started are stopped.
- Its answer is found whether it comes bare, in a code fence, in prose, or inside the harness's own JSON envelope.
- A harness that reports its own failure has failed. An envelope with `is_error: true`, or a `subtype` starting `error`, becomes "the agent reported an error: ..." with the first 200 characters of what it said, whatever its exit code. That text is never read as the model's answer.

## `api`: a model API, no harness

```yaml
agent:
  kind: api
  provider: anthropic # or: openai-compatible
  model: your-model-id # required; no default is guessed
  apiKeyEnv: RANGEFINDER_MODEL_KEY
  baseUrl: https://api.anthropic.com # optional for anthropic; required for openai-compatible
  maxOutputTokens: 4000 # 256 to 32000
  timeoutMs: 120000
```

An API has no tools and reads nothing but the prompt. That is all the checks need: everything the model should see is already in the prompt, fenced.

| Setting           | Meaning                                                                                                                                                                                                                                                                                                                   |
| :---------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `provider`        | `anthropic`: the Messages API. `openai-compatible`: the chat-completions shape, as OpenAI, company gateways, LiteLLM, vLLM and similar speak it.                                                                                                                                                                          |
| `model`           | The model's id as the API names it. Required.                                                                                                                                                                                                                                                                             |
| `apiKeyEnv`       | The **name** of the environment variable holding the key. A key pasted here is refused without being repeated.                                                                                                                                                                                                            |
| `baseUrl`         | Where the API is. `anthropic`: defaults to `https://api.anthropic.com`. `openai-compatible`: required, and includes the path prefix, such as `https://gateway.example/v1`. Must be https, with no credentials and no query; `http://localhost` and `http://127.0.0.1` are allowed for a model server on the same machine. |
| `maxOutputTokens` | The most the model may write. Default 4000.                                                                                                                                                                                                                                                                               |
| `timeoutMs`       | How long one request may take, answer included. Default 120,000.                                                                                                                                                                                                                                                          |

What is sent:

- `anthropic`: `POST {baseUrl}/v1/messages` with the headers `x-api-key`, `anthropic-version: 2023-06-01` and `content-type: application/json`, and the body `{ model, max_tokens, messages: [{ role: "user", content: <prompt> }] }`. The answer is the text items of `content`, joined.
- `openai-compatible`: `POST {baseUrl}/chat/completions` with `Authorization: Bearer <key>`, and the body `{ model, max_tokens, messages: [{ role: "user", content: <prompt> }] }`. The answer is `choices[0].message.content`.

How it behaves:

- A redirect is never followed, so the key goes to the configured address and nowhere else.
- An answer cut off at `maxOutputTokens` is refused ("the answer was cut off at maxOutputTokens"), since a cut answer cannot be validated. Raise the setting.
- A 429, 503 or 529 is tried once more, after the wait the API asks for (at most 20 seconds; one second when it does not say). Nothing else is retried.
- A refusal is reported as its status and kind only, such as "the model API answered 401 (authentication_error)". The API's own message is not repeated, and the key is in no error or log.
- An answer larger than 4 MB is not read.

Not built: the native APIs of Amazon Bedrock and Google Vertex AI, which need each cloud's request signing. A gateway that speaks the OpenAI shape in front of them works today with `openai-compatible`.

## Run it read-only

The checks only need the agent to read a prompt and answer. Give it no more than that:

- With a preset, this is done for you: `claude-code` has no tools, `antigravity` runs in plan mode and sandboxed.
- With `command`, use the harness's own flags for read-only, no tools and no saved session. Never use a flag that skips its permission checks.
- With `api`, there is nothing to restrict: the model can only write text back.
- Name in `env` only the variables the harness needs. It gets no others.

Text from tickets, plans and diffs is fenced before it reaches the model, and what comes back is validated and can only ever be advice. Read-only is the second lock, for the day the first one fails.

## What has and has not been tried

| What                         | State                                                                                                                                                                                                                                                                                          |
| :--------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `command`, written out       | Tested against stand-in programs. No real harness has answered a real check.                                                                                                                                                                                                                   |
| `claude-code` preset         | Flags read from `claude --help` (version 2.1.x). Run once from `check --agent` on a machine that was not signed in: Claude Code accepted the flags and answered "Not logged in", which was reported as a failure. **Not run end to end with credentials**, so a real answer has not been seen. |
| `antigravity` preset         | Flags from earlier work with that harness. **Not run from Rangefinder.** The variable names in the examples are a guess at what your model platform needs.                                                                                                                                     |
| `api`, `anthropic`           | Built from the API's documentation and tested against a stand-in. **No real request has been made.**                                                                                                                                                                                           |
| `api`, `openai-compatible`   | The same: from documentation, against a stand-in, **no real request**. Some of OpenAI's own newer models are documented as wanting `max_completion_tokens` in place of `max_tokens`; if yours answers 400, that is the likely cause, and a gateway in front of it usually translates.          |
| The quality of real findings | Unknown until the first trial run. The model half is tested with stand-in answers.                                                                                                                                                                                                             |

In each case the first real run is the test, and `rangefinder check --agent` is the cheapest way to make it.

## Where it runs

`command` runs wherever the harness is installed: the driver's machine, or CI. The published image contains no harness, so there use `api`, or leave the agent out and run the rules only.

`config/example.agents.yaml` has every shape on this page, ready to copy.
