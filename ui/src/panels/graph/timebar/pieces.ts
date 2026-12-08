/**
 * The time bar's pieces that a graph panel loads after it drew (GraphPanelBody.tsx, TIME_PIECES): the
 * bar, its first-open tip and the difference's marks, as one chunk. Separate chunks would put a
 * way into the bundle that reaches React without the texts, and the bundler would then split the
 * first page load's shared chunk in two, which makes the first load heavier.
 */
export { DiffMarks } from "./DiffMarks";
export { TimeBar } from "./TimeBar";
export { TimeTip } from "./TimeTip";
