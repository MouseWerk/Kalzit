/*
 * The exploration's parts in one chunk (board Graph084, frames 11 to 17): the graph panel loads
 * them after it drew, with the canvas texts (GraphPanelBody.tsx, EXPLORATION_PIECES), and the save
 * dialog in Explore loads the key table the same way.
 */
export {
  DifferenceDialog,
  ExplorationMenu,
  ExplorationNotices,
  NodeNotes,
  NotesDialog,
  NotesSource,
  SnapshotDifferenceNotice,
} from "./ExplorationParts";
export { SaveKeys } from "./SaveKeys";
