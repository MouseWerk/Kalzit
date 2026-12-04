## Improved

- Graph panels have a filter bar (button "Filter" or Shift+F): narrow nodes and edges by a number
  range with a histogram, a list of text values with their counts, or a time range. Filters
  combine with "and", values in one list with "or". What does not match is dimmed or hidden.
  Filters set in the panel editor are saved with the dashboard; a viewer's own filters stay for
  that person. They work offline and never change the query
  ([Filtering a graph](../../guide/graph-filters.md)).
- Verwaltung > Graph sets how many filters and values a filter bar may hold (20 and 200 by
  default); an organization may only lower them.

## Checklist for Windows (manual)

- Open a dashboard with a network panel, press Shift+F, add a number filter and a text filter,
  switch between dim and hide, reload: the filters are back.
- Delete removes a focused filter; "Remove all" empties the bar.
