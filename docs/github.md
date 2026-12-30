# Connecting GitHub

Rangefinder reads pull requests and files from the repositories you list, and nothing else. Where it writes, it leaves comments. There is no code in it that approves, requests changes, closes or pushes. It can do two more things, both off unless an admin turns them on ([pr-actions.md](pr-actions.md)): merge one pull request as the signed-in person who asks, with their own GitHub account, and leave the review's result as a commit status with the deployment's own credential. It never merges by itself.

## What you need

1. A credential that can read the repositories, and, to publish reviews, comment on pull requests. Either of:
   - a **token** for an account (a personal access token; a dedicated account is best), or
   - a **GitHub App** that Rangefinder acts as: see [Using a GitHub App](#using-a-github-app).

   Comments are written as that account or app, and say on whose behalf.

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

| Setting                  | Meaning                                                                                                                                                                                                                 |
| :----------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tokenEnv`               | The **name** of the environment variable holding the token. Give this or `app`, never both.                                                                                                                             |
| `app`                    | Instead of a token: the GitHub App to act as. See [Using a GitHub App](#using-a-github-app).                                                                                                                            |
| `repos`                  | The only repositories Rangefinder may look at. Any other is treated as not found and is never requested. An admin can change the list on the Settings page, using only owners listed here ([settings.md](settings.md)). |
| `login`                  | The account comments are written as. Leave it out and GitHub is asked once (an app is `its-slug[bot]`). An installation token pasted into `tokenEnv` needs it written.                                                  |
| `apiUrl`                 | Default `https://api.github.com`. An origin only.                                                                                                                                                                       |
| `maxDiffBytes`           | A larger diff is cut and marked as cut. Default 400,000.                                                                                                                                                                |
| `maxPullRequestsScanned` | How many of a repo's most recently updated pull requests are searched for a slice's keys. Default 300.                                                                                                                  |

Also available: `apiVersion`, `timeoutMs`, `maxFileBytes`, `maxChangedFiles`.

## Using a GitHub App

A GitHub App is an identity of its own: no person's account is behind it, an organisation can see exactly what it may do, and its comments appear as `your-app[bot]`. The tokens GitHub gives an app last one hour, so a token pasted into `tokenEnv` would stop working within the hour. With `app`, Rangefinder holds the app's private key and makes those tokens itself, as it needs them.

### What to create

1. **The app.** In GitHub: Settings, Developer settings, GitHub Apps, New GitHub App (for an organisation, the organisation's settings). It needs a name and a homepage address; switch the webhook off, since Rangefinder receives nothing from GitHub.
2. **Its permissions**, all under "Repository permissions":
   - **Contents**: read
   - **Metadata**: read (GitHub sets this itself)
   - **Pull requests**: read and write (read is enough if you never use `--publish`)

   **Issues** is not needed. Rangefinder writes its summary as a comment on the pull request's conversation, and GitHub takes the "Pull requests" permission for that. No organisation or account permission is needed, and no event subscription.

3. **A private key.** On the app's page, under "Private keys", choose "Generate a private key". GitHub downloads a `.pem` file once. That file is the secret: keep it where your other secrets live.
4. **An installation.** On the app's page choose "Install App", pick the organisation (or account), and choose "Only select repositories" with the ones listed in `repos`. Where you are not an owner of the organisation, GitHub turns this into a request that an owner has to approve; nothing works until they have.

The **client ID** and **client secret** shown on the app's page are for signing people in through GitHub: see [Letting people connect their own GitHub account](#letting-people-connect-their-own-github-account). They are not used for the app's own access. The client secret is not a token and is not the private key: put in either's place, GitHub answers 401.

### What goes in the config

```yaml
sourceControl:
  kind: github
  app:
    appId: "123456" # "App ID" on the app's page; the client id (Iv23...) works too
    installationId: "7890123" # optional
    privateKeyEnv: RANGEFINDER_GITHUB_APP_KEY # the NAME of the variable holding the key
  repos:
    - your-org/claims-service
```

| Setting                 | Meaning                                                                                                                                                                                                                                                                                                           |
| :---------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app.appId`             | The app's number ("App ID"), or its client ID. Not the client secret.                                                                                                                                                                                                                                             |
| `app.installationId`    | Which installation to act as: the number at the end of the installation's settings address. Leave it out and GitHub is asked which installation covers each owner in `repos`. It must be left out when `repos` has more than one owner: each owner has its own installation, and the config is refused otherwise. |
| `app.privateKeyEnv`     | The **name** of the environment variable holding the key: the whole text of the `.pem` file. Where a variable can only hold one line, write each line break as `\n`.                                                                                                                                              |
| `app.privateKeyFileEnv` | Instead of `privateKeyEnv`: the **name** of an environment variable holding the **path** of the `.pem` file, for where a file is easier to mount than a long variable. Give one of the two.                                                                                                                       |

```bash
export RANGEFINDER_GITHUB_APP_KEY="$(cat /path/to/your-app.private-key.pem)"
# or, with privateKeyFileEnv: RANGEFINDER_GITHUB_APP_KEY_FILE in the config
export RANGEFINDER_GITHUB_APP_KEY_FILE=/run/secrets/github-app.pem
```

### How it behaves

- The key is read once, when Rangefinder starts, and is only used to sign. It is sent nowhere and appears in no error, log or output.
- A token is made the first time one is needed, kept in memory, and replaced when it is within five minutes of expiring. Nothing is written to disk, so a restart simply makes a new one.
- Where `repos` names more than one owner, each owner has its own installation of the app, and Rangefinder keeps a token for each.
- If GitHub refuses a token it was happy with a moment ago, Rangefinder makes one new token and tries once more, then reports the refusal.
- A token is asked for with everything the installation allows. What Rangefinder may see is bounded by the repositories you chose when installing the app, and again by `repos`.

Three things to know:

- `login` must be left out when `app` is set. The app says who it is, and that account is the one whose comments Rangefinder trusts as its own.
- Whatever `apiUrl` names receives the app's signed claim and the tokens made from it. Leave it at GitHub's own address unless you run your own.
- The lookup of an owner's installation asks about the first repo listed for that owner. If the app is installed on selected repositories only, list one of those first.

## Setting up the app, start to finish

One GitHub App does both jobs: it is what Rangefinder acts as (above), and it is what people sign in through. If you only want the first, stop after step 5.

| #   | Where                                        | Do this                                                                                                                                                             |
| :-- | :------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | GitHub, Developer settings, GitHub Apps, New | Name it, give any homepage address, switch the **webhook off**.                                                                                                     |
| 2   | Repository permissions                       | **Contents** read, **Pull requests** read and write. Nothing under account or organisation permissions.                                                             |
| 3   | "Where can this app be installed?"           | "Only on this account" is right for one organisation.                                                                                                               |
| 4   | Private keys                                 | Generate one. Keep the `.pem` with your other secrets.                                                                                                              |
| 5   | Install App                                  | Choose "Only select repositories": the ones in `repos`. An organisation owner may have to approve.                                                                  |
| 6   | Identifying and authorizing users            | Callback URL `<where people reach Rangefinder>/api/connection/github/callback`. Leave "Expire user authorization tokens" on. Make a client secret.                  |
| 7   | Rangefinder's config                         | `app` (steps 1 to 5) and `userAuth` (step 6), as in the two examples above. Put the key and the client secret in environment variables and name them in the config. |
| 8   | Rangefinder's deployment                     | Give it a store (people's sign-ins are kept there, sealed) and `server.publicUrl`.                                                                                  |
| 9   | Run `rangefinder check`                      | The Source control section should name the app and the installation. Then sign in from the Connections page.                                                        |

Nothing in this list needs the webhook, the "Issues" permission, or any permission to write code. If the app was made with more than this, take the extras off. The app itself never merges: a merge is made with a person's own sign-in, not the app's key, so an app with only the permissions above cannot be made to merge. Only if you turn on the review's commit status ([pr-actions.md](pr-actions.md#the-reviews-commit-status)) does the app (or the token) need one more: **Commit statuses** read and write.

## When it does not work

| What you see                                                               | What it usually is                                                                                                                                           |
| :------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check` says GitHub refused the app's key                                  | The `.pem` is not the one generated for this app, or its lines were joined: write line breaks as `\n`, or use `privateKeyFileEnv`.                           |
| `check` says no installation                                               | The app is not installed on that owner, or the repo is not among the selected repositories. Install it, or add the repository.                               |
| `check` says the app may not do this                                       | The installation is suspended, or new permissions are waiting to be accepted by an owner.                                                                    |
| The Connections page does not offer "Connect with GitHub"                  | `userAuth` is missing from the config, or there is no store: the page says which.                                                                            |
| "That sign-in did not start from here, was already used, or took too long" | The page was left open more than ten minutes, or the callback address registered on the app is not exactly `redirectUri`.                                    |
| GitHub says the redirect address is not valid                              | The callback registered on the app differs from `redirectUri` in scheme, host, port or path.                                                                 |
| "Your GitHub sign-in has ended" when running a review                      | The person's sign-in lapsed or was withdrawn at GitHub. Connect again; nothing was posted.                                                                   |
| Findings appear as the app, not the person                                 | The person has not connected, or `userAuth` is not in the config. Only the inline findings are theirs; the summary always comes from the configured account. |

## Check it

```bash
export RANGEFINDER_GITHUB_TOKEN=...      # the name your config gives
node packages/cli/dist/bin.js check --config /path/to/your-config.yaml
```

The "Source control" section says which kind of credential is in use (a token, or a GitHub App with its app id), which account it acts as and, for each repository listed, whether it can be read. For an app it also says that a token could be made, and for which installation. It costs one read per repository and leaves no comment. See "Checking your setup" in [guide.md](guide.md#checking-your-setup).

If a token is refused with 401, check what was put in the variable: a GitHub App's client secret is not a token. Use `app` as above, or a personal access token.

## What it is used for

- **A slice's pull requests.** The slice page lists pull requests whose title, branch name or description mentions the slice or one of its tasks, in the repos those tasks name. A task names its repo with a tracker label such as `repo:your-org/claims-service`.
- **Review.** `rangefinder review owner/name#123` reads the pull request, its diff and the repo's `.rangefinder/*.md` guidance. See [review.md](review.md).

- **Who might review a task.** When a plan is approved, the people who changed a task's files lately are suggested as its reviewer: one request for the commits of each path (`GET /repos/{repo}/commits?path=...`), at most 10 paths of a task and 30 commits of each. Shown to the person approving and nowhere else ([plan-check.md](plan-check.md)). Accounts whose name ends in `[bot]` are left out.
- **Who reviews a pull request.** For a high-risk task with a named reviewer, the review reads who was asked to review the pull request and who has reviewed it (`GET .../requested_reviewers` and `GET .../reviews`), to point out when the named person is not among them ([review.md](review.md)). It only reads: nothing here asks anybody for a review. Both need read access to contents and pull requests, which the adapter already needs.

## How its own comments are recognised

A comment is treated as Rangefinder's only if it carries Rangefinder's marker **and** was written by the configured account (for an app, `its-slug[bot]`). The marker alone is text anyone can type, so a comment by anyone else is never replaced or trusted, whatever it contains.

## Not yet proved

The adapter is tested against a stand-in for GitHub's API. It has not been run against GitHub itself; that includes acting as a GitHub App, where the addresses asked for and the shape of the answers are taken from GitHub's documentation. GitHub Enterprise Server is not supported yet: its API lives under a path (`/api/v3`), and `apiUrl` accepts an origin only. The three reads added for risk tiers (the commits of a path, the reviewers asked, the reviews left) are written from memory of GitHub's REST API and have been run only against the stand-in.

## Letting people connect their own GitHub account

With `userAuth`, each person can sign in with GitHub from the **Connections** page. Rangefinder then keeps that person's own GitHub sign-in, sealed in the store, and can say who is connected, check it, and remove it. Rangefinder keeps and renews the sign-in, and uses it for two things: when a person runs a review, the **inline findings** are left as a review by that person's own GitHub account, with their own token, and say on whose behalf as before; and, only where an admin has turned `prActions.merges` on, when that person confirms a merge from a review page, the pull request is merged with their own token ([pr-actions.md](pr-actions.md)). Someone who has not connected GitHub leaves them as the token or app above, as before.

The **summary comment and its record** stay with the configured account. That is deliberate: the record inside it is believed only because the account that owns it wrote it, and a record that anyone's own account could write would be one anyone could forge. So one pull request has one summary, whoever ran the review, and the decisions on findings are written there too.

A person whose sign-in has ended is not quietly given the shared account: the run is refused with "Your GitHub sign-in has ended. Connect again on the Connections page. Nothing was posted." Their token can reach no more than both the app and they may reach, and only the repositories in `repos`.

It uses the **same GitHub App** as above, through its user access tokens. A person's token can do no more than both the app and the person may do.

### Merging with it

The same sign-in is what lets a person merge a pull request from its review page, as themselves, when an admin has turned `prActions.merges` on. A person's token can do no more than both the app and the person may do, so the app's **Pull requests** write permission is what lets a person merge at all, and the person's own rights on the repository still decide. Nothing merges with the app's key. See [pr-actions.md](pr-actions.md).

### What to add to the app

1. On the app's page, under "Identifying and authorizing users", set the **callback URL** to `https://your-rangefinder/api/connection/github/callback` (for a try on your own machine, `http://localhost:4400/api/connection/github/callback`).
2. Leave "Expire user authorization tokens" **on**. Tokens then last eight hours and are renewed by Rangefinder with a refresh token that lasts six months. (An app with expiry off gives tokens that never end: that works, and says nothing about lapsing.)
3. Make a **client secret** on the same page. Keep it with your other secrets.
4. Under "Account permissions" none are needed. The repository permissions are the ones in [What to create](#what-to-create).

### What goes in the config

```yaml
sourceControl:
  kind: github
  app: { ... } # as above
  repos: [your-org/claims-service]
  userAuth:
    clientId: Iv23liXXXXXXXXXXXXXX # "Client ID" on the app's page: not a secret
    clientSecretEnv: RANGEFINDER_GITHUB_CLIENT_SECRET # the NAME of the variable holding the client secret
    redirectUri: https://your-rangefinder/api/connection/github/callback # optional with server.publicUrl
```

| Setting           | Meaning                                                                                                                                                               |
| :---------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `clientId`        | The app's "Client ID". Not the App ID, and not a secret.                                                                                                              |
| `clientSecretEnv` | The **name** of the environment variable holding the client secret.                                                                                                   |
| `redirectUri`     | Exactly the callback registered on the app: https (or `http://localhost`), then `/api/connection/github/callback`. Left out, it is `server.publicUrl` plus that path. |

A store is needed (each person's sign-in is kept there, sealed, and no admin can read it). Sign-in is always to github.com's own sign-in address; the client secret goes only in the body of a request to GitHub's token address.

### What people see

The Connections page has a **Your GitHub connection** section: connect, test, connect again (when GitHub has withdrawn the sign-in, or ahead of the six months), and disconnect. Disconnecting forgets the sign-in here; to withdraw it at GitHub too, the person removes the app in their GitHub settings. An admin sees only how many people are connected.
