import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GATING, KNOWN_GLITCHES, UNCALIBRATED } from "./glitch-policy";
import {
  applyAllowances,
  CATEGORIES,
  type Category,
  checkAllowance,
  duplicateRequests,
  findGlitches,
  type Glitch,
  gatingFailures,
  isReadOnlyPost,
  type Probe,
  probeScript,
  routeOf,
  shiftSessions,
  stableText,
  summarize,
  THRESHOLDS,
} from "./glitches";

const URL_ = "http://127.0.0.1:4100/admin/teams/0193f0c2-7a1b-7c3d-9e4f-0a1b2c3d4e5f";
let seq = 0;
const base = (at: number, doc = "d1") => ({ doc, seq: seq++, at, url: URL_ });
const shift = (at: number, value: number, doc = "d1"): Probe => ({
  ...base(at, doc),
  type: "shift",
  value,
  sources: ["main > div.list"],
});

describe("keys", () => {
  it("replaces ids and numbers in routes", () => {
    expect(routeOf(URL_)).toBe("/admin/teams/:id");
    expect(routeOf("http://x/dashboards/42/panels/p1/edit")).toBe(
      "/dashboards/:id/panels/:id/edit",
    );
    expect(routeOf("http://x/settings/general?tab=1")).toBe("/settings/general");
  });

  it("drops what changes between runs from texts", () => {
    expect(stableText("Could not save Übersicht mizx3k9a2f: 3 errors")).toBe(
      "Could not save Übersicht #: # errors",
    );
  });
});

describe("layout shifts", () => {
  it("sums shifts into sessions as CLS does", () => {
    const sessions = shiftSessions([
      shift(0, 0.04) as Extract<Probe, { type: "shift" }>,
      shift(800, 0.04) as Extract<Probe, { type: "shift" }>,
      // More than a second after the last one: a new session.
      shift(2000, 0.01) as Extract<Probe, { type: "shift" }>,
      // Another document: its own session.
      shift(2100, 0.2, "d2") as Extract<Probe, { type: "shift" }>,
    ]);
    expect(sessions.map((one) => Number(one.value.toFixed(2)))).toEqual([0.08, 0.01, 0.2]);
  });

  it("ends a session after five seconds even when shifts keep coming", () => {
    const steady = Array.from(
      { length: 12 },
      (_, i) => shift(i * 600, 0.01) as Extract<Probe, { type: "shift" }>,
    );
    expect(shiftSessions(steady).length).toBe(2);
  });

  it("reports a session over the threshold only", () => {
    expect(findGlitches([shift(0, 0.05), shift(100, 0.05)], [])).toEqual([]);
    const found = findGlitches([shift(0, 0.06), shift(100, 0.05)], []);
    expect(found.map((one) => one.category)).toEqual(["layout-shift"]);
    expect(found[0]?.key).toBe("layout-shift /admin/teams/:id main > div.list");
  });
});

describe("page records", () => {
  it("reports long frames from the threshold on", () => {
    const frame = (duration: number): Probe => ({
      ...base(0),
      type: "frame",
      duration,
      blocking: duration - 50,
      script: "user-callback (index.js)",
    });
    expect(findGlitches([frame(THRESHOLDS.longFrameMs - 1)], [])).toEqual([]);
    expect(findGlitches([frame(THRESHOLDS.longFrameMs)], []).map((one) => one.key)).toEqual([
      "long-frame /admin/teams/:id user-callback (index.js)",
    ]);
  });

  it("reports focus lost, scroll jumps and error toasts, but not other toasts", () => {
    const found = findGlitches(
      [
        {
          ...base(0),
          type: "focus-lost",
          from: "div.menu > button.menu__item",
          scope: "main > div.menu",
        },
        { ...base(0), type: "scroll", target: "the page", from: 0, to: 640 },
        { ...base(0), type: "scroll", target: "the page", from: 0, to: 120 },
        { ...base(0), type: "toast", text: "Saved", error: false },
        { ...base(0), type: "toast", text: "Could not save: conflict 409", error: true },
      ],
      [],
    );
    expect(found.map((one) => one.category)).toEqual(["focus-lost", "scroll-jump", "error-toast"]);
    expect(found[2]?.key).toBe("error-toast /admin/teams/:id Could not save: conflict #");
  });
});

describe("duplicate requests", () => {
  const request = (method: string, url: string, body: string, at: number, source = "page 0") => ({
    method,
    url,
    body,
    at,
    source,
  });

  it("reports the same change sent twice within the window", () => {
    const found = duplicateRequests([
      request("POST", "http://x/api/orgs/o1/dashboards", '{"title":"A"}', 0),
      request("POST", "http://x/api/orgs/o1/dashboards", '{"title":"A"}', 300),
    ]);
    expect(found).toEqual([
      expect.objectContaining({
        category: "duplicate-request",
        key: "duplicate-request POST /api/orgs/:id/dashboards",
      }),
    ]);
  });

  it("passes other bodies, later repeats, reads and queries", () => {
    expect(
      duplicateRequests([
        request("PUT", "http://x/api/me/preferences", '{"a":1}', 0),
        request("PUT", "http://x/api/me/preferences", '{"a":2}', 100),
        request("DELETE", "http://x/api/orgs/o1/teams/t1", "", 0),
        request("DELETE", "http://x/api/orgs/o1/teams/t1", "", THRESHOLDS.duplicateWindowMs + 1),
        request("GET", "http://x/api/me", "", 0),
        request("GET", "http://x/api/me", "", 1),
        request("POST", "http://x/api/orgs/o1/query", '{"q":1}', 0),
        request("POST", "http://x/api/orgs/o1/query", '{"q":1}', 5),
        request("POST", "http://x/api/orgs/o1/dashboards/d1/panels/p1/query", "{}", 0),
        request("POST", "http://x/api/orgs/o1/dashboards/d1/panels/p1/query", "{}", 5),
        // Two pages, or one page after a reload, each count their own.
        request("POST", "http://x/api/orgs/o1/dashboards/d1/views", "{}", 0, "page 0, document 1"),
        request("POST", "http://x/api/orgs/o1/dashboards/d1/views", "{}", 5, "page 1, document 1"),
        request("POST", "http://x/api/orgs/o1/dashboards/d1/views", "{}", 9, "page 0, document 2"),
      ]),
    ).toEqual([]);
  });

  it("takes only the named read-only routes as reads", () => {
    expect(isReadOnlyPost("http://x/api/orgs/o1/query?x=1")).toBe(true);
    expect(isReadOnlyPost("http://x/api/orgs/o1/alerting/rules/preview")).toBe(true);
    expect(isReadOnlyPost("http://x/api/orgs/o1/datasources/test")).toBe(true);
    // Tests that send or write something are state-changing requests like any other.
    expect(isReadOnlyPost("http://x/api/admin/mail/test")).toBe(false);
    expect(isReadOnlyPost("http://x/api/orgs/o1/alerting/contact-points/c1/test")).toBe(false);
    expect(isReadOnlyPost("http://x/api/orgs/o1/ai/provider-test")).toBe(false);
    expect(isReadOnlyPost("http://x/api/admin/backups/target/test")).toBe(false);
    expect(isReadOnlyPost("http://x/api/orgs/o1/query/saved")).toBe(false);
    // Reads that the server serves only as GET are no exception for a POST.
    expect(isReadOnlyPost("http://x/api/orgs/o1/explain")).toBe(false);
    expect(isReadOnlyPost("http://x/api/orgs/o1/search")).toBe(false);
    const sent = duplicateRequests([
      request("POST", "http://x/api/orgs/o1/alerting/contact-points/c1/test", "{}", 0),
      request("POST", "http://x/api/orgs/o1/alerting/contact-points/c1/test", "{}", 5),
    ]);
    expect(sent.map((one) => one.key)).toEqual([
      "duplicate-request POST /api/orgs/:id/alerting/contact-points/:id/test",
    ]);
  });
});

describe("allowances and gating", () => {
  const glitch = (category: Category, key: string): Glitch => ({
    category,
    key,
    detail: "detail",
    url: URL_,
  });

  it("sets aside what a test declared, with the reason", () => {
    const { open, allowed, unused } = applyAllowances(
      [
        glitch("error-toast", "error-toast /x Conflict"),
        glitch("focus-lost", "focus-lost /x menu"),
      ],
      [{ category: "error-toast", pattern: /Conflict/, reason: "the test provokes the conflict" }],
    );
    expect(open.map((one) => one.category)).toEqual(["focus-lost"]);
    expect(unused).toEqual([]);
    expect(allowed).toEqual([
      expect.objectContaining({
        category: "error-toast",
        reason: "the test provokes the conflict",
      }),
    ]);
  });

  it("names the declarations that matched nothing", () => {
    const { unused } = applyAllowances(
      [glitch("error-toast", "error-toast /x Conflict")],
      [
        { category: "error-toast", pattern: /Conflict/, reason: "provoked" },
        { category: "scroll-jump", pattern: /Conflict/, reason: "another category" },
        { category: "error-toast", pattern: /Gone/, reason: "stale" },
      ],
    );
    expect(unused).toEqual([
      { category: "scroll-jump", pattern: "/Conflict/", reason: "another category" },
      { category: "error-toast", pattern: "/Gone/", reason: "stale" },
    ]);
  });

  it("refuses a declaration without a reason or with a pattern that allows everything", () => {
    expect(() =>
      checkAllowance({ category: "error-toast", pattern: /Conflict/, reason: "provoked" }),
    ).not.toThrow();
    expect(() =>
      checkAllowance({ category: "error-toast", pattern: /Conflict/, reason: "  " }),
    ).toThrow(/give a reason/);
    for (const pattern of [
      /.*/,
      /(?:)/,
      /x?/,
      /^/,
      /./,
      /\S/,
      /[\s\S]/,
      /\w/,
      / /,
      /\//,
      /^error-toast/,
      /.+/s,
    ]) {
      expect(() => checkAllowance({ category: "error-toast", pattern, reason: "r" })).toThrow(
        /matches any finding/,
      );
    }
    // The declarations the specs make name something in particular.
    expect(() =>
      checkAllowance({ category: "scroll-jump", pattern: /shell__main/, reason: "r" }),
    ).not.toThrow();
    expect(() =>
      checkAllowance({ category: "error-toast", pattern: /not valid/, reason: "r" }),
    ).not.toThrow();
  });

  it("fails only open findings of gating categories that are not known", () => {
    const gating = { ...GATING, "duplicate-request": true };
    const open = [
      glitch("duplicate-request", "duplicate-request POST /a"),
      glitch("duplicate-request", "duplicate-request POST /b"),
      glitch("focus-lost", "focus-lost /x menu"),
    ];
    const failing = gatingFailures(open, gating, [
      { category: "duplicate-request", key: "duplicate-request POST /b", id: "SEN-0" },
    ]);
    expect(failing.map((one) => one.key)).toEqual(["duplicate-request POST /a"]);
    expect(gatingFailures(open, GATING, [])).toEqual([]);
  });

  it("lets a category gate only once its known findings are gone", () => {
    for (const category of CATEGORIES) {
      if (GATING[category]) {
        expect(KNOWN_GLITCHES.filter((entry) => entry.category === category)).toEqual([]);
      }
    }
  });

  it("keeps a category without a calibrated threshold from gating (SEN-11)", () => {
    // Long frames depend on the machine and its load: calibrate first (docs/quality/ui/sentinels.md).
    expect(UNCALIBRATED).toContain("long-frame");
    for (const category of UNCALIBRATED) {
      expect(GATING[category]).toBe(false);
    }
  });

  it("keeps the known findings unique, with ids, in real categories", () => {
    const keys = KNOWN_GLITCHES.map((entry) => entry.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const entry of KNOWN_GLITCHES) {
      expect(CATEGORIES).toContain(entry.category);
      expect(entry.key.startsWith(`${entry.category} `)).toBe(true);
      expect(entry.id).toMatch(/^SEN-\d+$/);
    }
  });
});

describe("report", () => {
  it("counts findings per category and marks the ones not known", () => {
    const one: Glitch = {
      category: "focus-lost",
      key: "focus-lost /x menu",
      detail: "focus fell",
      url: URL_,
    };
    const { json, markdown } = summarize(
      [
        { test: "a > one", file: "a.spec.ts", open: [one], allowed: [], unused: [] },
        { test: "a > two", file: "a.spec.ts", open: [one], allowed: [], unused: [] },
        {
          test: "b > three",
          file: "b.spec.ts",
          open: [],
          allowed: [
            { ...one, key: "error-toast /y", category: "error-toast", reason: "on purpose" },
          ],
          unused: [{ category: "scroll-jump", pattern: "/main/", reason: "stale reason" }],
        },
      ],
      10,
      [
        { id: "SEN-1", category: "focus-lost", key: "focus-lost /x menu" },
        { id: "SEN-2", category: "layout-shift", key: "layout-shift /gone div" },
      ],
      GATING,
    );
    expect(json.findings).toBe(2);
    expect(json.newFindings).toBe(0);
    expect(json.knownNotSeen.map((entry) => entry.id)).toEqual(["SEN-2"]);
    expect(json.unusedAllowances).toEqual([
      { test: "b > three", category: "scroll-jump", pattern: "/main/", reason: "stale reason" },
    ]);
    expect(json.counts["focus-lost"]).toBe(2);
    expect(json.findingsByKey[0]?.tests).toEqual(["a > one", "a > two"]);
    expect(markdown).toContain("2 findings (1 distinct, 0 not known) in 2 of 10 tests.");
    expect(markdown).toContain("SEN-1: `focus-lost /x menu`");
    expect(markdown).toContain("on purpose");
    expect(markdown).toContain("## Declarations that matched nothing");
    expect(markdown).toContain("## Known, not seen in this run");
    expect(markdown).toContain("- SEN-2: `layout-shift /gone div`");
  });
});

describe("the probe in the page", () => {
  let binding = "";
  let sent: Probe[] = [];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    // A binding of its own per test: probes of earlier tests stay attached to the document.
    binding = `__glitchTest${Math.random().toString(36).slice(2)}`;
    sent = [];
    const store = window as unknown as Record<string, unknown>;
    store[binding] = (record: Probe) => {
      sent.push(record);
      return Promise.resolve();
    };
    delete store.__kalzitGlitches;
    document.body.innerHTML = "";
    // The probe as the browser runs it: from its text.
    new Function(probeScript(binding))();
  });

  afterEach(() => {
    vi.useRealTimers();
    // The probe stays attached to the document; without its binding it sends nothing more.
    delete (window as unknown as Record<string, unknown>)[binding];
  });

  it("reports toasts as they appear, error ones by their kind (components/Toaster.tsx)", async () => {
    const region = document.createElement("div");
    region.className = "toaster__region";
    document.body.append(region);
    const toast = document.createElement("div");
    toast.className = "toast toast--error";
    toast.dataset.kind = "error";
    toast.innerHTML =
      '<div class="toast__body"><div class="toast__text">Could not save</div></div>';
    region.append(toast);
    await vi.waitFor(() => expect(sent.map((one) => one.type)).toEqual(["toast"]));
    expect(sent[0]).toMatchObject({ type: "toast", text: "Could not save", error: true });
    // A region added with its toast inside, and a confirmation, which is no error.
    const other = document.createElement("div");
    other.className = "toaster__region";
    other.innerHTML =
      '<div class="toast" data-kind="success"><div class="toast__text">Saved</div></div>';
    document.body.append(other);
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toMatchObject({ type: "toast", text: "Saved", error: false });
  });

  it("reports focus that falls to <body> when its dialog closes", async () => {
    document.body.innerHTML =
      '<div role="dialog" class="dialog"><button class="b">OK</button></div>';
    document.querySelector<HTMLButtonElement>("button.b")?.focus();
    document.querySelector(".dialog")?.remove();
    await vi.waitFor(() => {
      vi.advanceTimersByTime(THRESHOLDS.focusSettleMs);
      expect(sent.map((one) => one.type)).toEqual(["focus-lost"]);
    });
    expect(sent[0]).toMatchObject({ scope: "body > div.dialog" });
  });

  it("does not report focus that goes back to where it came from", async () => {
    document.body.innerHTML =
      '<button class="trigger">Open</button><div role="dialog" class="dialog"><button class="b">OK</button></div>';
    document.querySelector<HTMLButtonElement>("button.b")?.focus();
    document.querySelector(".dialog")?.remove();
    // The check is under way (the observer saw the removal); the app moves focus back.
    await Promise.resolve();
    document.querySelector<HTMLButtonElement>("button.trigger")?.focus();
    vi.advanceTimersByTime(THRESHOLDS.focusSettleMs * 2);
    expect(sent).toEqual([]);
  });

  /** jsdom has no layout, so a scroll position is set by hand. */
  const scrollTo = (element: Element, top: number) => {
    Object.defineProperty(element, "scrollTop", { value: top, configurable: true });
    element.dispatchEvent(new Event("scroll"));
  };

  it("reports a scroll jump without input, not one that follows input", () => {
    const list = document.createElement("div");
    list.className = "list";
    document.body.append(list);
    vi.advanceTimersByTime(THRESHOLDS.scrollQuietBeforeMs + 1);
    scrollTo(list, 600);
    vi.advanceTimersByTime(THRESHOLDS.scrollQuietAfterMs);
    expect(sent).toEqual([
      expect.objectContaining({ type: "scroll", target: "body > div.list", from: 0, to: 600 }),
    ]);

    // Right after a key press: the person scrolled.
    document.body.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true }));
    scrollTo(list, 0);
    vi.advanceTimersByTime(THRESHOLDS.scrollQuietAfterMs);
    expect(sent).toHaveLength(1);
  });

  it("does not report a scroll that input follows at once (a click after scrolling into view)", () => {
    const list = document.createElement("div");
    list.className = "list";
    document.body.append(list);
    vi.advanceTimersByTime(THRESHOLDS.scrollQuietBeforeMs + 1);
    scrollTo(list, 600);
    vi.advanceTimersByTime(10);
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    vi.advanceTimersByTime(THRESHOLDS.scrollQuietAfterMs);
    expect(sent).toEqual([]);
  });

  it("keeps every record in the page for the end of the test", async () => {
    const toast = document.createElement("div");
    toast.className = "toast notice";
    document.body.append(toast);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    const kept = (window as unknown as { __kalzitGlitches: Probe[] }).__kalzitGlitches;
    expect(kept).toEqual(sent);
  });
});
