import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { EmptyState } from "./EmptyState";

describe("EmptyState", () => {
  it("draws its action as the primary button by default", async () => {
    const onClick = vi.fn();
    render(
      <EmptyState icon="alert" title="Noch keine Regeln" action={{ label: "Neue Regel", onClick }}>
        Lege die erste Regel an.
      </EmptyState>,
    );
    const button = screen.getByRole("button", { name: "Neue Regel" });
    expect(button.classList.contains("button--primary")).toBe(true);
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("draws it as a secondary button where the page header holds the primary", () => {
    render(
      <EmptyState
        icon="alert"
        title="Noch keine Regeln"
        action={{ label: "Neue Regel", icon: "plus", look: "secondary", onClick: () => undefined }}
      >
        Lege die erste Regel an.
      </EmptyState>,
    );
    const button = screen.getByRole("button", { name: "Neue Regel" });
    expect(button.classList.contains("button--secondary")).toBe(true);
    expect(button.classList.contains("button--primary")).toBe(false);
  });

  it("hands a link the class and content of the look, before further actions", () => {
    render(
      <EmptyState
        icon="explore"
        title="Noch nichts gespeichert"
        action={{
          label: "Explore öffnen",
          icon: "explore",
          look: "secondary",
          link: (look) => <a href="/explore" {...look} />,
        }}
        actions={<button type="button">Überall suchen</button>}
      >
        Speichere eine Abfrage aus Explore.
      </EmptyState>,
    );
    const link = screen.getByRole("link", { name: "Explore öffnen" });
    expect(link.className).toBe("button button--secondary");
    expect(link.querySelector("svg")).not.toBeNull();
    const actions = link.parentElement;
    expect(actions?.className).toBe("empty-state__actions");
    expect(actions?.lastElementChild?.textContent).toBe("Überall suchen");
  });

  it("has no actions row without actions", () => {
    const { container } = render(
      <EmptyState icon="search" title="Keine Treffer">
        Ändere die Suche.
      </EmptyState>,
    );
    expect(container.querySelector(".empty-state__actions")).toBeNull();
  });
});
