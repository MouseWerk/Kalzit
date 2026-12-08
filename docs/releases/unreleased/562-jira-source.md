## Improved

- New data source Jira, for Jira Cloud and Jira Data Center or Server: issues found with JQL as a
  table with the fields you choose, a time series of created, resolved and open issues counted on
  the server, the sprints of a board and worklogs. Sign-in with the account's email and an API
  token (also with scopes) on Cloud or a personal access token on Data Center, a CA certificate
  for an internal certificate authority, and on Data Center an opt-in "Don't verify certificate"
  for servers with a self-signed certificate. Variables are
  always put into JQL as escaped text. The source only reads; at most 1,000 issues per query by
  default, up to 10,000. See [Jira](../../guide/jira.md).
- Data source forms show only the fields that belong to the choice above them (Jira's sign-in per
  deployment), and choices and fields can carry their own explanation.

## Checklist for Windows (manual)

- Add a Jira data source against a Jira Data Center over HTTPS with an internal CA:
  **Test connection** fails at the CA certificate without it and shows the Jira version, the
  account and its projects with it.
