import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Progress } from "./Progress";

describe("Progress", () => {
  it("is the browser's own progress bar, named, with its value", () => {
    render(<Progress label="Lädt 0.8.7 herunter" value={40} />);
    const bar = screen.getByRole("progressbar", { name: "Lädt 0.8.7 herunter" });
    expect(bar.tagName).toBe("PROGRESS");
    expect(bar.className).toBe("progress");
    expect((bar as HTMLProgressElement).value).toBe(40);
    expect((bar as HTMLProgressElement).max).toBe(100);
  });

  it("has no value while it is not known", () => {
    render(<Progress label="Wird vorbereitet" />);
    expect(screen.getByRole("progressbar").hasAttribute("value")).toBe(false);
  });
});
