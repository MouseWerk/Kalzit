/**
 * The trust of a source's connection, as the form and the list show it (server
 * `datasources::tls`): whether the certificate check is turned off, and whether a URL sends
 * credentials without encryption.
 */

/**
 * The settings that turn the certificate check off: `tlsSkipVerify`, and `trustServerCertificate`,
 * the older name SQL Server, Neo4j and Memgraph keep for it.
 */
export const SKIP_VERIFY_FIELDS: readonly string[] = ["tlsSkipVerify", "trustServerCertificate"];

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
