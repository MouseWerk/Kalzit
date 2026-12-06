import { expectShape, isRecord, request } from "../../api/client";
import {
  type AdminOrg,
  type AdminUser,
  arrayOf,
  enc,
  isAdminOrg,
  isAdminUser,
  isNumber,
  isString,
  nullable,
  type PendingEmail,
  shape,
} from "./api";

// Deleting an account, changing its address and the organization detail (RG-2, RG-7, RG-15):
// only the server administration's lazy pages use them, so they stay out of `api.ts`, which the
// first page load carries.

/** Someone who can take over a deleted account's content in one organization. */
export interface TransferCandidate {
  userId: string;
  name: string;
  email: string;
  role: string;
  roleName: string;
}

/** What an account has in one organization, and who may take it over (RG-7). */
export interface AccountOrgContent {
  orgId: string;
  orgName: string;
  /** The account's role there; null for content made through server-admin access. */
  role: string | null;
  roleName: string | null;
  dashboards: number;
  analyses: number;
  reports: number;
  publicLinks: number;
  snapshots: number;
  /**
   * Whether the deletion needs a person here: the account owns something (in the trash or ended
   * too, which the counts leave out) and someone can take it over.
   */
  transfer: boolean;
  candidates: TransferCandidate[];
}

/** Why an account cannot be deleted now (`users.delete_self`, `users.last_owner`, ...). */
export interface DeletionBlock {
  reason: string;
  orgId?: string | undefined;
  orgName?: string | undefined;
}

/** What deleting an account takes, counted by the server when the dialog opens. */
export interface AccountDeletion {
  name: string;
  email: string;
  blocked?: DeletionBlock | undefined;
  orgs: AccountOrgContent[];
}

const isCandidate = shape<TransferCandidate>({
  userId: isString,
  name: isString,
  email: isString,
  role: isString,
  roleName: isString,
});

const isAccountOrgContent = shape<AccountOrgContent>({
  orgId: isString,
  orgName: isString,
  role: nullable(isString),
  roleName: nullable(isString),
  dashboards: isNumber,
  analyses: isNumber,
  reports: isNumber,
  publicLinks: isNumber,
  snapshots: isNumber,
  transfer: (value) => typeof value === "boolean",
  candidates: arrayOf(isCandidate),
});

const isDeletionBlock = shape<DeletionBlock>({
  reason: isString,
  orgId: (value) => value === undefined || isString(value),
  orgName: (value) => value === undefined || isString(value),
});

const isAccountDeletion = shape<AccountDeletion>({
  name: isString,
  email: isString,
  blocked: (value) => value === undefined || isDeletionBlock(value),
  orgs: arrayOf(isAccountOrgContent),
});

export async function fetchAccountDeletion(userId: string): Promise<AccountDeletion> {
  const path = `/api/admin/users/${enc(userId)}/deletion`;
  return expectShape(await request("GET", path), isAccountDeletion, "account deletion");
}

/** Deletes an account; `email` as typed to confirm, `transferTo` the new owner per organization. */
export async function deleteAccount(
  userId: string,
  email: string,
  transferTo: Record<string, string>,
): Promise<void> {
  await request("DELETE", `/api/admin/users/${enc(userId)}`, { email, transferTo });
}

/** Sends the link to the new address and a notice to the old one (RG-15). */
export async function changeUserEmail(userId: string, email: string): Promise<PendingEmail> {
  const answer = await request("POST", `/api/admin/users/${enc(userId)}/email`, { email });
  const checked = expectShape(
    answer,
    shape<{ pendingEmail: string; expiresAt: number }>({
      pendingEmail: isString,
      expiresAt: isNumber,
    }),
    "address change",
  );
  return { email: checked.pendingEmail, expiresAt: checked.expiresAt };
}

/** Withdraws a change of address that waits; answers the account. */
export async function cancelUserEmailChange(userId: string): Promise<AdminUser> {
  const answer = await request("DELETE", `/api/admin/users/${enc(userId)}/email`);
  return expectShape(answer, isAdminUser, "user");
}

/** The organization detail for server admins (RG-2): the list's row plus owners and content. */
export interface AdminOrgDetail extends AdminOrg {
  owners: { userId: string; name: string }[];
  alertRules: number;
  reports: number;
  teams: number;
  customRoles: number;
  serviceAccounts: number;
  publicLinks: number;
  /** The organization's own sign-in rules; `"inherit"` or null where the server's apply. */
  signIn: { localPassword: unknown; twoFactorRequired: unknown };
}

const isAdminOrgDetail = (value: unknown): value is AdminOrgDetail =>
  isAdminOrg(value) &&
  shape<Omit<AdminOrgDetail, keyof AdminOrg>>({
    owners: arrayOf(shape<{ userId: string; name: string }>({ userId: isString, name: isString })),
    alertRules: isNumber,
    reports: isNumber,
    teams: isNumber,
    customRoles: isNumber,
    serviceAccounts: isNumber,
    publicLinks: isNumber,
    signIn: isRecord,
  })(value);

export async function fetchOrgDetail(orgId: string): Promise<AdminOrgDetail> {
  const path = `/api/admin/orgs/${enc(orgId)}`;
  return expectShape(await request("GET", path), isAdminOrgDetail, "organization");
}
