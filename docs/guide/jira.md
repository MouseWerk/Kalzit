English | [Deutsch](de/jira.md)

# Jira

Kalzit reads issues from Jira Cloud and from Jira Data Center or Server with JQL, Jira's query
language. Each query has one **result**, and each result has one fixed shape: **Issues**, **Time
series**, **Sprints** and **Worklogs** are tables (`frame`), **Issue links** a graph (`graph`).
Versions and issues can also appear as annotations on dashboards. The source only reads; Kalzit
never creates or changes anything in Jira through it.

## Connecting

Add a data source of the kind **Jira** under **Data sources** > **Add data source** (group
**Issues and operations**).

| Setting | Meaning |
|---|---|
| Where does your Jira run? | **Jira Cloud** (addresses ending in `.atlassian.net`) or **Data Center / Server** |
| Address | The address you open Jira at, with its context path if it has one (`https://intern.example/jira`); plain `http` works too, with a warning that the token travels unencrypted |
| Email of the Jira account, API token | Cloud: the account's email and an API token from your Atlassian account (**Security** > **API tokens**); the password does not work |
| API token with scopes | Cloud: on for a token with scopes. It needs `read:jira-work` and `read:jira-user`, for sprints also `read:board-scope:jira-software` and `read:sprint:jira-software`. Such tokens only work through Atlassian's API address, so Kalzit then sends its requests to `api.atlassian.com` with your site's cloud ID |
| Personal access token | Data Center: in Jira under **Profile** > **Personal access tokens** (Jira 8.14 and newer) |
| CA certificate | Data Center with an internal certificate authority: its certificate in PEM |
| Don’t verify certificate | Data Center: accepts any certificate (off by default); see below |
| Issues per query | 1,000 by default; a query may raise it up to 10,000 |
| Hide people in worklogs | Worklogs then show time per issue and day, without names |

Tokens are stored encrypted and never shown again. For a certificate of your own CA, paste that CA
under **CA certificate**: the check stays on. Where you cannot get it, **Don’t verify
certificate** accepts the server's certificate unchecked; the connection stays encrypted, but the
token goes to whoever answers at that address. See
[Certificates and plain http](data-sources.md#certificates-and-plain-http).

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

- **Issue links**: a graph. Issues are nodes with their issue type as label and the chosen fields
  as properties; links are directed edges named as Jira names them (`blocks`), parents and
  subtasks edges of their own (`parent of`). Linked issues the JQL does not match show what Jira
  tells in the link (key, summary, status, priority, type) at no further request; their property
  `outside` is `true`, and they are drawn with a dashed border unless a style rule sets one. Each
  kind of edge, and the neighbours, can be turned off. At most 500 issues from the JQL and 2,000 nodes. The graph gets everything
  the canvas can do: layouts, style rules, algorithms and paths, filters.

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

## Annotations from Jira

In the dashboard settings under **Annotations**, an annotation query on a Jira source starts from
one of two templates:

- **Versions (releases)**: the versions of a project, released ones or all with a date, as points
  on their release date. Text `{name}: {description}`, tags `release` and the project key.
- **Issues by JQL**: for example `project = OPS AND issuetype = Incident AND $__timeFilter(created)`,
  as spans from created to resolved; open issues run until now. Text `{key} {summary}`, tags the
  issue's labels and priority.

The **mapping** below says which field is the time and the end, the text (a field in curly
brackets puts in its value) and the tags; the template fills it in, and you can change it. A date
without a time of day is a point at 00:00 in the dashboard's time zone, marked "all day". At most
200 annotations in the time range unless the query says otherwise. Opening an annotation shows
its text, tags and a link into Jira; it is changed only in Jira. Viewers see the annotations
because the query belongs to the saved dashboard.

## Read-only

The source calls only a fixed list of reading endpoints: search, fields, projects, versions,
boards, sprints, worklogs and the account's own details. The query form has no path or method of its own.
Alerts to Jira go through a contact point in Alerting with an access of its own, never through
this source's token.

## Alerts as Jira issues

A contact point of the kind **Jira** (Alerting > Contact points) opens an issue when an alert
fires. It has its own access to write: an account that may create, comment on and transition
issues in the target project, nothing else. On Jira Cloud that is the account's email and an API
token, on Data Center a personal access token. For now the contact point needs a classic API
token of the site; API tokens with scopes work for the data source, not here yet. The address
starts with `https://`; plain `http://` works too, with a warning. **Don’t verify certificate** works as for webhooks; changing it needs the
token again. The token is stored encrypted and never shown
again. **From data source** takes only the address, the deployment and the CA certificate of a
Jira source, never its token.

1. Enter the address and the access, then **Load from Jira**: projects, issue types, priorities
   and statuses. Without a connection the stored values stay and can be changed as text.
2. Choose the project and the issue type, the summary (with placeholders such as `{group}`,
   `{count}` and `{label.severity}`), an optional introduction and the labels.
3. Optionally map the values of a label (such as `severity`) to Jira priorities, highest first.
4. Choose what a resolve does: write a comment (default), transition the issue to a status and
   comment, or nothing.
5. If the issue type requires fields Kalzit does not fill, set fixed values for them.
6. **Check** reads Jira and writes nothing: project, issue type, the account's permissions, the
   status and the required fields. **Create test issue** opens one real issue with the label
   `kalzit-test`; Kalzit does not close it.

One alert, one issue: Kalzit puts a label `kalzit-<fingerprint>` on the issue and finds it again
by it. While the issue is open, new or resolved instances and escalations add a comment, a
repetition without change adds nothing. Once it is closed, the next firing opens a new issue that
names the old one. The issue holds what Slack and mail hold too: labels, reduced values and
conditions, never raw data.

The history shows the issue key with a link into Jira, to people who may read the rule's source
only. Deliveries follow the same rules as the other contact points: retries, limits and the
outbound proxy.

## When Jira is not reachable

Only the panels of this source show a calm note; the dashboard, other sources and Alerting keep
running. Alert rules on a Jira source go to the state **Error**, as with any source. Kalzit loads
nothing from Atlassian: no fonts, images or scripts.

## Versions

Jira Cloud, and Jira Data Center 10.3 LTS and 11.3 LTS and newer. Older releases are not refused;
the test says that Kalzit is not tested with them.
