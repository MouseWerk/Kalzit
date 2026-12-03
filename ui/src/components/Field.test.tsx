import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { Field, Input, NativeSelect, Textarea, useFieldControl } from "./Field";
import { TextField } from "./TextField";

/** A control of its own (a picker, a code editor) that takes the field's wiring itself. */
function Custom() {
  const control = useFieldControl();
  return <button type="button" {...control} />;
}

function Harness() {
  const [value, setValue] = useState("");
  return <TextField label="Name" value={value} onValueChange={setValue} error="Zu kurz" />;
}

describe("Field", () => {
  it("names the control with its label and describes it with the error, then the hint", () => {
    render(
      <Field label="Name" hint="Wie andere dich sehen." error="Gib einen Namen ein." required>
        <Input />
      </Field>,
    );
    const input = screen.getByRole("textbox", { name: "Name" });
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-required")).toBe("true");
    const described = (input.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent);
    expect(described).toEqual(["Gib einen Namen ein.", "Wie andere dich sehen."]);
  });

  it("leaves out what it does not have", () => {
    render(
      <Field label="Name">
        <Input />
      </Field>,
    );
    const input = screen.getByRole("textbox", { name: "Name" });
    expect(input.hasAttribute("aria-describedby")).toBe(false);
    expect(input.hasAttribute("aria-invalid")).toBe(false);
    expect(input.hasAttribute("aria-required")).toBe(false);
    expect(document.querySelector(".field__hint, .field__error")).toBeNull();
  });

  it("keeps a description the control brings itself", () => {
    render(
      <>
        <p id="own">Eigene Beschreibung</p>
        <Field label="Adresse" hint="Mit https://">
          <Input aria-describedby="own" mono />
        </Field>
      </>,
    );
    const input = screen.getByRole("textbox", { name: "Adresse" });
    expect(input.getAttribute("aria-describedby")?.split(" ")).toContain("own");
    expect(input.getAttribute("aria-describedby")?.split(" ")).toHaveLength(2);
    expect(input.className).toBe("input input--mono");
  });

  it("wires a textarea and a native select the same way", () => {
    render(
      <>
        <Field label="Notiz" hint="Optional">
          <Textarea />
        </Field>
        <Field label="Größe" error="Zu klein">
          <NativeSelect defaultValue="10">
            <option value="10">10</option>
          </NativeSelect>
        </Field>
      </>,
    );
    expect(screen.getByRole("textbox", { name: "Notiz" }).getAttribute("aria-describedby")).toMatch(
      /-hint$/,
    );
    const select = screen.getByRole("combobox", { name: "Größe" });
    expect(select.getAttribute("aria-invalid")).toBe("true");
    expect(select.className).toBe("select");
  });

  it("hands its wiring to any control through useFieldControl", () => {
    render(
      <Field label="Quelle" hint="Wähle eine Datenquelle.">
        <Custom />
      </Field>,
    );
    const button = screen.getByRole("button", { name: "Quelle" });
    expect(button.getAttribute("aria-describedby")).toMatch(/-hint$/);
  });

  it("names a value without a control as a group", () => {
    render(
      <Field label="E-Mail" hint="Ändert ein Admin." readOnlyValue>
        <span>ada@example.org</span>
      </Field>,
    );
    const group = screen.getByRole("group", { name: "E-Mail" });
    expect(group.textContent).toContain("ada@example.org");
    expect(group.getAttribute("aria-describedby")).toMatch(/-hint$/);
    expect(document.querySelector("label")).toBeNull();
  });

  it("gives controls outside a field nothing", () => {
    render(<Input aria-label="Suche" />);
    const input = screen.getByRole("textbox", { name: "Suche" });
    expect(input.hasAttribute("id")).toBe(false);
  });
});

describe("TextField", () => {
  it("is a field around an input and reports each change", async () => {
    render(<Harness />);
    const input = screen.getByRole("textbox", { name: "Name" });
    await userEvent.type(input, "Ada");
    expect(input).toHaveProperty("value", "Ada");
    expect(input.getAttribute("aria-invalid")).toBe("true");
  });
});
