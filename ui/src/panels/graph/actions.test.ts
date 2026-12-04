import { describe, expect, it } from "vitest";
import { missingText } from "./ActionViews";
import {
  type ActionNode,
  actionFromLink,
  actionProblem,
  edgeActions,
  isActionUrl,
  MAX_ACTIONS,
  type NodeAction,
  nodeActions,
  openAction,
  parseActions,
} from "./actions";
import { parseGraphOptions } from "./options";

const ADA: ActionNode = {
  id: "n:1",
  labels: ["Kunde"],
  caption: "Ada Lovelace",
  properties: { kundennr: "K 42", plz: 10115 },
};

/** An action; `url: undefined` leaves the address out (a dashboard action has none). */
function action(
  patch: Partial<Omit<NodeAction, "url">> & { url?: string | undefined },
): NodeAction {
  const { url = "https://crm.example/k", ...rest } = patch;
  const made: NodeAction = {
    title: "Open",
    label: "",
    target: "url",
    params: [],
    keepTime: false,
    newTab: false,
    public: false,
    ...rest,
  };
  if (!("url" in patch) || patch.url !== undefined) made.url = url;
  return made;
}

describe("data links stored before actions", () => {
  it("are read as actions, so nothing a saved graph panel had is lost", () => {
    const options = parseGraphOptions({
      dataLinks: [
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder data links knew
        { field: "kundennr", title: "Kunde", url: "/dashboards/d-k?var-k=${__value}" },
        {
          field: "plz",
          title: "Karte",
          // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder data links knew
          url: "https://maps.example/${__field}/${__value}",
          newTab: true,
        },
      ],
    });
    expect(options.actions).toEqual([
      {
        title: "Kunde",
        label: "",
        target: "page",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder data links knew
        url: "/dashboards/d-k?var-k=${__value}",
        params: [{ name: "__value", from: "property", property: "kundennr" }],
        keepTime: false,
        newTab: false,
        public: false,
      },
      {
        title: "Karte",
        label: "",
        target: "url",
        // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder data links knew
        url: "https://maps.example/plz/${__value}",
        params: [{ name: "__value", from: "property", property: "plz" }],
        keepTime: false,
        newTab: true,
        public: false,
      },
    ]);
    // They open where the data links opened.
    expect(nodeActions(options.actions, ADA, { values: {} })).toEqual([
      { title: "Kunde", href: "/dashboards/d-k?var-k=K%2042", newTab: false, leaves: null },
      {
        title: "Karte",
        href: "https://maps.example/plz/10115",
        newTab: true,
        leaves: "maps.example",
      },
    ]);
  });

  it("are not complete when the field written out makes the address too long", () => {
    const field = "ä".repeat(100);
    const link = {
      field,
      title: "Lang",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the placeholder data links knew
      url: `/explore?${"${__field}&".repeat(4)}`,
      newTab: false,
    };
    const made = actionFromLink(link);
    expect([...(made.url ?? "")].length).toBeGreaterThan(2048);
    expect(actionProblem(made)).toBe("url");
    expect(MAX_ACTIONS).toBe(20);
  });

  it("give way to actions once a panel has them", () => {
    expect(
      parseActions({
        actions: [],
        dataLinks: [{ field: "x", title: "t", url: "/x" }],
      }),
    ).toEqual([]);
    expect(actionFromLink({ field: "id", title: "t", url: "/x", newTab: false }).target).toBe(
      "page",
    );
  });
});

describe("the address of an action", () => {
  it("is written out: the scheme and the host never come from a value", () => {
    expect(isActionUrl("page", "/explore")).toBe(true);
    expect(isActionUrl("page", "//evil.example")).toBe(false);
    // `${name}` as people type it, built here so it is not read as a template.
    const p = (name: string) => `$\{${name}}`;
    expect(isActionUrl("url", `https://crm.example/${p("k")}`)).toBe(true);
    expect(isActionUrl("url", `https://${p("host")}/x`)).toBe(false);
    expect(isActionUrl("url", `mailto:vertrieb@example.org?subject=${p("name")}`)).toBe(true);
    expect(isActionUrl("url", `mailto:${p("to")}`)).toBe(false);
    expect(isActionUrl("url", "javascript:alert(1)")).toBe(false);
    expect(isActionUrl("url", "/x")).toBe(false);
    expect(isActionUrl("url", " https://a.example")).toBe(false);
  });

  it("names what is not complete yet, for the editor", () => {
    expect(actionProblem(action({ title: " " }))).toBe("title");
    expect(actionProblem(action({ target: "dashboard", url: undefined }))).toBe("dashboard");
    expect(actionProblem(action({ url: "ftp://x" }))).toBe("url");
    expect(actionProblem(action({ params: [{ name: "1a", from: "id" }] }))).toBe("paramName");
    expect(
      actionProblem(
        action({
          params: [
            { name: "a", from: "id" },
            { name: "a", from: "caption" },
          ],
        }),
      ),
    ).toBe("paramName");
    expect(actionProblem(action({ params: [{ name: "a", from: "property" }] }))).toBe("param");
    expect(actionProblem(action({}))).toBeNull();
  });
});

describe("opening an action for a node", () => {
  it("opens a dashboard with its variables, the dashboard's values and the time range", () => {
    const open = openAction(
      action({
        target: "dashboard",
        url: undefined,
        dashboardId: "d-orders",
        keepTime: true,
        params: [
          { name: "kunde", from: "property", property: "kundennr" },
          { name: "name", from: "caption" },
          { name: "art", from: "label" },
          { name: "knoten", from: "id" },
          { name: "region", from: "variable", variable: "region" },
        ],
      }),
      ADA,
      { values: { region: ["eu", "us"] }, range: { from: "now-7d", to: "now" } },
    );
    expect(open).toEqual({
      title: "Open",
      href: "/dashboards/d-orders?var-kunde=K+42&var-name=Ada+Lovelace&var-art=Kunde&var-knoten=n%3A1&var-region=eu%2Cus&from=now-7d&to=now",
      newTab: false,
      leaves: null,
    });
  });

  it("encodes values into an address and keeps its host", () => {
    const open = openAction(
      action({
        // biome-ignore lint/suspicious/noTemplateCurlyInString: a placeholder users type
        url: "https://crm.example/k/${k}?q=${k}",
        params: [{ name: "k", from: "property", property: "kundennr" }],
      }),
      { ...ADA, properties: { kundennr: "../@evil.example/?#" } },
      { values: {} },
    );
    expect(open).toMatchObject({
      href: "https://crm.example/k/..%2F%40evil.example%2F%3F%23?q=..%2F%40evil.example%2F%3F%23",
      newTab: true,
      leaves: "crm.example",
    });
  });

  it("adds the time range to a page of Kalzit", () => {
    expect(
      openAction(action({ target: "page", url: "/explore?x=1", keepTime: true }), ADA, {
        values: {},
        range: { from: "1", to: "2" },
      }),
    ).toMatchObject({ href: "/explore?x=1&from=1&to=2", leaves: null });
  });

  it("puts the time range into the query, before a fragment, replacing one already there", () => {
    const context = { values: {}, range: { from: "now-1h", to: "now" } };
    const page = (url: string) =>
      openAction(action({ target: "page", url, keepTime: true }), ADA, context);
    expect(page("/explore#panel-2")).toMatchObject({ href: "/explore?from=now-1h&to=now#panel-2" });
    expect(page("/d/x?from=now-7d&y=1#top")).toMatchObject({
      href: "/d/x?from=now-1h&y=1&to=now#top",
    });
  });

  it("never leaves Kalzit through dot segments, written, encoded or from a value", () => {
    // `${name}` as people type it, built here so it is not read as a template.
    const p = (name: string) => `$\{${name}}`;
    const node = { ...ADA, properties: { ...ADA.properties, p: "..", r: "." } };
    const range = { from: "now-1h", to: "now" };
    for (const url of [
      "/..//evil.com",
      "/a/%2e%2e//evil.com",
      "/a/%2E./b",
      "/a/./b",
      `/a/${p("p")}//evil.com`,
      `/a/.${p("r")}//evil.com`,
    ]) {
      for (const keepTime of [false, true]) {
        const open = openAction(
          action({
            target: "page",
            url,
            keepTime,
            params: [
              { name: "p", from: "property", property: "p" },
              { name: "r", from: "property", property: "r" },
            ],
          }),
          node,
          { values: {}, range },
        );
        const href = open !== null && "href" in open ? open.href : null;
        expect(href, `${url} keepTime=${keepTime}`).toBeNull();
      }
    }
    expect(isActionUrl("page", "/..//evil.com")).toBe(false);
    expect(isActionUrl("page", "/a/%2e%2e//evil.com")).toBe(false);
    // Dots inside a segment are fine; a double slash further on stays a path of Kalzit.
    expect(
      openAction(action({ target: "page", url: "/a/v1.2//b", keepTime: true }), ADA, {
        values: {},
        range,
      }),
    ).toMatchObject({ href: "/a/v1.2//b?from=now-1h&to=now" });
  });

  it("says in words what a node lacks: a property, a variable's value or its name", () => {
    const t = (key: string, params?: Readonly<Record<string, string | number>>) =>
      `${key}${params === undefined ? "" : JSON.stringify(params)}`;
    expect(missingText(t, { from: "property", name: "ort" })).toBe(
      'graphCanvas.actions.missing{"property":"ort"}',
    );
    expect(missingText(t, { from: "variable", name: "region" })).toBe(
      'graphCanvas.actions.missingVariable{"name":"region"}',
    );
    expect(missingText(t, { from: "caption", name: "" })).toBe(
      'graphCanvas.actions.missingFrom{"what":"graphCanvas.actions.from.caption"}',
    );
  });

  it("names the property a node lacks, and offers an action only for its label", () => {
    const actions = [
      action({ title: "Für Kunden", label: "Kunde" }),
      action({ title: "Für Produkte", label: "Produkt" }),
      action({ title: "Ort", params: [{ name: "o", from: "property", property: "ort" }] }),
      action({ title: "Region", params: [{ name: "r", from: "variable", variable: "region" }] }),
    ];
    expect(nodeActions(actions, ADA, { values: {} })).toEqual([
      { title: "Für Kunden", href: "https://crm.example/k", newTab: true, leaves: "crm.example" },
      { title: "Ort", missing: { from: "property", name: "ort" } },
      { title: "Region", missing: { from: "variable", name: "region" } },
    ]);
  });

  it("offers edges only the actions for every node that read properties, where they have them", () => {
    const actions = [
      action({ title: "Menge", params: [{ name: "m", from: "property", property: "menge" }] }),
      action({ title: "Name", params: [{ name: "n", from: "caption" }] }),
      action({ title: "Fehlt", params: [{ name: "x", from: "property", property: "x" }] }),
      action({ title: "Id", params: [{ name: "i", from: "property", property: "id" }] }),
    ];
    expect(
      edgeActions(actions, { id: "e:1", type: "KAUFTE", properties: { menge: 2 } }, { values: {} }),
    ).toEqual([
      { title: "Menge", href: "https://crm.example/k", newTab: true, leaves: "crm.example" },
    ]);
  });
});
