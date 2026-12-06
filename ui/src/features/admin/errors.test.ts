import { describe, expect, it } from "vitest";
import { ApiError } from "../../api/client";
import type { Translate } from "../../i18n/i18n";
import { errorText } from "./errors";
import { ADD_MEMBER_ERRORS, MEMBER_ERRORS } from "./errorTexts";

/** Answers with the key, so a test sees which text was chosen. */
const t = ((key: string) => key) as Translate;

function conflict(reason?: string, field?: string): ApiError {
  const error = { code: "conflict", message: "refused", field, reason };
  return new ApiError("conflict", 409, "refused", field, { error });
}

describe("error texts", () => {
  // A 409 on a member change says what it was by its reason, not by its status (RG-19).
  it("names each member conflict by the server's reason", () => {
    expect(errorText(t, conflict("members.last_owner"), MEMBER_ERRORS)).toBe(
      "admin.members.lastOwner",
    );
    expect(errorText(t, conflict("sso.role_managed"), MEMBER_ERRORS)).toBe(
      "admin.members.idpManagedError",
    );
    expect(errorText(t, conflict("members.already_member"), MEMBER_ERRORS)).toBe(
      "admin.members.alreadyMember",
    );
  });

  it("does not call every other conflict the last owner", () => {
    expect(errorText(t, conflict(), MEMBER_ERRORS)).toBe("errors.conflict");
    expect(errorText(t, conflict("members.account_locked"), MEMBER_ERRORS)).toBe("errors.conflict");
  });

  it("keeps the field-specific text when there is no reason", () => {
    expect(errorText(t, conflict(undefined, "email"), ADD_MEMBER_ERRORS)).toBe(
      "admin.members.alreadyMember",
    );
    expect(errorText(t, conflict("members.already_member", "email"), ADD_MEMBER_ERRORS)).toBe(
      "admin.members.alreadyMember",
    );
  });
});
