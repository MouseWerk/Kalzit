import { isRecord } from "../../api/client";
import type { CertificateOffer } from "../../api/generated/shapes";

/**
 * The trust of a source's connection, as the form and the list show it (server
 * `datasources::tls`): whether the certificate check is turned off, whether one certificate is
 * trusted, and whether a URL sends credentials without encryption.
 */

/**
 * The settings that turn the certificate check off: `tlsSkipVerify`, and `trustServerCertificate`,
 * the older name SQL Server, Neo4j and Memgraph keep for it.
 */
export const SKIP_VERIFY_FIELDS: readonly string[] = ["tlsSkipVerify", "trustServerCertificate"];

/**
 * The trusted certificate of a source (D12): the SHA-256 of exactly the certificate it accepts,
 * set through "Diesem Zertifikat vertrauen" after a failed test. "Don't verify certificate" wins
 * over it.
 */
export const PIN_FIELD = "tlsPinSha256";

/** The settings that hold a URL the source connects to. */
const URL_FIELDS: readonly string[] = ["url", "restppUrl"];

/** Whether these settings (stored or in the form) turn the certificate check off. */
export function skipsVerify(settings: Readonly<Record<string, unknown>>): boolean {
  return SKIP_VERIFY_FIELDS.some((name) => settings[name] === true);
}

/** Whether a URL of these settings is plain `http://` or `ws://`: credentials go unencrypted. */
export function plainUrl(settings: Readonly<Record<string, unknown>>): boolean {
  return URL_FIELDS.some((name) => {
    const value = settings[name];
    return typeof value === "string" && /^\s*(http|ws):\/\//iu.test(value);
  });
}

/** A certificate a failed test offers to trust (D12), when the answer has a readable one. */
export function parseCertificateOffer(value: unknown): CertificateOffer | undefined {
  if (
    !isRecord(value) ||
    typeof value.server !== "string" ||
    typeof value.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/u.test(value.sha256)
  ) {
    return undefined;
  }
  return {
    server: value.server,
    sha256: value.sha256,
    subject: typeof value.subject === "string" ? value.subject : "",
    issuer: typeof value.issuer === "string" ? value.issuer : "",
    notAfterMs: typeof value.notAfterMs === "number" ? value.notAfterMs : null,
  };
}
