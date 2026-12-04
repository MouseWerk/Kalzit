import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Button, buttonClass, LinkButton } from "./Button";

describe("buttonClass", () => {
  it("names the look: secondary and medium unless asked otherwise", () => {
    expect(buttonClass()).toBe("button button--secondary");
    expect(buttonClass({ variant: "primary", size: "small", block: true })).toBe(
      "button button--primary button--small button--block",
    );
    expect(buttonClass({ variant: "ghost-danger" })).toBe(
      "button button--ghost button--ghost-danger",
    );
    expect(buttonClass({ variant: "link" })).toBe("link-button");
    expect(buttonClass({ variant: "ghost", className: "page__action" })).toBe(
      "button button--ghost page__action",
    );
  });
});

describe("Button", () => {
  it("is a plain button by default, so it never submits a form by accident", () => {
    const submit = vi.fn((event: Event) => event.preventDefault());
    render(
      <form onSubmit={(event) => submit(event.nativeEvent)}>
        <Button>Abbrechen</Button>
      </form>,
    );
    const button = screen.getByRole("button", { name: "Abbrechen" });
    expect(button.getAttribute("type")).toBe("button");
    fireEvent.click(button);
    expect(submit).not.toHaveBeenCalled();
  });

  it("submits when asked to", () => {
    const submit = vi.fn((event: Event) => event.preventDefault());
    render(
      <form onSubmit={(event) => submit(event.nativeEvent)}>
        <Button type="submit" variant="primary">
          Speichern
        </Button>
      </form>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it("shows its icons around the text, hidden from assistive technology", () => {
    const { container } = render(
      <Button icon="plus" iconEnd="chevronDown">
        Neu
      </Button>,
    );
    const icons = container.querySelectorAll("svg.icon");
    expect(icons).toHaveLength(2);
    for (const icon of icons) {
      expect(icon.getAttribute("aria-hidden")).toBe("true");
    }
    expect(screen.getByRole("button").textContent).toBe("Neu");
  });

  it("while loading is busy, stays focusable and ignores clicks, a form's submit included", () => {
    const click = vi.fn();
    const submit = vi.fn((event: Event) => event.preventDefault());
    render(
      <form onSubmit={(event) => submit(event.nativeEvent)}>
        <Button type="submit" loading onClick={click}>
          Speichern
        </Button>
      </form>,
    );
    const button = screen.getByRole("button", { name: "Speichern" });
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.hasAttribute("disabled")).toBe(false);
    button.focus();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(click).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
    // The spinning refresh icon stands in for the leading icon.
    expect(button.querySelector('.icon[data-motion="spin"]')).not.toBeNull();
  });

  it("passes disabled and other attributes through", () => {
    render(
      <Button disabled aria-describedby="why" variant="danger">
        Löschen
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Löschen" });
    expect(button).toHaveProperty("disabled", true);
    expect(button.getAttribute("aria-describedby")).toBe("why");
    expect(button.className).toBe("button button--danger");
  });
});

describe("LinkButton", () => {
  it("is a link in a button's look", () => {
    render(
      <LinkButton href="/api/export" variant="secondary" size="small" download>
        Exportieren
      </LinkButton>,
    );
    const link = screen.getByRole("link", { name: "Exportieren" });
    expect(link.getAttribute("href")).toBe("/api/export");
    expect(link.hasAttribute("download")).toBe(true);
    expect(link.className).toBe("button button--secondary button--small");
  });
});
