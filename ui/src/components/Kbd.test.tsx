import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Kbd } from "./Kbd";

describe("Kbd", () => {
  it("is one key cap, read as its text", () => {
    render(
      <p>
        <Kbd>Esc</Kbd> hebt die Auswahl auf
      </p>,
    );
    const key = screen.getByText("Esc");
    expect(key.tagName).toBe("KBD");
    expect(key.className).toBe("kbd");
    expect(key.parentElement?.textContent).toBe("Esc hebt die Auswahl auf");
  });
});
