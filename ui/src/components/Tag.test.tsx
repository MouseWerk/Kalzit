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

  it("is a toggle button when it can be chosen, pressed while chosen", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    const { rerender } = render(
      <Tag selected={false} onToggle={onToggle}>
        Nur Fehler
      </Tag>,
    );
    const tag = screen.getByRole("button", { name: "Nur Fehler" });
    expect(tag.className).toBe("tag tag--selectable");
    expect(tag.getAttribute("aria-pressed")).toBe("false");
    await user.click(tag);
    expect(onToggle).toHaveBeenLastCalledWith(true);
    rerender(
      <Tag selected onToggle={onToggle}>
        Nur Fehler
      </Tag>,
    );
    expect(tag.getAttribute("aria-pressed")).toBe("true");
    tag.focus();
    await user.keyboard(" ");
    expect(onToggle).toHaveBeenLastCalledWith(false);
  });

  it("answers no press when it cannot be chosen now", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    render(
      <Tag selected={false} onToggle={onToggle} disabled>
        Nur Fehler
      </Tag>,
    );
    const tag = screen.getByRole("button", { name: "Nur Fehler" });
    expect((tag as HTMLButtonElement).disabled).toBe(true);
    await user.click(tag);
    expect(onToggle).not.toHaveBeenCalled();
  });
});
