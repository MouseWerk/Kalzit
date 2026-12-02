## Fixed

- In Explore and on a saved analysis, a drawing (a graph, a chart, a map) now takes the room the window leaves below the query, down to the bottom of the page, instead of a short box of fixed height. A table, documents, a schema, paths or a trace is as tall as its content, without an empty frame below a few rows; a longer one stops at the bottom of the page and scrolls inside. On a phone a long result keeps its height up to one screen while the page scrolls. In a small window the result keeps its former least height and the page scrolls. On a graph source, the Schema tab drawn as a graph also fills that room; the schema as a list and the Plan tab's tree are as tall as their content. A short trace with a span open keeps the trace's room, so the span's details are not cut off.
- In a graph, the selection bar and the quick actions ("Find path", "Most important nodes") are one floating bar, and neither it nor the answer of "Most important nodes" covers the minimap or its fold button; in a narrow panel the bar moves above the minimap.
- The dashed frame of a rectangle or lasso selection no longer stays on the graph: it goes when the drag ends, on Escape, and when the drag is interrupted, and while you drag it stays inside the graph.
- The bright frame no longer appears around a graph you work on with the mouse, also not after a key such as Escape; a graph reached with the Tab key shows a quiet frame inside its edges.

## Checklist for Windows (manual)

- In Explore, run a Neo4j query that returns a graph in a large window: the graph reaches down to the bottom of the page. Select two nodes, open "Most important nodes", and check that the bar, the list and the minimap do not cover each other; then draw a rectangle selection and check that its frame disappears when you let go.
