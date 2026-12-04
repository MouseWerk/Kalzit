## Fixed

- People who may see a dashboard or saved analysis but not its data source no longer see the data source's own error text when a panel fails, whether it loads, refreshes live, lists a variable's values, shows annotations, field distributions or template choices, is exported, snapshotted or summarized by AI; they see that the query failed, with a request id their administrator can look up in the server log. People who may read or query the data source still see the full error.
- Report runs and failure mails no longer contain a data source's own error text; they name the failed query and a log id the administrator can look up in the server log.
