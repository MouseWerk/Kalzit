## Fixed

- Explore and every other page with a query editor no longer cause a Content-Security-Policy message in the browser console; the editor's styles load in a way the policy allows, and the policy stays as strict as before.
- The help pages before sign-in (Getting started, Installation) keep commands and paragraphs inside the list item they belong to, nested lists included.
- The step picker no longer marks most steps as "new", and its footer reads "Enter adds" next to the key.
- Saved analyses: search, data source, owner, kind and sort sit in one toolbar row with the label inside each field, as in the data source list; "New query in Explore" is the page's main button, and the empty list's "Open Explore" is a secondary one.
- An empty "All analyses" reads "No saved analyses yet" instead of naming the place.
- The choice of shape in the step picker and of location in the saved-analysis picker use the same segmented control as the rest of the interface.
