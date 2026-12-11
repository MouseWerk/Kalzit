## Improved

- Graph algorithm steps on large results run faster on the server: a step writes what it found
  into the graph it answers instead of copying the whole graph first, and reads the graph's
  structure with less work, so quick steps such as reachable nodes or a shortest path no longer
  take about a second on a graph of 100,000 nodes.
