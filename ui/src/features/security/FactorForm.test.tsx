import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FactorForm } from "./FactorForm";

const IN_TEN_MINUTES = () => Date.now() + 10 * 60_000;

describe("FactorForm while locked", () => {
  it("does not answer Enter in the recovery code: no request, no field error", () => {
    const submit = vi.fn(async () => {});
    const { container } = render(
      <FactorForm
        methods={["recovery"]}
        passkeyOptions={async () => ({})}
        submit={submit}
        lockedUntil={IN_TEN_MINUTES()}
      />,
    );
    const button = screen.getByRole("button", { name: /Possible again in/ });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    const form = container.querySelector("form");
    expect(form).not.toBeNull();
    fireEvent.submit(form as HTMLFormElement);
    expect(submit).not.toHaveBeenCalled();
    expect(screen.queryByText("Enter a recovery code.")).toBeNull();
  });

  it("does not answer Enter in the app's code either", () => {
    const submit = vi.fn(async () => {});
    const { container } = render(
      <FactorForm
        methods={["totp"]}
        passkeyOptions={async () => ({})}
        submit={submit}
        lockedUntil={IN_TEN_MINUTES()}
      />,
    );
    fireEvent.submit(container.querySelector("form") as HTMLFormElement);
    expect(submit).not.toHaveBeenCalled();
    expect(screen.queryByText("Enter the six-digit code.")).toBeNull();
  });

  it("asks for the recovery code when it is not locked", () => {
    const submit = vi.fn(async () => {});
    const { container } = render(
      <FactorForm methods={["recovery"]} passkeyOptions={async () => ({})} submit={submit} />,
    );
    fireEvent.submit(container.querySelector("form") as HTMLFormElement);
    expect(submit).not.toHaveBeenCalled();
    expect(screen.getByText("Enter a recovery code.")).toBeTruthy();
  });
});
