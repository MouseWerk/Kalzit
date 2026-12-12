import { createRoute, lazyRouteComponent } from "@tanstack/react-router";
import { appRoute } from "../../app/baseRoutes";
import { redirectLegacy } from "./legacy";

// Konto, the person's own settings, with one address per section (`/account/profile`) and per
// setting (its row as the hash). Verwaltung lives in features/admin/routes.tsx. Loaded on first
// use.

const accountRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/account",
  component: lazyRouteComponent(() => import("./SettingsLayout"), "AccountFrame"),
});

const accountIndexRoute = createRoute({
  getParentRoute: () => accountRoute,
  path: "/",
  component: lazyRouteComponent(() => import("./SettingsLayout"), "AccountStart"),
});

const accountSectionRoute = createRoute({
  getParentRoute: () => accountRoute,
  path: "/$section",
  component: lazyRouteComponent(() => import("./SectionPage"), "SectionPage"),
});

// The earlier settings page: each of its sections leads to its new address (legacy.ts); its
// start, and a section that never existed, open Verwaltung or Konto, by the person.
const settingsRoute = createRoute({
  getParentRoute: () => appRoute,
  path: "/settings/$",
  beforeLoad: ({ location }) => redirectLegacy(location),
  component: lazyRouteComponent(() => import("./SettingsLayout"), "LegacySettingsStart"),
});

export const settingsRoutes = [
  accountRoute.addChildren([accountIndexRoute, accountSectionRoute]),
  settingsRoute,
] as const;
