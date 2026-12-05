import type { ErrorTexts } from "./errors";

// The texts per action live apart from `errorText`, which the first page loads: each page
// brings only the tables it uses.

/**
 * Changing or removing a member: the last owner stays, a group mapping may hold the role, and
 * nobody acts beyond what they hold. Each conflict says which by its reason; one without a known
 * reason (a change meanwhile) gets the generic text.
 */
export const MEMBER_ERRORS: ErrorTexts = {
  "reason:members.last_owner": "admin.members.lastOwner",
  "reason:sso.role_managed": "admin.members.idpManagedError",
  "reason:members.already_member": "admin.members.alreadyMember",
  forbidden: "admin.members.exceedsYou",
};

/** Adding a member by email address. */
export const ADD_MEMBER_ERRORS: ErrorTexts = {
  "validation:email": "validation.emailInvalid",
  "validation:role": "admin.members.unknownRole",
  "reason:members.already_member": "admin.members.alreadyMember",
  "conflict:email": "admin.members.alreadyMember",
  forbidden: "admin.members.cannotGrant",
};

/** Teams: names, and the team's roles that the caller must hold. */
export const TEAM_ERRORS: ErrorTexts = {
  "conflict:name": "admin.teams.nameTaken",
  "validation:roles": "admin.teams.rolesInvalid",
  "reason:teams.contact_email_invalid": "admin.teams.settings.contactEmailInvalid",
  "reason:teams.time_zone_invalid": "admin.teams.settings.timeZoneInvalid",
  "reason:teams.start_dashboard_unknown": "admin.teams.settings.startDashboardUnknown",
  forbidden: "admin.teams.rolesExceedYou",
};

/** Roles: names, the role limit, and permissions the caller does not hold. */
export const ROLE_ERRORS: ErrorTexts = {
  "conflict:name": "admin.roles.nameTaken",
  "validation:name": "admin.roles.nameNotAllowed",
  conflict: "admin.roles.limit",
  forbidden: "admin.roles.cannotGrant",
};

/** Demoting or locking a server admin: the last one stays. */
export const SERVER_ADMIN_ERRORS: ErrorTexts = {
  conflict: "admin.users.lastServerAdmin",
  "conflict:email": "admin.users.emailTaken",
};

/**
 * Locking an account: refused for the last active server admin and for the last enabled owner
 * of an organization; the answer does not say which, so the text names both.
 */
export const LOCK_ERRORS: ErrorTexts = {
  conflict: "admin.users.cannotLock",
};

/** Granting access with a level beyond what the caller holds on the resource. */
export const GRANT_ERRORS: ErrorTexts = {
  forbidden: "admin.access.cannotGrant",
};

/** Changing a setting the environment or file sets, or a value the server rejects. */
export const SETTING_ERRORS: ErrorTexts = {
  conflict: "admin.settings.notEditable",
  "validation:value": "admin.settings.rejected",
};
