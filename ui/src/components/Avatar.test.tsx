import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Avatar } from "./Avatar";
import { initialsOf } from "./initials";

describe("Avatar", () => {
  it("shows the initials, hidden from screen readers next to the written name", () => {
    const { container } = render(<Avatar name="Mira Hansen" />);
    const avatar = container.querySelector(".avatar");
    expect(avatar?.textContent).toBe("MH");
    expect(avatar?.className).toBe("avatar");
    expect(avatar?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("is an image named by the name when it stands alone", () => {
    render(<Avatar name="Jonas Weber" size="large" alone />);
    const avatar = screen.getByRole("img", { name: "Jonas Weber" });
    expect(avatar.className).toBe("avatar avatar--large");
    expect(avatar.textContent).toBe("JW");
  });

  it("takes the first letters of the first and the last word", () => {
    expect(initialsOf("Ada Augusta King")).toBe("AK");
    expect(initialsOf("Maria Keller (de)")).toBe("MK");
    expect(initialsOf("ßenja Weiß")).toBe("SW");
    expect(initialsOf("  ")).toBe("?");
  });
});
