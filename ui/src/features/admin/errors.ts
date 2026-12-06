import { type ErrorCode, isApiError } from "../../api/client";
import type { MessageKey, Translate } from "../../i18n/i18n";
import { errorReason, reasonText } from "../datasources/reasons";

/**
 * Texts that say more than the generic one, in the context of one action: by the server's reason
 * (`"reason:members.last_owner"`), by code, or by code and the request field the server names
 * (`"conflict:name"` is a taken name, plain `"conflict"` the rest). The reason wins, then the
 * field-specific text.
 */
export type ErrorTexts = Partial<
  Record<ErrorCode | `${ErrorCode}:${string}` | `reason:${string}`, MessageKey>
>;

export function errorCodeOf(error: unknown): ErrorCode {
  return isApiError(error) ? error.code : "internal";
}

/**
 * The text for a failed request. The server answers the protection rules (the last owner, the
 * last server admin, giving or taking more than one holds) with `conflict` or `forbidden`; the
 * caller knows which action failed and passes the readable text for it.
 */
export function errorText(t: Translate, error: unknown, texts: ErrorTexts = {}): string {
  // A full quota answers every create the same way: say which, and who can change it.
  const reason = errorReason(error);
  if (reason?.reason === "orgs.quota_full") {
    return reasonText(t, reason) ?? t("errors.conflict");
  }
  const byReason = reason === undefined ? undefined : texts[`reason:${reason.reason}`];
  if (byReason !== undefined) {
    return t(byReason);
  }
  const code = errorCodeOf(error);
  const field = isApiError(error) ? error.field : undefined;
  const specific = field === undefined ? undefined : texts[`${code}:${field}`];
  return t(specific ?? texts[code] ?? `errors.${code}`);
}
