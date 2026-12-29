---

title: Choose your backends
summary: Jira, Jira Server, Azure Boards, GitHub, GitLab, Bitbucket, Azure Repos and Confluence. Pick what you use.
---

[[shot backends]]

Each of the tracker, source control, documents and chat has a Backend choice. The choices come from one registry in the code, so what the page offers is what the server will accept. Every choice listed here is built. A kind listed before it is built would be marked "Not available yet" and could not be chosen, and the server would refuse it even if the page is bypassed.

| Part                | Built                                                                             |
| :------------------ | :-------------------------------------------------------------------------------- |
| Work                | Jira Cloud, Jira Server and Data Center, Azure Boards                             |
| Source control      | GitHub, GitLab (gitlab.com or self-managed), Bitbucket Cloud, Azure Repos         |
| Documents           | Confluence                                                                        |
| Chat posts          | Microsoft Teams, a generic webhook                                                |
| Alerts and measures | Prometheus, Grafana (read only, optional)                                         |
| Sign-in             | OpenID Connect, an identity-aware proxy, an AWS load balancer, the platform's own |

Choosing another kind shows the settings that kind needs, and switching drops the old kind's settings in the same save. Each part is checked before it is saved, and takes effect at once.

Secrets are named, never typed into a setting. A setting says `tokenEnv: JIRA_TOKEN`. On a shared server the secret is looked up in the tenant's own vault first.

## What is verified

Every one of these was tested against a stand-in. Prometheus, Grafana, GitLab, Bitbucket, Jira Server, Azure Boards and Azure Repos in particular were written from memory of their APIs and say so on their first line. See [status and limits](/status/).

Read more in [Jira](doc:jira), [Jira Server](doc:jira-server), [Azure Boards](doc:azure-boards), [GitHub](doc:github), [GitLab](doc:gitlab), [Bitbucket](doc:bitbucket), [Azure Repos](doc:azure-repos), [alerts and measures](doc:observability), [Atlassian sign-in with OAuth](doc:oauth) and [sign-in](doc:sign-in).
Read more in [Jira](doc:jira), [Jira Server](doc:jira-server), [Azure Boards](doc:azure-boards), [GitHub](doc:github), [GitLab](doc:gitlab), [Bitbucket](doc:bitbucket), [Azure Repos](doc:azure-repos), [deployments from GitHub or GitLab](doc:deployments), [Atlassian sign-in with OAuth](doc:oauth) and [sign-in](doc:sign-in).
