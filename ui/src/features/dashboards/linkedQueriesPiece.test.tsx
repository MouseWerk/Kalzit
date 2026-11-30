import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { pieceSource } from "../../components/LazyPiece";
import { expectConsoleOutput } from "../../test/console";
import type { LinkedQueries } from "../analyses/LinkedQueries";
import { LinkedQueriesPiece } from "./PanelEditor";

type Props = ComponentProps<typeof LinkedQueries>;

const props: Props = {
  orgId: "org",
  analysisId: "a1",
  title: "Customers",
  version: 1,
  refIds: ["A"],
  datasourceId: undefined,
  onUnlink: () => undefined,
  onRemove: () => undefined,
  parameters: undefined,
  variables: [],
  inputs: undefined,
  onInputs: () => undefined,
  inputsAfterSave: false,
};

function Loaded({ title }: Props) {
  return <p>Linked {title}</p>;
}

describe("the queries tab of a linked panel", () => {
  it("says it loads, and offers a retry in its place when its code did not arrive", async () => {
    let failures = 1;
    const load = vi.fn(async () => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("chunk failed to load");
      }
      return { default: Loaded };
    });
    const user = userEvent.setup();
    render(<LinkedQueriesPiece {...props} source={pieceSource<Props>(load)} />);
    expect(screen.getByRole("status").textContent).toBe("Loading…");
    const alert = await screen.findByRole("alert");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Linked Customers")).toBeTruthy();
    expect(alert.isConnected).toBe(false);
    expectConsoleOutput(/could not be imported/);
  });
});
