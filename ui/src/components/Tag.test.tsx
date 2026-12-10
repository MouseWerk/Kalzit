import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { Tag } from "./Tag";

describe("Tag", () => {
  it("is its text in a chip, read where it stands", () => {
    render(<Tag mono>region = eu</Tag>);
    const tag = screen.getByText("region = eu");
    expect(tag.className).toBe("tag tag--mono");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("removes itself with a named button, from the keyboard too", async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    render(
      <Tag onRemove={onRemove} removeLabel="Filter team = shop entfernen">
        team = shop
      </Tag>,
    );
    const remove = screen.getByRole("button", { name: "Filter team = shop entfernen" });
    expect(remove.closest(".tag")?.textContent).toBe("team = shop");
    await user.click(remove);
    remove.focus();
    await user.keyboard("{Enter}");
    expect(onRemove).toHaveBeenCalledTimes(2);
  });
});
