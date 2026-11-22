# Connecting GitHub

Rangefinder reads pull requests and files from the repositories you list, and nothing else. Where it writes, it only ever leaves comments. There is no code in it that approves, requests changes, merges, closes or pushes.

## What you need

1. A token for an account that can read the repositories. To publish reviews it must also be able to comment on pull requests. A dedicated account (or a GitHub App installation) is best: comments are written as that account and say on whose behalf.
2. The list of repositories, as `owner/name`.

For a fine-grained token: read access to **Contents** and **Metadata**, and read and write access to **Pull requests** (read is enough if you never use `--publish`).

## Config

```yaml
sourceControl:
  kind: github
  tokenEnv: RANGEFINDER_GITHUB_TOKEN
  repos:
    - your-org/claims-service
    - your-org/ios-app
```

| Setting                  | Meaning                                                                                                                                |
| :----------------------- | :------------------------------------------------------------------------------------------------------------------------------------- |
| `tokenEnv`               | The **name** of the environment variable holding the token.                                                                            |
| `repos`                  | The only repositories Rangefinder may look at. Any other is treated as not found and is never requested.                               |
| `login`                  | The account the token acts as. Leave it out and GitHub is asked once. An app installation token needs it written, as in `my-app[bot]`. |
| `apiUrl`                 | Default `https://api.github.com`. An origin only.                                                                                      |
| `maxDiffBytes`           | A larger diff is cut and marked as cut. Default 400,000.                                                                               |
| `maxPullRequestsScanned` | How many of a repo's most recently updated pull requests are searched for a slice's keys. Default 300.                                 |

Also available: `apiVersion`, `timeoutMs`, `maxFileBytes`, `maxChangedFiles`.

## Check it

```bash
export RANGEFINDER_GITHUB_TOKEN=...      # the name your config gives
node packages/cli/dist/bin.js check --config /path/to/your-config.yaml
```

The "Source control" section says which account the token acts as and, for each repository listed, whether it can be read. It costs one read per repository and leaves no comment. See "Checking your setup" in [guide.md](guide.md#checking-your-setup).

## What it is used for

- **A slice's pull requests.** The slice page lists pull requests whose title, branch name or description mentions the slice or one of its tasks, in the repos those tasks name. A task names its repo with a tracker label such as `repo:your-org/claims-service`.
- **Review.** `rangefinder review owner/name#123` reads the pull request, its diff and the repo's `.rangefinder/*.md` guidance. See [review.md](review.md).

## How its own comments are recognised

A comment is treated as Rangefinder's only if it carries Rangefinder's marker **and** was written by the configured account. The marker alone is text anyone can type, so a comment by anyone else is never replaced or trusted, whatever it contains.

## Not yet proved

The adapter is tested against a stand-in for GitHub's API. It has not been run against GitHub itself. GitHub Enterprise Server is not supported yet: its API lives under a path (`/api/v3`), and `apiUrl` accepts an origin only.
