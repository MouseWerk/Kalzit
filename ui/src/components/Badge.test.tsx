import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Badge, BadgeItem, BadgeList } from "./Badge";

describe("Badge", () => {
  it("is its word in a pill, in each tone", () => {
    render(
      <>
        <Badge>Dieser Browser</Badge>
        <Badge tone="quiet">3</Badge>
        <Badge tone="outlined">Aktiv</Badge>
        <Badge tone="danger">Feuert</Badge>
        <Badge tone="warning">Fehler</Badge>
      </>,
    );
    expect(screen.getByText("Dieser Browser").className).toBe("badge");
    expect(screen.getByText("3").className).toBe("badge badge--quiet");
    expect(screen.getByText("Aktiv").className).toBe("badge badge--outlined");
    expect(screen.getByText("Feuert").className).toBe("badge badge--danger");
    expect(screen.getByText("Fehler").className).toBe("badge badge--warning");
  });

  it("lists badges as a named list", () => {
    render(
      <BadgeList label="Rollen">
        <BadgeItem>Admin</BadgeItem>
        <BadgeItem tone="quiet">Bearbeiter</BadgeItem>
      </BadgeList>,
    );
    const list = screen.getByRole("list", { name: "Rollen" });
    expect(list.querySelectorAll("li")).toHaveLength(2);
  });
});
