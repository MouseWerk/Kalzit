import type { NavItem } from "../../shell/navItem";
import { canOpenAdministration } from "./visibility";

/**
 * Verwaltung: one entry for the organization and the server (board SettingsRedesign2, step 1).
 * Its sections are listed in the frame's own section list, not in the main navigation.
 */
export const adminNav: NavItem = {
  to: "/admin",
  label: "admin.nav",
  icon: "shieldCheck",
  visible: canOpenAdministration,
};
