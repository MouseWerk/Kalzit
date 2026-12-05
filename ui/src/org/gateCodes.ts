import { type ComponentType, createContext } from "react";
import type { ErrorCode } from "../api/client";

/**
 * The answers of an organization whose sign-in rules refuse this session (docs/api/access.md,
 * "Organization sign-in rules"): a second factor it requires, or a sign-in through its provider
 * instead of a password. A server admin who opens an organization without a membership confirms
 * their second factor once per session, or sets one up first ("Server admins in organizations").
 *
 * Apart from the gate page (`OrgGate.tsx`), so a lazy page can tell the codes without pulling the
 * page and its dialogs out of the first page load.
 */
export type OrgGateCode = Extract<
  ErrorCode,
  | "org_second_factor_required"
  | "org_provider_sign_in_required"
  | "server_admin_confirm_required"
  | "server_admin_second_factor_required"
>;

const GATE_CODES: readonly ErrorCode[] = [
  "org_second_factor_required",
  "org_provider_sign_in_required",
  "server_admin_confirm_required",
  "server_admin_second_factor_required",
];

export function isOrgGateCode(code: ErrorCode): code is OrgGateCode {
  return GATE_CODES.includes(code);
}

/**
 * The gate page, handed down by the shell to the pages that show it for another organization
 * than the current one (the server admin's organization detail). A lazy page that imported the
 * page itself would split the shell's own modules out of the first page load.
 */
export const OrgGatePageContext = createContext<ComponentType<{
  code: OrgGateCode;
  orgName: string;
}> | null>(null);
