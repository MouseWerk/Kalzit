import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { GROUPS } from "../../e2e/visual/kitGallery";
import { Gallery } from "./Gallery";

const COMPONENTS = resolve(import.meta.dirname, "../components");
const SOURCE = ["Gallery.tsx", "main.tsx"]
  .map((file) => readFileSync(resolve(import.meta.dirname, file), "utf8"))
  .join("\n");

/** Components the gallery does not show on its own, with the reason. */
const NOT_SHOWN: Readonly<Record<string, string>> = {
  FloatingTooltip: "drawn by IconButton and the other tooltips; shown as the tooltip state",
  LazyPiece: "loads another component; draws nothing of its own",
  Page: "the frame of a whole page of the app, with the shell around it",
  Splitter: "needs a resizable pair of panes of the app to drag",
};

describe("the kit gallery", () => {
  it("shows every component of the kit", () => {
    const names = readdirSync(COMPONENTS)
      .filter((file) => /^[A-Z]\w*\.tsx$/.test(file) && !file.endsWith(".test.tsx"))
      .map((file) => file.replace(".tsx", ""));
    const missing = names.filter(
      (name) => NOT_SHOWN[name] === undefined && !SOURCE.includes(`components/${name}"`),
    );
    expect(missing).toEqual([]);
    // A reason for a component that is shown after all would be stale.
    expect(Object.keys(NOT_SHOWN).filter((name) => SOURCE.includes(`components/${name}"`))).toEqual(
      [],
    );
  });

  it("has a section for every group the visual comparison takes", async () => {
    const root = createRootRoute({ component: Gallery });
    const router = createRouter({
      routeTree: root,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    const { container } = render(<RouterProvider router={router} />);
    await screen.findByRole("heading", { name: "Kit gallery", level: 1 });
    for (const group of GROUPS) {
      expect(container.querySelector(`#kit-${group}`)).not.toBeNull();
    }
  });
});
