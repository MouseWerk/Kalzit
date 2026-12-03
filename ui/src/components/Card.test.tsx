import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Badge } from "./Badge";
import { Card } from "./Card";
import { Notice } from "./Notice";

describe("Card", () => {
  it("with a title is a section named by its heading, with the badge at the end", () => {
    render(
      <Card title="Authenticator-App" headerEnd={<Badge tone="outlined">Aktiv</Badge>}>
        <p>Inhalt</p>
      </Card>,
    );
    const section = screen.getByRole("region", { name: "Authenticator-App" });
    expect(section.className).toBe("card");
    expect(screen.getByRole("heading", { level: 3, name: "Authenticator-App" })).toBeTruthy();
    expect(section.querySelector(".card__head .badge--outlined")?.textContent).toBe("Aktiv");
  });

  it("without a title is a plain box, padded when its content needs the inset", () => {
    const { container } = render(<Card padded>Text</Card>);
    const box = container.firstElementChild;
    expect(box?.tagName).toBe("DIV");
    expect(box?.className).toBe("card card--padded");
  });
});

describe("Badge", () => {
  it("is text in a pill, in one of three tones", () => {
    render(
      <>
        <Badge>Dieser Browser</Badge>
        <Badge tone="quiet">3</Badge>
        <Badge tone="outlined" icon="check">
          Aktiv
        </Badge>
      </>,
    );
    expect(screen.getByText("Dieser Browser").className).toBe("badge");
    expect(screen.getByText("3").className).toBe("badge badge--quiet");
    const outlined = screen.getByText("Aktiv");
    expect(outlined.className).toBe("badge badge--outlined");
    expect(outlined.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });
});

describe("Notice", () => {
  it("shows an info icon by default and the alert icon for danger", () => {
    const { container } = render(
      <>
        <Notice>Gespeichert.</Notice>
        <Notice tone="danger">Fehlgeschlagen.</Notice>
        <Notice icon={null}>Ohne Symbol.</Notice>
      </>,
    );
    const [info, danger, plain] = container.querySelectorAll(".notice");
    expect(info?.className).toBe("notice");
    expect(danger?.className).toBe("notice notice--danger");
    expect(info?.querySelector("svg")).not.toBeNull();
    expect(danger?.querySelector("svg")).not.toBeNull();
    expect(plain?.querySelector("svg")).toBeNull();
    expect(info?.querySelector(".notice__body")?.textContent).toBe("Gespeichert.");
  });

  it("puts its actions at the end and passes a live role through", () => {
    render(
      <Notice role="status" actions={<button type="button">Rückgängig</button>}>
        Rolle geändert.
      </Notice>,
    );
    const notice = screen.getByRole("status");
    expect(notice.className).toBe("notice notice--actions");
    expect(notice.lastElementChild?.textContent).toBe("Rückgängig");
  });
});
