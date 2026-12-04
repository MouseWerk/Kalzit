import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { pieceSource } from "../../components/LazyPiece";
import { expectConsoleOutput } from "../../test/console";
import { LazySection } from "./SectionPage";

function Section() {
  return <h2>CORS</h2>;
}

describe("a settings section that loads on first use", () => {
  it("offers Try again when its code does not arrive, and shows the section after it", async () => {
    let failures = 1;
    const load = vi.fn(async () => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("chunk failed to load");
      }
      return { default: Section };
    });
    render(<LazySection source={pieceSource(load)} />);
    // The page stays: the section says what happened in its place, with the way to try again.
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.getByRole("alert")).toBeTruthy();
    await userEvent.click(retry);
    expect(await screen.findByRole("heading", { name: "CORS" })).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(load).toHaveBeenCalledTimes(2);
    // React reports the error its boundary caught.
    expectConsoleOutput(/could not be imported/);
  });
});
