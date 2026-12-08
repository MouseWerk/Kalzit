English | [Deutsch](de/jira.md)

# Jira

Kalzit reads issues from Jira Cloud and from Jira Data Center or Server with JQL, Jira's query
language. Each query has one **result**, and each result has one fixed shape: **Issues**, **Time
series**, **Sprints** and **Worklogs** are tables (`frame`). The source only reads; Kalzit never
creates or changes anything in Jira through it.

## Connecting

Add a data source of the kind **Jira** under **Data sources** > **Add data source** (group
**Issues and operations**).

| Setting | Meaning |
|---|---|
| Where does your Jira run? | **Jira Cloud** (addresses ending in `.atlassian.net`) or **Data Center / Server** |
| Address | The address you open Jira at, `https` only, with its context path if it has one (`https://intern.example/jira`) |
| Email of the Jira account, API token | Cloud: the account's email and an API token from your Atlassian account (**Security** > **API tokens**); the password does not work |
| API token with scopes | Cloud: on for a token with scopes. It needs `read:jira-work` and `read:jira-user`, for sprints also `read:board-scope:jira-software` and `read:sprint:jira-software`. Such tokens only work through Atlassian's API address, so Kalzit then sends its requests to `api.atlassian.com` with your site's cloud ID |
| Personal access token | Data Center: in Jira under **Profile** > **Personal access tokens** (Jira 8.14 and newer) |
| CA certificate | Data Center with an internal certificate authority: its certificate in PEM |
| Issues per query | 1,000 by default; a query may raise it up to 10,000 |
| Hide people in worklogs | Worklogs then show time per issue and day, without names |

Tokens are stored encrypted and never shown again. There is no switch to skip the certificate
check, not under advanced settings and not in provisioning files: a missing or wrong CA
certificate is an error at its field.

**Test connection** reads the server's details, the account and its projects. It names the
deployment and version, the account and how many projects it sees, and warns when the account may
also write (an account that only reads is better), when Jira Software (boards and sprints) is
missing, and when a Data Center release is older than the ones Kalzit is tested with (10.3 LTS
and newer). When the test finds the other deployment than the one chosen, it says so at the
field.

**Who sees what.** Whoever may query the source sees what its Jira account sees. Kalzit checks its
own rights on the source; it does not know Jira's rights per person. Give the account only the
projects that should be visible in Kalzit. Viewers run only the stored queries of dashboards;
their own JQL needs the right to query data sources.

## Queries

Choose the result, then write JQL:

```
project = SHOP AND issuetype = Bug AND $__timeFilter(created) ORDER BY created DESC
```

- **Issues**: one row per issue. The key comes first; **Fields** chooses the columns (summary,
  status, priority, assignee and created by default; your own fields too). Times are times,
  numbers are numbers, list fields such as labels are lists in the cell, people show by name.
  **At most** limits the issues; empty means the source's limit.
- **Time series**: created, resolved and the open backlog per hour, day or week. Jira cannot count
  over time, so Kalzit reads only the two time fields of the matching issues and counts on the
  server, in the time zone of the Jira account. A JQL that matches more than 10,000 issues stops
  with a sentence instead of drawing half a curve.
- **Sprints**: one row per sprint of a board (newest first), with its state, dates and the number
  of issues and of done issues. A JQL counts only its matches. Needs Jira Software.
- **Worklogs**: one row per entry started in the time range: issue, person, start, duration in
  seconds and comment.

**Time range and variables.** `$__timeFilter(created)` puts in the time range for a date field,
`$__from` and `$__to` its ends, as JQL dates in the time zone of the Jira account. Variables are
always put in as escaped JQL text, never raw: `labels in ($team)` becomes
`labels in ("web", "shop")` for a variable with two values. Inside quotes a variable takes one
value. `currentUser()` is always the source's Jira account, never the person at the screen.

**Limits.** Kalzit reads in pages of 100 issues. When Jira slows Kalzit down, it waits as long as
Jira asks and says so under the result. When a result is cut at the limit, a note above it says
how many issues there are about.

**Show request** in the inspector shows the requests Kalzit sent to Jira, with the time range and
variables put in; the token never appears there, in errors or in the audit log.

## Read-only

The source calls only a fixed list of reading endpoints: search, fields, projects, boards,
sprints, worklogs and the account's own details. The query form has no path or method of its own.
Alerts to Jira go through a contact point in Alerting with an access of its own, never through
this source's token.

## When Jira is not reachable

Only the panels of this source show a calm note; the dashboard, other sources and Alerting keep
running. Alert rules on a Jira source go to the state **Error**, as with any source. Kalzit loads
nothing from Atlassian: no fonts, images or scripts.

## Versions

Jira Cloud, and Jira Data Center 10.3 LTS and 11.3 LTS and newer. Older releases are not refused;
the test says that Kalzit is not tested with them.
