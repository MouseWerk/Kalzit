# Filtering a graph

The filter bar of a network or hierarchy panel narrows what you look at without changing the
query: a range for numbers, a list of values for text and a time range for dates, on the nodes of
one label or the edges of one type. It filters the result the panel has loaded, in your browser;
nothing is asked of the database, and it works offline.

## Opening the bar

**Filter** in the panel's tools, or **Shift+F** with the focus on the drawing, opens the bar under
the tools. Without a filter it suggests a few properties of the result to start with. **+ Filter**
lists every property of the result, grouped by node label and edge type, with what it holds:
"Number · 19 to 349", "Text · 3 values", "Date · 1 Mar 2026 to 31 May 2026". The label and the
degree of all nodes and the type of all edges are offered too. The search finds a property by its
name or its label.

## The cards

A filter is a chip in the bar: its name, what it lets through and how many of its nodes or edges
match ("Product · price: 25 to 200 · 4 of 6"). The chip opens its card:

- **Numbers** show a histogram of the values with two handles; **From** and **To** take typed
  values. An end at the edge of the data stays open, so values loaded later still pass.
  **Show as table** lists the histogram's ranges and counts instead.
- **Text** shows the values with how often they occur, the most frequent first, and a search.
  Tick the values to keep; between them it is "or". **All**, **None** and **Invert** change the
  whole list. With many values the list shows the most frequent (200 by default) and the ones you
  chose on top; the search finds all of them. No value ticked lets everything pass.
- **Dates** take a range of days, both days included, in your account's time zone. The time bar
  (see [Time in the graph](graph-time.md)) sets the same filter.

Each card has **Nodes without "price" stay** (or edges): ticked, nodes of the label without the
property are kept; untick it to drop them. A property that holds another kind of value for some
nodes (text where the others have numbers) counts as "without a value" for them, and the card says
how many there are.

## How filters combine

- Between filters it is "and": a node stays when it passes every filter about it.
- A filter only affects its own label or edge type. "Product · price" leaves customers alone.
- An edge stays when it passes its own filters and both its ends stay.
- An edge filter also affects the nodes it connects: a node whose edges of that type all fall
  outside the filter does not match; a node without such edges stays.
- A group of the drawing (a cluster) matches when one of its members does.

The bar counts what matches: "11 of 15 nodes, 13 of 25 edges match".

## Dim or hide

One choice for the whole bar. **Dim** (the default) keeps everything in place and draws what does
not match pale and unnamed, so you still see where it sits. **Hide** takes it out of the drawing;
the bar says how many are hidden. The table view and "Visible nodes" of the export take only what
matches in either mode. Steps, algorithms and the other exports still work on the whole result.

## When nothing matches

When the filters leave nothing, the bar says so and offers to remove the last filter. **Remove
all** clears the bar in one step that **Undo** (Ctrl+Z) brings back; adding and removing a filter
and switching between dim and hide are steps of the view's history too.

A filter whose property is not in the current result (another time range, another query) is
struck through and rests. It stays saved and applies again when the property comes back.

## Where filters are kept

- **Panel editor:** the filters are the panel's own and are saved with the dashboard for everyone.
- **Viewing a dashboard:** a change is yours alone. It is kept for you with the panel, like your
  pinned and hidden nodes, and **Back to the panel's state** in the canvas menu returns to the
  panel's filters.
- **Explore:** the filters belong to the analysis on screen and are saved with it.

## Keyboard and screen readers

**Shift+F** opens the bar and puts the focus on **+ Filter**. Tab moves through the chips; **Delete**
removes the focused chip; **Escape** closes a card and returns to its chip. The arrow keys move
through the property list. Every change is announced, for example "Filter Product · price 25 to
200. 11 of 15 nodes match.". The histogram has a table next to it (**Show as table**), and each
handle names its value.

## Limits

A view takes at most 20 filters and a value list at most 200 values. The server admin can change
both in **Administration > Server > Graph**; an organization can only lower them in **Administration > Organization > Graph**.
