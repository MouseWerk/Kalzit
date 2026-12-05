import { pieceSource } from "../components/LazyPiece";
import { loadArea } from "../i18n/i18n";
import type { SaveKeysProps } from "./graph/exploration/SaveKeys";

/**
 * "Wiederfinden über" in the save dialog of Explore (board Graph084, frames 11 and 13): the key
 * table loads with the exploration's other parts and the canvas texts, so the graph code stays
 * out of the pages until a graph is saved as an exploration.
 */
export const SAVE_KEYS = pieceSource<SaveKeysProps>(() =>
  loadArea("graphCanvas")
    .then(() => import("./graph/exploration/pieces"))
    .then((module) => ({ default: module.SaveKeys })),
);
