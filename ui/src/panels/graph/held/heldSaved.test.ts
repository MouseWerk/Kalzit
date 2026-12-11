import { describe, expect, it } from "vitest";
import { captureExploration, heldOfExploration, readExploration } from "../exploration/model";
import { parseGraphOptions } from "../options";
import { EMPTY_VIEW_STATE, readViewState, writeViewState } from "../viewState";
import { labelGroupId } from "./heldView";
import { addHeldParams, heldFromLink, showHeld } from "./linkState";

const levels = [{ by: "label" }, { by: "property", key: "land", label: "Kunde" }] as const;

describe("large results saved with a panel (board Graph087, frame 15)", () => {
  it("reads the levels, the groups open on load and bundling from the options", () => {
    const options = parseGraphOptions({
      cluster: "label",
      groupLevels: levels,
      openOnLoad: ["g:Kunde", "g:Kunde", "Produkt", "g:\u0001x"],
      bundleEdges: false,
    });
    expect(options.cluster).toBe("label");
    expect(options.groupLevels).toEqual(levels);
    expect(options.openOnLoad).toEqual(["g:Kunde"]);
    expect(options.bundleEdges).toBe(false);
    // A first level for one label's nodes, or four levels, are not usable: by label instead.
    expect(
      parseGraphOptions({ groupLevels: [{ by: "property", key: "land", label: "Kunde" }] })
        .groupLevels,
    ).toEqual([]);
    expect(parseGraphOptions({ groupLevels: [...levels, ...levels] }).groupLevels).toEqual([]);
    expect(parseGraphOptions({}).bundleEdges).toBe(true);
  });

  it("names a label's group as the server does", () => {
    expect(labelGroupId("Kunde")).toBe("g:Kunde");
    expect(labelGroupId("A/B=C~%")).toBe("g:A%2FB%3DC%7E%25");
  });
});

describe("what a person opened (frames 15 and 16)", () => {
  const held = { levels: [...levels], open: ["g:Produkt"], expand: ["g:Kunde"], pulled: ["n42"] };

  it("keeps it in their view state, and leaves it out while empty", () => {
    const body = writeViewState({ ...EMPTY_VIEW_STATE, held });
    expect(body.held).toEqual(held);
    expect(readViewState(body).held).toEqual(held);
    const empty = writeViewState({
      ...EMPTY_VIEW_STATE,
      held: { levels: [], open: [], expand: [], pulled: [] },
    });
    expect(empty).not.toHaveProperty("held");
    // Ids that are no group ids are not kept.
    expect(readViewState({ held: { open: ["Produkt", "g:A"] } }).held?.open).toEqual(["g:A"]);
  });

  it("leaves out ids with a control character, as the server does, and keeps the rest", () => {
    // U+007F to U+009F are control characters too (Unicode Cc), not only those below U+0020.
    const crafted = {
      levels: [...levels],
      open: ["g:Produkt", "g:A\u007f", "g:B\u0085"],
      expand: ["g:Kunde", "g:C\u009f"],
      pulled: ["n42", "n\u0080", "n\u0001"],
    };
    const body = writeViewState({ ...EMPTY_VIEW_STATE, held: crafted });
    expect(body.held).toEqual(held);
    expect(readViewState({ held: crafted }).held).toEqual(held);
    // A crafted link parameter loses only its bad ids.
    const link = `?graph-p1=${encodeURIComponent(JSON.stringify(crafted))}`;
    expect(heldFromLink(link, "p1")).toEqual(held);
    // A level with a control character or an overlong key loses the levels alone.
    for (const key of ["land\u0085", "k".repeat(101)]) {
      const level = { by: "property", key };
      const link = `?graph-p1=${encodeURIComponent(JSON.stringify({ ...held, levels: [{ by: "label" }, level] }))}`;
      expect(heldFromLink(link, "p1")).toEqual({ ...held, levels: [] });
    }
    expect(
      readViewState({
        held: { levels: [{ by: "label" }, { by: "property", key: "a", label: "B\u007f" }] },
      }).held?.levels,
    ).toEqual([]);
    // Characters above the control range stay.
    expect(readViewState({ held: { pulled: ["n\u00a0"] } }).held?.pulled).toEqual(["n\u00a0"]);
  });

  it("carries it in a link of the organization, per panel", () => {
    showHeld("d1", "p1", held);
    showHeld("d1", "p2", { levels: [], open: ["g:A"], expand: [], pulled: [] });
    const url = new URL("https://kalzit.test/dashboards/d1");
    addHeldParams(url, "d1", "p1");
    expect([...url.searchParams.keys()]).toEqual(["graph-p1"]);
    expect(heldFromLink(url.search, "p1")).toEqual(held);
    expect(heldFromLink(url.search, "p2")).toBeNull();
    expect(heldFromLink("?graph-p1=%7Bnope", "p1")).toBeNull();
    showHeld("d1", "p1", null);
    showHeld("d1", "p2", null);
    const none = new URL("https://kalzit.test/dashboards/d1");
    addHeldParams(none, "d1");
    expect(none.search).toBe("");
  });

  it("saves it with an exploration, pulled-out nodes by their key values", () => {
    const node = {
      id: "n42",
      labels: ["Kunde"],
      properties: { kundennr: "K-42", name: "Kunde 42" },
    };
    const exploration = captureExploration({
      datasourceId: "s1",
      keys: { Kunde: "kundennr" },
      steps: [],
      view: { ...EMPTY_VIEW_STATE, held },
      node: (id) => (id === node.id ? node : undefined),
      edge: () => undefined,
      caption: (n) => String(n.properties.name),
    });
    expect(exploration.view.held).toEqual(held);
    expect(exploration.nodes).toEqual([
      { id: "n42", label: "Kunde", value: "K-42", caption: "Kunde 42" },
    ]);
    const read = readExploration(JSON.parse(JSON.stringify(exploration)));
    expect(read === null ? null : heldOfExploration(read)).toEqual({
      saved: { ...held, pulled: [] },
      keys: [{ label: "Kunde", key: "kundennr", value: "K-42" }],
    });
  });
});
