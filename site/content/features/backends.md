---

title: Choose your backends
summary: Jira, GitHub, GitLab, Bitbucket, Azure Repos and Confluence. Pick what you use. A planned backend is listed and cannot be picked yet.
---

[[shot backends]]

Each of the tracker, source control, documents and chat has a Backend choice. The choices come from one registry in the code, so what the page offers is what the server will accept. A choice marked "Not available yet" cannot be chosen, and the server refuses it even if the page is bypassed.

| Part           | Built                                                                             | Planned                                   |
| :------------- | :-------------------------------------------------------------------------------- | :---------------------------------------- |
| Work           | Jira Cloud                                                                        | Azure Boards, Jira Server and Data Center |
| Source control | GitHub, GitLab (gitlab.com or self-managed), Bitbucket Cloud, Azure Repos         |                                           |
| Documents      | Confluence                                                                        |                                           |
| Chat posts     | Microsoft Teams, a generic webhook                                                |                                           |
| Sign-in        | OpenID Connect, an identity-aware proxy, an AWS load balancer, the platform's own |                                           |

Choosing another kind shows the settings that kind needs, and switching drops the old kind's settings in the same save. Each part is checked before it is saved, and takes effect at once.

Secrets are named, never typed into a setting. A setting says `tokenEnv: JIRA_TOKEN`. On a shared server the secret is looked up in the tenant's own vault first.

## What is verified

Every one of these was tested against a stand-in. GitLab, Bitbucket and Azure Repos in particular were written from memory of their APIs and say so on their first line. See [status and limits](/status/).

Read more in [Jira](doc:jira), [GitHub](doc:github), [GitLab](doc:gitlab), [Bitbucket](doc:bitbucket), [Azure Repos](doc:azure-repos), [Atlassian sign-in with OAuth](doc:oauth) and [sign-in](doc:sign-in).
