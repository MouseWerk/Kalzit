## Improved

- Jira as a contact point in Alerting: a firing alert opens one issue, further changes and
  escalations add comments, and a resolve comments or moves the issue to a status you choose.
  The contact point has its own access to write, a check that writes nothing, a test issue, a
  priority from a label and fixed values for required fields. The history links the issue for
  people who may read the rule's source. See [Jira](../../guide/jira.md).

## Checklist for Windows (manual)

- Create a Jira contact point against a Jira test project, run **Check** and **Create test
  issue**, then let a test rule fire and resolve: one issue, a comment on resolve.
- Check against a real Jira Cloud and a Data Center 10.3 or 11.3 what the tests take from the
  documentation only: the key of the field list in `createmeta` for an issue type (`fields`,
  `values` or `results`), `to.id` and `to.name` of each transition, and the permission keys in
  `mypermissions` (`CREATE_ISSUES`, `ADD_COMMENTS`, `TRANSITION_ISSUES`).
