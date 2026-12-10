import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Badge, BadgeItem, BadgeList } from "./Badge";
import { Card, CardBody, CardGrid } from "./Card";
import { Hint } from "./Hint";
import { iconPath } from "./Icon";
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

  it("puts a compact search in the title line, before the action at its end", () => {
    render(
      <Card
        title="Mitglieder"
        headerSearch={<input type="search" aria-label="Mitglied suchen" />}
        headerEnd={<button type="button">Hinzufügen…</button>}
      >
        <p>Inhalt</p>
      </Card>,
    );
    const head = screen.getByRole("region", { name: "Mitglieder" }).querySelector(".card__head");
    const parts = [...(head?.children ?? [])].map((child) => child.className || child.tagName);
    expect(parts).toEqual(["card__title", "card__search", "BUTTON"]);
    expect(
      screen.getByRole("searchbox", { name: "Mitglied suchen" }).closest(".card__search"),
    ).toBeTruthy();
  });

  it("holds inset content next to its rows in a CardBody", () => {
    render(
      <Card title="Team-Rollen">
        <CardBody>
          <p>Text</p>
        </CardBody>
      </Card>,
    );
    const body = screen.getByText("Text").parentElement;
    expect(body?.className).toBe("card__body");
    expect(body?.parentElement?.getAttribute("aria-labelledby")).toBeTruthy();
  });

  it("stands next to another card in a CardGrid", () => {
    render(
      <CardGrid>
        <Card title="Team-Rollen" />
        <Card title="Gruppen" />
      </CardGrid>,
    );
    const grid = screen.getByRole("region", { name: "Team-Rollen" }).parentElement;
    expect(grid?.className).toBe("card-grid");
    expect(grid?.children.length).toBe(2);
  });

  it("without a title is a plain box, padded when its content needs the inset", () => {
    const { container } = render(<Card padded>Text</Card>);
    const box = container.firstElementChild;
    expect(box?.tagName).toBe("DIV");
    expect(box?.className).toBe("card card--padded");
  });

  it("named by its own heading is still a section", () => {
    render(
      <Card aria-labelledby="mail-title">
        <h3 id="mail-title">Mail</h3>
      </Card>,
    );
    expect(screen.getByRole("region", { name: "Mail" }).className).toBe("card");
  });
});

describe("Hint", () => {
  it("is muted text, with an id for a control that points at it", () => {
    render(<Hint id="window-hint">Times are in the server's time zone.</Hint>);
    const hint = screen.getByText("Times are in the server's time zone.");
    expect(hint.tagName).toBe("P");
    expect(hint.className).toBe("hint");
    expect(hint.id).toBe("window-hint");
  });
});

describe("Badge", () => {
  it("is text in a pill, in one of three tones", () => {
    render(
      <>
        <Badge>Dieser Browser</Badge>
        <Badge tone="quiet">3</Badge>
        <Badge tone="outlined" icon="plus">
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

  it("draws a note, a warning and an error each with its own icon", () => {
    const { container } = render(
      <>
        <Notice>Gespeichert.</Notice>
        <Notice tone="warning">Zertifikat wird nicht geprüft.</Notice>
        <Notice tone="danger">Fehlgeschlagen.</Notice>
      </>,
    );
    const [info, warning, danger] = container.querySelectorAll(".notice");
    expect(warning?.className).toBe("notice notice--warning");
    const drawing = (notice: Element | undefined) =>
      notice?.querySelector("svg path:not(.icon__facet)")?.getAttribute("d");
    expect(drawing(info)).toBe(iconPath("info"));
    expect(drawing(warning)).toBe(iconPath("warning"));
    expect(drawing(danger)).toBe(iconPath("alert"));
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

describe("BadgeList", () => {
  it("is a named list of badges", () => {
    render(
      <BadgeList label="Team-Rollen">
        <BadgeItem>Bearbeiter</BadgeItem>
        <BadgeItem tone="quiet">Prüfer</BadgeItem>
      </BadgeList>,
    );
    const list = screen.getByRole("list", { name: "Team-Rollen" });
    expect(list.className).toBe("badge-list");
    const badges = [...list.querySelectorAll("li > .badge")].map((badge) => badge.textContent);
    expect(badges).toEqual(["Bearbeiter", "Prüfer"]);
    expect(list.querySelector(".badge--quiet")?.textContent).toBe("Prüfer");
  });
});
