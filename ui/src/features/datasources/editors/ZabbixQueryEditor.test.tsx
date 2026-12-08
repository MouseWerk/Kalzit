import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { en } from "../../../i18n/catalogs";
import type { MessageKey } from "../../../i18n/i18n";
import { emptyQuery, familyOf, hasQuery, parseZabbixQuery, queryText } from "../queryKinds";
import { cleanZabbixQuery, findBy, ZabbixQueryEditor } from "./ZabbixQueryEditor";

const t = (key: MessageKey) => en[key];

function renderEditor(query: unknown) {
  const onChange = vi.fn();
  render(
    <ZabbixQueryEditor
      orgId="org"
      datasource={{ id: "ds", kind: "zabbix" }}
      query={query}
      onChange={onChange}
    />,
  );
  return onChange;
}

describe("the Zabbix query form", () => {
  it("has its own family, an empty key query and runs only with an item", () => {
    expect(familyOf("zabbix")).toBe("zabbix");
    expect(emptyQuery("zabbix")).toEqual({ key: "" });
    expect(hasQuery({ key: "" }, "zabbix")).toBe(false);
    expect(hasQuery({ key: "system.uptime" }, "zabbix")).toBe(true);
    expect(hasQuery({ itemid: "23296" }, "zabbix")).toBe(true);
    expect(queryText({ itemid: "23296" })).toBe("23296");
    expect(queryText({ key: "agent.ping", host: "web-01" })).toBe("agent.ping");
  });

  it("reads only the fields it knows and history types 0 to 4", () => {
    expect(parseZabbixQuery({ key: "k", host: "h", history: 3, latest: true, other: 1 })).toEqual({
      key: "k",
      host: "h",
      history: 3,
      latest: true,
    });
    expect(parseZabbixQuery({ itemid: "1", history: 5, latest: "yes" })).toEqual({ itemid: "1" });
    expect(parseZabbixQuery(null)).toEqual({});
  });

  it("sends the item ID or the key with its host, without empty fields", () => {
    expect(findBy({ itemid: "1" })).toBe("itemid");
    expect(findBy({ key: "k" })).toBe("key");
    expect(cleanZabbixQuery({ key: "k", host: " ", itemid: "1" }, "key")).toEqual({ key: "k" });
    expect(cleanZabbixQuery({ key: "k", host: "h", latest: false }, "itemid")).toEqual({
      itemid: "",
    });
    expect(cleanZabbixQuery({ itemid: "1", history: 0, latest: true }, "itemid")).toEqual({
      itemid: "1",
      history: 0,
      latest: true,
    });
  });

  it("edits the key, the host and the latest value", () => {
    const onChange = renderEditor({ key: "agent.ping" });
    fireEvent.change(screen.getByRole("textbox", { name: t("datasources.editor.zabbix.host") }), {
      target: { value: "web-01" },
    });
    expect(onChange).toHaveBeenLastCalledWith({ key: "agent.ping", host: "web-01" });
    fireEvent.click(screen.getByRole("checkbox", { name: t("datasources.editor.zabbix.latest") }));
    expect(onChange).toHaveBeenLastCalledWith({ key: "agent.ping", latest: true });
  });

  it("shows the item ID field for a query by ID", () => {
    const onChange = renderEditor({ itemid: "23296" });
    expect(screen.queryByRole("textbox", { name: t("datasources.editor.zabbix.key") })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: t("datasources.editor.zabbix.itemid") }), {
      target: { value: "23300" },
    });
    expect(onChange).toHaveBeenLastCalledWith({ itemid: "23300" });
  });
});
