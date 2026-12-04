## Improved

- A panel whose query fails no longer fills with a red box of server text. A small warning sign
  in its header opens the details on hover or click: a plain sentence first, the data source's own
  text under "Technical details" with "Copy details", plus "Try again", "Inspect" and a link to the
  handbook ([When a panel shows an error](../../guide/panels.md#when-a-panel-shows-an-error)).
  Opened with the keyboard, the details take the focus, so Tab reaches every action. People who
  may not read the data source see the plain sentence and the request id, not the source's text.
- When a refresh fails, the panel keeps its last result and says since when ("As of 09:41"); when
  one of several queries fails, the panel draws the others and names the missing one.
- The most common failures (a query Kalzit cannot read, a query that would write, a data source
  that does not answer, a timeout, a refused sign-in, missing rights, a missing data source, a
  result that is too large) are said in plain words, in German and English.

## Checklist for Windows (manual)

- Open a dashboard with a panel whose SQL has a typo: the panel shows "The query failed" calmly,
  the header sign opens the details, and "Try again" runs the query again.
