import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { pickOption } from "../../../test/select";
import { getPanel } from "../../registry";
import type { AnyPanelPlugin } from "../../types";
import { levelTooLong, MAX_LEVEL_TEXT } from "./saved";

const LONG = "k".repeat(MAX_LEVEL_TEXT + 1);
const EDGE = "k".repeat(MAX_LEVEL_TEXT);

describe("levels a panel groups by: the server's text limit", () => {
  it("refuses a property key or label over the limit, counting characters", () => {
    expect(levelTooLong({ by: "label" })).toBe(false);
    expect(levelTooLong({ by: "property", key: EDGE })).toBe(false);
    expect(levelTooLong({ by: "property", key: LONG })).toBe(true);
    expect(levelTooLong({ by: "property", key: "land", label: LONG })).toBe(true);
    // Characters, not bytes: 100 accented letters still fit.
    expect(levelTooLong({ by: "property", key: "ä".repeat(MAX_LEVEL_TEXT) })).toBe(false);
  });

  it("keeps the levels and shows a field error when a key is too long", async () => {
    const user = userEvent.setup();
    const plugin = getPanel("network") as AnyPanelPlugin;
    const { Editor } = plugin;
    const onChange = vi.fn();
    const graphLabels = [{ label: "Kunde", count: 3, keys: ["land", "stadt", LONG] }];
    render(
      <Editor
        options={plugin.options({
          groupLevels: [{ by: "label" }, { by: "property", key: "land" }],
        })}
        onChange={onChange}
        graphLabels={graphLabels}
      />,
    );
    const second = await screen.findByRole(
      "combobox",
      { name: "Level 2 groups by" },
      { timeout: 4_000 },
    );
    expect(screen.queryByText(/more than 100 characters/)).toBeNull();

    await pickOption(user, second, `p:${LONG}`);
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText(/more than 100 characters/)).toBeTruthy();

    // A key within the limit is taken again and the error goes.
    await pickOption(user, screen.getByRole("combobox", { name: "Level 2 groups by" }), "p:stadt");
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ groupLevels: [{ by: "label" }, { by: "property", key: "stadt" }] }),
    );
    expect(screen.queryByText(/more than 100 characters/)).toBeNull();
  });
});
