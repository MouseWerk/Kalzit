import { describe, expect, it } from "vitest";
import { ORG_ROLES } from "../../api/auth";
import { generatedUnion } from "../../test/generated";
import { BUILT_IN_ROLE_PERMISSIONS } from "./catalog";

describe("built-in roles", () => {
  // The UI pins the built-in roles' permissions for callers who may not read the roles list; the
  // server's table (`authz::BuiltinRole::permissions`) is the truth (RG-21).
  it.each(ORG_ROLES)("holds the same permissions as the server for %s", (role) => {
    const type = `BuiltIn${role[0]?.toUpperCase()}${role.slice(1)}Permission`;
    expect([...BUILT_IN_ROLE_PERMISSIONS[role]].sort()).toEqual(generatedUnion(type).sort());
  });
});
