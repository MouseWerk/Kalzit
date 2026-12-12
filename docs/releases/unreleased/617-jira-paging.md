## Improved

- Jira panels load much faster: Kalzit reads up to 1,000 issues per request where Jira allows it, reads the pages of Jira Data Center several at a time, and asks for the account details and the field list together with the first page. A time series over 10,000 issues no longer runs into the 30 s limit.
- Worklogs of many issues are read several issues at a time.
- When Jira asks Kalzit to slow down, all panels of that Jira source wait together instead of each running into the limit on its own; Kalzit sends at most four requests to one Jira source at a time and also understands Jira's wait time when it is given as a date.
