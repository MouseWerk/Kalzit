English | [Deutsch](de/graph-patterns.md)

# Graph patterns, search templates, schema and plans

For Neo4j, Memgraph and TigerGraph the query editor has two forms: **Pattern** (Muster) to draw
what you are looking for, and the text (Cypher or GSQL). Kalzit writes the query for a pattern and
always shows it. A pattern can be saved as a search template that people who may read it run with
their own values, viewers too. Beside the result, the **Schema** tab shows the source's labels and
edge types, and the **Plan** tab how the database works through a Cypher query. API: [graph
patterns](../api/datasources.md#graph-patterns).

## Drawing a pattern

Choose **Pattern** above the query. An empty pattern offers the labels of the source with their
counts; one click adds a node. Then:

- **Edges**: drag from one node to another in the drawing, or use **Edge from here** in the node's
  fields. Edge types that exist between the two labels come first.
- **Direction**: out, in or either way. **Length**: exactly one edge, or from–to (an upper bound is
  required; the server sets the highest, 6 unless an admin changed it).
- **Optional**: a dashed part; matches come without it too. GSQL has no optional parts: the
  builder says so at the edge and offers to make it required.
- **Conditions**: property, comparison and value. The comparisons follow the property's data type
  from the schema; a value that does not fit is marked before anything runs. Several conditions on
  one element hold all or any one of them; between elements "and" always holds. A point in time
  (date and time with a time zone) can lie **in the dashboard's time range**: the search then takes
  the range it runs with (on a dashboard the dashboard's, in Explore the one chosen there). Cypher
  has it, GSQL does not.
- **Only these nodes**: paste the database's own ids into a list.
- **Name in the pattern**: what the element is called in the query.

The drawing is for the pointer. The **List** shows the same pattern for the keyboard and screen
readers, one row per element in the order of the query; on a narrow screen it is the default. Keys
in the list: N new node, E new edge, R turn an edge around, O optional or required, B condition,
Delete remove, L drawing or list.

Under the drawing the pattern reads as a sentence, and **Generated query** shows the text Kalzit
writes, read-only; the chosen element's part of it is tinted. **Edit as Cypher** (or GSQL) takes it
into the text. From then on the text runs; **Open as pattern** reads a text back when the whole
query can be drawn, and otherwise says which part a pattern cannot hold.

A pattern shows at most 500 matches unless you change it. When it reaches the limit, Kalzit says so
without counting; **Count matches** counts them with a second query. Parts without a connection are
refused: draw an edge between them or remove a part.

## Variables and pasted values

Type `$name` in a value field, or choose **As variable**, and the value becomes a variable. In
Explore you give it a sample value; on a dashboard it takes the dashboard variable of the same
name. Values always go to the database as typed parameters, never as text in the query. **Paste
values** turns a column from a table into one list: one value per line, comma, semicolon or tab;
Kalzit names repeats, empty lines and values that do not fit the type, and after the run how many
of the values the source has.

## Search templates

**Save as search template** in the builder (or saving any Cypher query with `$names`) asks what
people enter: a label per input, and for text and numbers optionally a choice from the values of
one property (at most 200, with a search). The template lives with the saved analyses and follows
their places and rights. Everyone who may read it, viewers too, opens it under **Saved**, enters
the inputs and runs it; they run exactly the saved query and change only the inputs. **About this
search** shows what it does: the sentence, the pattern, the query as Kalzit wrote it when it was
saved, and when it was changed. A **fixed value** asks nobody: the template always runs with the
stored value. The kind **Search templates** in **Saved** lists only templates, with their inputs.

A panel can take a search template as its query: in the panel editor choose **From saved
analysis** and link the template. **From a search template** then says, per input, where its value
comes from: the dashboard variable of the same name, another dashboard variable, or a fixed value.
When someone changes the template, the panel follows.

## Reading the schema

The **Schema** tab (and **Schema of the source** in the builder) draws labels as nodes and edge
types as edges with their counts, or lists them per label with each property's data type. Under it
Kalzit says where the schema comes from: the database's statistics (Neo4j, Memgraph with schema
info), a sample (Memgraph without schema info: rare labels may be missing), or TigerGraph's schema
without counts, where **Count** counts one label on request. **Use in the pattern** adds a label as
a node.

## Reading a plan

The **Plan** tab shows how Neo4j or Memgraph works through a Cypher query, as a tree read from the
bottom up: each step in a sentence, the operator's name beside it. **Plan only** does not run the
query; **With measurement** runs it once, read-only and within the source's limits, after asking.
A few hints in plain language say what may help, such as an index for a filter after a label scan;
Kalzit creates no indexes. TigerGraph has no general plan for GSQL, and the tab says so.
