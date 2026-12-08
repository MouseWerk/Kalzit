import { hasMessage, type Translate } from "../../../i18n/i18n";
import { type DateLocale, languageOf } from "../../../lib/regionalFormat";
import type { AuditEvent } from "../api";
import { isBuiltInRole, roleLabel } from "../catalog";
import { formatDateTime } from "./format";

/** What an audit entry is about and what it recorded, in words, with the raw rest kept apart. */
export interface AuditDetails {
  /** The resource by its kind and current name ("Dashboard „Umsatz“"); null for none. */
  about: string | null;
  /** The recorded fields a person can read ("Rolle: Betrachter", "Felder: Name, Pfad"). */
  facts: string[];
  /** Ids and structured values, one line each, for the folded "Details". */
  raw: string[];
}

/** Ids, references and hashes: kept for the curious, never in the readable line. */
const ID_KEY = /(^id$|Id$|Ids$|Hash$)/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
/** Fields that hold a role's id, shown by the role's name. */
const ROLE_KEYS = new Set(["role", "from", "to"]);
/**
 * The fields whose value is a list of changed field names (written in words); every other list
 * holds values (group names, roles) and stays as recorded, even where one reads like a field.
 */
const CHANGED_LIST_KEYS = new Set(["fields", "keys", "changed"]);
/** Times are recorded in Unix milliseconds; anything this large in an `…At` field is one. */
const MIN_TIME_MS = 100_000_000_000;

function isEmpty(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    value === "" ||
    (Array.isArray(value) && value.length === 0) ||
    (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0)
  );
}

function looksLikeId(value: unknown): boolean {
  return typeof value === "string" && (UUID.test(value) || ULID.test(value));
}

/** A recorded field's name in words, or the field as recorded for one this UI has no text for. */
function fieldLabel(t: Translate, key: string): string {
  const message = `serverAdmin.auditField.${key}`;
  return hasMessage(message) ? t(message) : key;
}

/** A resource kind in words, or the kind as recorded. */
function resourceLabel(t: Translate, type: string): string {
  const message = `serverAdmin.auditResource.${type}`;
  return hasMessage(message) ? t(message) : type;
}

/**
 * Turns an audit entry into readable parts: the resource by its current name (the server names
 * what still exists and what the viewer may see), the recorded fields without empty values, with
 * field names in words, and ids and nested values in a separate raw list.
 */
export function auditDetails(
  t: Translate,
  event: Pick<AuditEvent, "resourceType" | "resourceId" | "resourceName" | "summary">,
  dateLocale: DateLocale,
  zone: string | null,
): AuditDetails {
  const raw: string[] = [];
  let about: string | null = null;
  if (event.resourceType !== null) {
    const kind = resourceLabel(t, event.resourceType);
    const name = event.resourceName;
    about =
      name === undefined || name === "" ? kind : t("serverAdmin.audit.about", { type: kind, name });
    if (event.resourceId !== null && event.resourceId !== "") {
      raw.push(`${event.resourceType} ${event.resourceId}`);
    }
  }
  const numbers = new Intl.NumberFormat(languageOf(dateLocale));
  const facts: string[] = [];
  for (const [key, value] of Object.entries(event.summary ?? {})) {
    if (isEmpty(value)) {
      continue;
    }
    if (ID_KEY.test(key) || looksLikeId(value)) {
      raw.push(`${key}: ${Array.isArray(value) ? value.join(", ") : String(value)}`);
      continue;
    }
    const text = readable(t, key, value, numbers, dateLocale, zone);
    if (text === null) {
      raw.push(`${key}: ${JSON.stringify(value)}`);
    } else {
      facts.push(`${fieldLabel(t, key)}: ${text}`);
    }
  }
  return { about, facts, raw };
}

/** One recorded value in words; null for a value that only reads as JSON. */
function readable(
  t: Translate,
  key: string,
  value: unknown,
  numbers: Intl.NumberFormat,
  dateLocale: DateLocale,
  zone: string | null,
): string | null {
  if (typeof value === "boolean") {
    return t(value ? "serverAdmin.audit.yes" : "serverAdmin.audit.no");
  }
  if (typeof value === "number") {
    return key.endsWith("At") && value > MIN_TIME_MS
      ? formatDateTime(value, dateLocale, zone)
      : numbers.format(value);
  }
  if (typeof value === "string") {
    return ROLE_KEYS.has(key) && isBuiltInRole(value) ? roleLabel(t, value, undefined) : value;
  }
  if (Array.isArray(value)) {
    if (value.every((item) => typeof item === "string")) {
      // Lists of changed fields name each field in words ("Felder: Pfad").
      return CHANGED_LIST_KEYS.has(key)
        ? value.map((item) => fieldLabel(t, item)).join(", ")
        : value.join(", ");
    }
    if (value.every((item) => typeof item === "number")) {
      return value.map((item) => numbers.format(item)).join(", ");
    }
  }
  return null;
}
