import { act, renderHook, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { canvasKey } from "../../panels/graph/canvas/keys";
import { useNoteDrafts } from "../../panels/graph/exploration/drafts";
import { snapshotOutcome } from "../../panels/graph/exploration/ExplorationParts";
import { DIFF } from "../../panels/graph/timebar/diff";
import { installFakeServer } from "../../test/fakeServer";
import { renderApp } from "../../test/renderApp";
import { openAdmin } from "../admin/test/openAdmin";
import { FAKE_TOKEN, fakeExplorationLink, fakePublicExploration } from "./test/fakeSharing";

/*
 * Public links and public snapshots of explorations, notes on nodes before the first save, and
 * the difference to a snapshot in the time bar's marks (board Graph084, frames 13 to 17).
 */

describe("pages for visitors of an exploration", () => {
  it("shows a public link's graph with its notes, without names or a session", async () => {
    const server = installFakeServer();
    server.areas.sharing.publicExplorations[`link:${FAKE_TOKEN}`] = fakePublicExploration();
    renderApp(`/public/explorations/${FAKE_TOKEN}`);
    expect(await screen.findByRole("heading", { level: 1, name: "Fraud ring" })).toBeTruthy();
    expect(await screen.findByText(/^As of /)).toBeTruthy();
    expect(screen.queryByRole("navigation")).toBeNull();
    // The note is given along by the node it is on; the column "Note" carries it.
    const table = await screen.findByRole("table", { name: /^Nodes of / }, { timeout: 8_000 });
    expect(within(table).getByRole("columnheader", { name: "Note" })).toBeTruthy();
    expect(within(table).getByText("Opened three accounts")).toBeTruthy();
    // Only the stored answer was asked for: no query route, no data source.
    expect(server.calls.some((call) => call.path.includes("/query"))).toBe(false);
  }, 15_000);

  it("says how many nodes were found when not all of them were", async () => {
    const server = installFakeServer();
    server.areas.sharing.publicExplorations[`snapshot:${FAKE_TOKEN}`] = fakePublicExploration({
      complete: false,
      found: 2,
      named: 5,
    });
    renderApp(`/public/exploration-snapshots/${FAKE_TOKEN}`);
    expect(await screen.findByText("2 of 5 nodes of the exploration were found.")).toBeTruthy();
  });

  it("shows one neutral message for a link that does not work", async () => {
    installFakeServer();
    renderApp(`/public/explorations/${FAKE_TOKEN}`);
    expect(
      await screen.findByRole("heading", { name: "This link is not available." }),
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/expired|revoked|suspended|trash/i);
  });
});

describe("shares of explorations in the lists", () => {
  it("lists a public link to an exploration next to the dashboards', with its kind", async () => {
    const { user } = await openAdmin("/admin/org/shares", {
      permissions: [
        "dashboards:read",
        "dashboards:write",
        "dashboards:share",
        "dashboards:public",
        "datasources:query",
        "datasources:read",
        "folders:read",
        "settings:read",
        "org:write",
      ],
      setupServer: (server) => {
        server.areas.sharing.explorationLinks.push(
          fakeExplorationLink(),
          fakeExplorationLink({ id: "x2", failedAt: Date.now() - 3_600_000 }),
        );
      },
    });
    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row", { name: /Fraud ring/ });
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("Public link, exploration");
    // A run for visitors that left a part out is named on its row.
    expect(rows.some((row) => row.textContent?.includes("Last incomplete on"))).toBe(true);
    // The kind filter takes explorations alone.
    await user.click(screen.getByRole("radio", { name: "Explorations" }));
    expect(within(table).getAllByRole("row", { name: /Fraud ring/ })).toHaveLength(2);
  });
});

describe("note drafts before the first save", () => {
  afterEach(() => sessionStorage.clear());

  it("keeps drafts per organization in this tab and hands them over once", () => {
    const { result } = renderHook(() => useNoteDrafts("o1"));
    act(() => result.current.add({ nodeId: "n1", caption: "Ada", text: "first" }));
    act(() => result.current.add({ nodeId: "n2", caption: "Grace", text: "second" }));
    expect(result.current.list.map((d) => d.text)).toEqual(["first", "second"]);
    const other = renderHook(() => useNoteDrafts("o2"));
    expect(other.result.current.list).toEqual([]);
    const first = result.current.list[0]?.id ?? "";
    act(() => result.current.change(first, "changed"));
    act(() => result.current.remove(result.current.list[1]?.id ?? ""));
    expect(result.current.list.map((d) => d.text)).toEqual(["changed"]);
    let taken: { text: string }[] = [];
    act(() => {
      taken = result.current.take();
    });
    expect(taken.map((d) => d.text)).toEqual(["changed"]);
    expect(result.current.list).toEqual([]);
  });

  it("reads nothing it does not understand", () => {
    sessionStorage.setItem("kalzit.exploration.noteDrafts:o1", "{not json");
    const { result } = renderHook(() => useNoteDrafts("o1"));
    expect(result.current.list).toEqual([]);
  });
});

describe("keys of notes", () => {
  const press = (key: string, shiftKey: boolean) => ({
    key,
    code: `Key${key.toUpperCase()}`,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey,
  });

  it("writes a note with Shift+N and keeps N for the neighbours", () => {
    const mode = { rect: false, walking: false };
    expect(canvasKey(press("N", true), mode, "other")).toEqual({ kind: "note" });
    expect(canvasKey(press("n", false), mode, "other")).toEqual({ kind: "neighbours" });
  });
});

describe("the difference to a snapshot", () => {
  const exploration = {
    datasourceId: "ds",
    keys: { Person: "name" },
    nodes: [],
    steps: [],
    view: {},
  };
  const node = (id: string, name: string, extra: Record<string, unknown> = {}) => ({
    id,
    labels: ["Person"],
    properties: { name, ...extra },
    caption: name,
  });

  it("marks new and changed nodes by their keys and counts what is gone", () => {
    const before = {
      nodes: [
        { id: "old-1", labels: ["Person"], properties: { name: "Ada", age: 36 } },
        { id: "old-2", labels: ["Person"], properties: { name: "Grace" } },
        { id: "old-3", labels: ["Person"], properties: { name: "Alan" } },
      ],
      edges: [{ id: "e", type: "KNOWS", from: "old-1", to: "old-2", properties: {} }],
    };
    // New ids, same keys: Ada changed, Grace the same, Linus new, Alan gone.
    const model = {
      nodes: [node("n1", "Ada", { age: 37 }), node("n2", "Grace"), node("n3", "Linus")],
      edges: [
        { id: "x", type: "KNOWS", source: 0, target: 1, properties: {} },
        { id: "y", type: "KNOWS", source: 2, target: 0, properties: {} },
      ],
    };
    const outcome = snapshotOutcome(
      exploration,
      before as unknown as Parameters<typeof snapshotOutcome>[1],
      model as unknown as Parameters<typeof snapshotOutcome>[2],
    );
    expect([...outcome.nodes]).toEqual([DIFF.changed, DIFF.same, DIFF.added]);
    expect([...outcome.edges]).toEqual([DIFF.same, DIFF.added]);
    expect(outcome.counts.added).toEqual({ nodes: 1, edges: 1 });
    expect(outcome.counts.changed.nodes).toBe(1);
    expect(outcome.counts.removed).toEqual({ nodes: 1, edges: 0 });
  });
});
