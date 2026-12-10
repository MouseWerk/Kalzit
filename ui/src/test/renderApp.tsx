import { QueryClient } from "@tanstack/react-query";
import { type AnyRoute, createMemoryHistory } from "@tanstack/react-router";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, expect, vi } from "vitest";
import { App, createApp } from "../app/app";
import { createAppRouter } from "../app/router";
import { loadAllPieces } from "../components/LazyPiece";
import { emptyModel } from "../features/dashboards/model";
import { addDashboard } from "../features/dashboards/test/fakeDashboards";
import { PG_ID } from "../features/datasources/test/fakeDatasources";
import { GUIDE_SOURCES } from "../help/HelpPage";
import { getPanel } from "../panels/registry";
import { finishConsoleGuard, startConsoleGuard, stopConsoleGuard } from "./console";
import { installFakeServer } from "./fakeServer";

/**
 * Pages that load lazily (`lazyRouteComponent`) are loaded once when this helper is imported, so
 * the first navigation of a test never waits on a cold module transform, which CI always has.
 * Read from the route tree, so a new lazy page is covered without listing it here.
 */
async function preloadLazyPages(): Promise<string[]> {
  const router = createAppRouter(new QueryClient(), createMemoryHistory());
  const routes = Object.values(router.routesById as Record<string, AnyRoute>);
  const lazy = routes.filter(
    (route) =>
      typeof (route.options.component as { preload?: unknown } | undefined)?.preload === "function",
  );
  await Promise.all(
    lazy.map((route) => (route.options.component as { preload: () => Promise<void> }).preload()),
  );
  return lazy.map((route) => route.id);
}

/** The ids of the lazy pages loaded before any test of a file runs. */
export const PRELOADED_PAGES = await preloadLazyPages();

// The help route's guide pages are chunks of their own too (src/help/HelpPage.tsx), loaded once
// here for the same reason: under CI load even a module import waits on the test server.
await Promise.all(
  Object.values(GUIDE_SOURCES).flatMap((pages) => Object.values(pages).map((load) => load())),
);

// The pieces of pages that load on first use (src/components/LazyPiece.tsx: dialogs, badges, a
// section's body), for the same reason; a loaded piece is drawn at once. Through `lazy` alone
// the first mount in a file suspended for a round and React held it back for 300 ms before it
// showed, inside the budget of a test's `findBy`.
await loadAllPieces();

/**
 * Draws a dashboard once before any test of a file runs, and takes it down again. The first
 * render of the app in a test file costs about four times what every later one does (measured:
 * 330 ms from render to a dashboard's heading, then 80 ms): the JIT compiles React, the router,
 * the query cache and jsdom's paths on first use, jsdom parses its default style sheet on the
 * first `getComputedStyle`, and the time picker imports its popover. That one-time work used to
 * land in the first test that drew a page, inside its first `findBy` (one second): on a machine
 * busy with builds it ran past the second, and only that test failed (flaky.log, 2026-12-04).
 * Paid here, every test starts from a warm app and keeps its full budget for its own page.
 *
 * Nothing stays behind: the page is unmounted, the fake `fetch` removed, and vitest.setup.ts
 * resets language, storage, toasts and the primed sidebar before each test anyway.
 */
async function warmUp(): Promise<void> {
  const server = installFakeServer({ signedIn: true });
  addDashboard(server.areas.dashboards, "warm-up", {
    ...emptyModel("Warm-up"),
    panels: [
      {
        id: "p1",
        type: "table",
        title: "Warm-up",
        grid: { x: 0, y: 0, w: 12, h: 8 },
        targets: [{ refId: "A", datasourceId: PG_ID, query: { sql: "SELECT * FROM orders" } }],
        transformations: [],
        options: {},
        fieldConfig: {},
      },
    ],
  });
  const app = createApp({
    history: createMemoryHistory({ initialEntries: ["/dashboards/warm-up"] }),
    retry: false,
  });
  render(<App app={app} />);
  try {
    // Generous: this runs before any test, and only to have the code warm when they do.
    await screen.findByRole("heading", { level: 1, name: "Warm-up" }, { timeout: 30_000 });
    await waitFor(() => expect(app.queryClient.isFetching()).toBe(0), { timeout: 30_000 });
    // The chunks the page starts to fetch in the background (the time picker's popover) arrive
    // here too: left in flight they were imported during the file's first test instead.
    await vi.dynamicImportSettled();
  } finally {
    // Unmounts and removes the page's container, as after every test.
    cleanup();
    app.queryClient.clear();
    vi.unstubAllGlobals();
  }
}

// Before the file's tests, not while this module is imported: the file's own imports and its
// vi.mock factories are ready by then, so a mocked piece of the page draws as in the tests.
// Under the same console guard as a test: a warning while the dashboard draws is a bug too.
beforeAll(async () => {
  startConsoleGuard();
  try {
    await warmUp();
    finishConsoleGuard();
  } catch (error) {
    throw new Error(
      "renderApp warm-up failed: drawing a dashboard before the tests did not work (a vi.mock in this file may break the dashboard page)",
      { cause: error },
    );
  } finally {
    stopConsoleGuard();
  }
  // The hook's own limit, above the waits in warmUp: it runs once, before any test.
}, 60_000);

/**
 * Loads the code of lazy panel types (src/panels/lazy.tsx) before a test draws them, for the same
 * reason: under CI load the cold chunk of a graph panel can take longer than a test waits for
 * what the panel shows.
 */
export async function preloadPanels(...types: string[]): Promise<void> {
  await Promise.all(
    types.map((type) => {
      const component = getPanel(type)?.Panel as { preload?: () => Promise<unknown> } | undefined;
      if (component?.preload === undefined) {
        throw new Error(`panel type ${type} does not load lazily`);
      }
      return component.preload();
    }),
  );
}

/**
 * Renders the whole app (router, guards, query cache) at `path`, without retries unless a test
 * is about them.
 */
export function renderApp(path: string, options: { retry?: boolean } = {}) {
  const history = createMemoryHistory({ initialEntries: [path] });
  const app = createApp({ history, retry: options.retry ?? false });
  const user = userEvent.setup();
  const view = render(<App app={app} />);
  const location = () => app.router.state.location;
  return { app, user, view, location };
}
