import "../styles/index.css";
// Applies the stored theme and language to <html> before the first render.
import "../theme/theme";

import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "../components/Toaster";
import { loadInitialLanguage, loadLanguage } from "../i18n/i18n";
import { Gallery } from "./Gallery";

const container = document.getElementById("root");
if (container === null) {
  throw new Error("__kit.html is missing the #root element");
}

// The kit's tabs and breadcrumbs read the router; this one has the gallery as its only page.
const root = createRootRoute({
  component: () => (
    <>
      <Gallery />
      <Toaster />
    </>
  ),
});
const router = createRouter({
  routeTree: root,
  history: createMemoryHistory({ initialEntries: ["/"] }),
});

function render() {
  createRoot(container as HTMLElement).render(
    <StrictMode>
      <RouterProvider router={router} />
    </StrictMode>,
  );
}

loadInitialLanguage()
  .catch(() => loadLanguage("en"))
  .then(render, render);
