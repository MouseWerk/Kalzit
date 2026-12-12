import { pieceSource } from "../../../components/LazyPiece";
import type { HeldRef } from "../../../features/datasources/heldResults";
import { loadArea } from "../../../i18n/i18n";

/**
 * The reading card of a graph read (board Graph087, frame 3): its own chunk with the canvas's
 * texts, so a panel that waits for its first answer shows it without loading the whole canvas,
 * and pages without graph reads never load it.
 */
export const READING_CARD = pieceSource<{ readingKey: string }>(() =>
  loadArea("graphCanvas")
    .then(() => import("./ReadingCard"))
    .then((module) => ({ default: module.ReadingCard })),
);

/**
 * A held result's section under "Inspect" (board Graph087, frame 17): its own chunk with the
 * canvas's texts, which name its facts, so Inspect on other results never loads graph code.
 */
export const HELD_INSPECT = pieceSource<{ held: HeldRef }>(() =>
  loadArea("graphCanvas")
    .then(() => import("./HeldInspect"))
    .then((module) => ({ default: module.HeldInspect })),
);
