---

title: The settings wizard
summary: A first-run checklist and helpers that suggest values, check them, and never save them for you.
---

[[shot first-run]]

The first admin of a new deployment does not need to be told where to start. Until an admin puts it away, the home page says "This Rangefinder is new" with a link to the first-run checklist.

The checklist has nine steps: connect Jira, connect GitHub, connect Confluence (optional), say which Jira status is which stage, stories that are really tasks (optional), have a second admin, sign-in, check the settings against Jira and GitHub, and run the Setup check. Each says what it is for, whether it is done, and whether it is set in the config file or in the app. Done is read from the settings now in use, every time the page opens.

## Two kinds of setting

[[shot settings]]

| Where it lives       | Examples                                                               | How you change it                                           |
| :------------------- | :--------------------------------------------------------------------- | :---------------------------------------------------------- |
| The config file      | Sign-in, admins, the store, the Jira address and credentials by name   | Edit the file and redeploy. The helpers only suggest values |
| The app, by an admin | Which status is which stage, board limits, repositories, the main line | The Settings page, no restart                               |

## The helpers

Each "Suggest" button follows the same rules. It is admin only, read only, fills the form without saving, and says what it could not decide. You check the values and press Save yourself. A suggestion reads Jira or GitHub through the credentials already configured. Nothing is read from anywhere else.

Every change to a setting is recorded with who and when. Secrets are write only: set, replace and delete, never shown again.

Read more in [setting up with the Settings page](doc:setup-walkthrough) and [settings, admins, the store and the vault](doc:settings).
