# Icons: the board against the icon set

Follow-up found during 0.8.2. File references are on `origin/main` at `441cd7f4`.

| Id | Severity | Status |
|---|---|---|
| IC-1 | polish | not fixed, moves to 0.8.5 (UI polish) |

## IC-1 Four icons are missing from the board's inventory

- **Where:** `ui/src/components/Icon.tsx` (`mapPin`, `layers`, `forecast`, `outlier`, around
  lines 182-189; the facets of `mapPin`, `layers` and `outlier` at 273-275) against the inventory in
  `docs/design/blueprint/Icons.dc.html` (frame 1, "Bestand"), which names none of the four.
- **Problem:** the four were drawn after the inventory was taken (`outlier` and `forecast` stand
  for the XY and Trend panels in `ui/src/features/dashboards/panelIcons.ts`; `mapPin` and `layers`
  are drawn for the map work but no screen names them yet), so the board no longer lists the
  whole set, and a later icon pass that works from the board would miss them.
- **Proposed fix:** add the four icons to the board's inventory with their meaning, where they
  are used and their kind (chrome or content), and update the counts in the frame's heading.
- **Status:** not fixed; target 0.8.5 (UI polish release, PLAN section 15).
