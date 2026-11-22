# Configuration

One JSON file, named by `--config` or the `RANGEFINDER_CONFIG` environment variable. It lives outside this repository, with your other settings.

Three rules hold everywhere:

- **Unknown settings are refused.** A typo never becomes a silent default. Start-up fails and names the setting.
- **Secrets never go in the file.** Where a secret is needed, the file gives the **name** of an environment variable that holds it. A value that does not look like a variable name is refused without being echoed, so a secret pasted in by mistake is not printed.
- **Nothing is guessed.** A tracker status with no mapping is hidden and reported, not put in a likely stage.

Examples: `config/demo.json` (sample data), `config/example.jira.json`, `config/example.plan-check.json`.

## Top level

| Setting         | Required | Meaning                                                                                 |
| :-------------- | :------- | :-------------------------------------------------------------------------------------- |
| `server`        | no       | `host` (default `127.0.0.1`) and `port` (default `4400`).                               |
| `modules`       | yes      | `plan`, `review`, `boardSummary`: each `true` or `false`. See below.                    |
| `tracker`       | yes      | Where features, slices and tasks live.                                                  |
| `identity`      | yes      | How people are signed in.                                                               |
| `owningTeam`    | yes      | A team name, to show only that team's slices, or `null` for all.                        |
| `sourceControl` | no       | Where code and pull requests live. Default: none.                                       |
| `agent`         | no       | The headless agent used for the model part of the checks. Default: none, so rules only. |
| `board`         | no       | Limits and the stuck threshold for walk the board.                                      |
| `schedule`      | no       | What the server does on its own at set times. Default: nothing.                         |
| `notifier`      | no       | Where the morning summary is posted. Default: none.                                     |
| `demo`          | no       | Sample-data mode. Refused with a real tracker. Never set it for real use.               |

## `modules`

| Module         | What it switches                                                                                       |
| :------------- | :----------------------------------------------------------------------------------------------------- |
| `boardSummary` | The Walk the board page and `/api/board`.                                                              |
| `plan`         | Reserved for the plan screens in the web app. The `context` and `plan check` commands work regardless. |
| `review`       | Reserved for the review screen in the web app. The `review` command works regardless.                  |

## `tracker`

- `{ "kind": "none" }`: no tracker. For a team using only the review: every list of slices is empty, nothing can be written, and `owningTeam` must be `null`.
- `{ "kind": "memory" }`: the sample data.
- `{ "kind": "jira", ... }`: a Jira Cloud project. Every setting is in [jira.md](jira.md).

## `identity`

- `{ "kind": "local", "user": { "id", "name", "email" } }`: everyone is that one person. Only allowed when `server.host` is a loopback address (or in demo mode), and the server then answers only to loopback host names.
- `{ "kind": "trusted-proxy", ... }`: sign-in is done by an identity-aware proxy in front of Rangefinder, whose signed assertion is verified on every request. See [sign-in.md](sign-in.md).

## `sourceControl`

- `{ "kind": "none" }`: the default. Pull request sections are hidden and `review` is unavailable.
- `{ "kind": "memory" }`: sample pull requests, to go with the sample tracker.
- `{ "kind": "github", ... }`: see [github.md](github.md).

## `agent`

```json
"agent": {
  "kind": "command",
  "command": ["your-agent", "--print", "{prompt}"],
  "timeoutMs": 180000,
  "env": ["NAME_OF_A_VARIABLE_THE_AGENT_NEEDS"],
  "maxOutputBytes": 1000000
}
```

Any headless agent that takes a prompt and prints an answer. No harness is named in the code.

| Setting          | Meaning                                                                                                                                                                                              |
| :--------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `command`        | The program and its arguments, as a list (no shell is involved). `{prompt}` is replaced by the prompt, `{promptFile}` by the path of a file holding it, `{workDir}` by an empty temporary directory. |
| `timeoutMs`      | The agent and everything it started are stopped after this long. Default 180,000.                                                                                                                    |
| `env`            | The **names** of the environment variables passed through to the agent. It gets no others.                                                                                                           |
| `maxOutputBytes` | Output beyond this is refused. At most 2,000,000.                                                                                                                                                    |

Run the agent read-only and sandboxed, using its own flags for that. A prompt over about 100 KB cannot be passed as an argument; use `{promptFile}`. `config/example.plan-check.json` shows one harness's flags; they are taken from earlier work and not yet tried against that harness.

## `board`, `notifier` and `schedule`

See [board.md](board.md).

## Environment variables

| Variable                   | Meaning                                                                                            |
| :------------------------- | :------------------------------------------------------------------------------------------------- |
| `RANGEFINDER_CONFIG`       | Path of the config file.                                                                           |
| `RANGEFINDER_STATIC_DIR`   | Where the built web app is. Set in the image.                                                      |
| `RANGEFINDER_VERSION`      | Set at build time. Shown by `/healthz` and `--version`.                                            |
| whatever your config names | The secrets: tracker credentials, source control token, webhook address, anything the agent needs. |

## A whole file

```json
{
  "server": { "host": "0.0.0.0", "port": 4400 },
  "modules": { "plan": true, "review": true, "boardSummary": true },
  "tracker": {
    "kind": "jira",
    "baseUrl": "https://your-site.atlassian.net",
    "projectKey": "CLAIM",
    "auth": { "emailEnv": "RANGEFINDER_JIRA_EMAIL", "tokenEnv": "RANGEFINDER_JIRA_TOKEN" },
    "statusMap": {
      "To Do": "ready",
      "In Dev": "in-build",
      "Code Review": "in-review",
      "In QA": "in-testing",
      "Ready for Release": "ready-for-release",
      "Done": "released"
    },
    "owningTeamField": "customfield_10001"
  },
  "identity": {
    "kind": "trusted-proxy",
    "header": "x-your-proxy-jwt",
    "jwksUrl": "https://your-proxy.example/keys",
    "issuer": "https://your-proxy.example",
    "audience": "rangefinder"
  },
  "sourceControl": {
    "kind": "github",
    "tokenEnv": "RANGEFINDER_GITHUB_TOKEN",
    "repos": ["your-org/claims-service"]
  },
  "notifier": { "kind": "webhook", "urlEnv": "RANGEFINDER_CHAT_WEBHOOK", "format": "slack" },
  "board": { "staleAfterDays": 3 },
  "owningTeam": "Claims"
}
```
