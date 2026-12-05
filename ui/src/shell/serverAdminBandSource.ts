import type { Me } from "../api/auth";
import { pieceSource } from "../components/LazyPiece";
import { currentOrgOf } from "../org/useOrg";
import type { ServerAdminBandProps } from "./ServerAdminBand";

// The band about server-admin reach loads only for server admins working without a membership.
export const SERVER_ADMIN_BAND = pieceSource<ServerAdminBandProps>(() =>
  import("./ServerAdminBand").then((module) => ({ default: module.ServerAdminBand })),
);

/**
 * Loads the band before the app frame's first draw when the current organization is reached as
 * a server admin, so it is in place above the page instead of pushing the page down once it
 * arrives. A failed import is left to the band's own fallback.
 */
export async function preloadServerAdminBand(me: Me): Promise<void> {
  if (
    !me.isServerAdmin ||
    currentOrgOf(me)?.viaServerAdmin !== true ||
    SERVER_ADMIN_BAND.loaded !== undefined
  ) {
    return;
  }
  await SERVER_ADMIN_BAND.load().catch(() => undefined);
}
