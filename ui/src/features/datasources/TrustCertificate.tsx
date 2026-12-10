import type { CertificateOffer } from "../../api/generated/shapes";
import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Notice } from "../../components/Notice";
import { useI18n } from "../../i18n/i18n";
import { dateTimeFormat } from "../../lib/regionalFormat";
import { zoneOption } from "../../lib/timeSettings";
import "./trustCertificate.css";

/** The characters of a fingerprint a short mention shows. */
const SHORT = 16;

/** The start of a fingerprint for lists and rows: 16 hex digits and an ellipsis. */
export function shortSha(sha256: string): string {
  return sha256.length > SHORT ? `${sha256.slice(0, SHORT)}…` : sha256;
}

/**
 * "Diesem Zertifikat vertrauen" (board Network086, D12): the certificate a failed test read from
 * the server, with what it says about itself, and a calm word on what trusting it means. The
 * data source form and the contact points share it; what a confirmation does is theirs.
 */
export function TrustCertificateDialog({
  offer,
  busy = false,
  error,
  onConfirm,
  onClose,
}: {
  offer: CertificateOffer;
  busy?: boolean;
  /** Why the last confirmation did not go through. */
  error?: string | null | undefined;
  onConfirm: () => void;
  onClose: () => void;
}) {
  const { t, dateLocale, timeZone } = useI18n();
  const validUntil =
    offer.notAfterMs === null
      ? t("datasources.tlsTrust.unknown")
      : dateTimeFormat(dateLocale, { dateStyle: "medium", ...zoneOption(timeZone) }).format(
          new Date(offer.notAfterMs),
        );
  const text = (value: string) => (value === "" ? t("datasources.tlsTrust.unknown") : value);
  return (
    <Dialog
      title={t("datasources.tlsTrust.title")}
      onClose={onClose}
      size="medium"
      footer={
        <Button variant="primary" disabled={busy} onClick={onConfirm}>
          {t("datasources.tlsTrust.confirm")}
        </Button>
      }
    >
      <div className="trust-cert">
        <p>{t("datasources.tlsTrust.lead", { server: offer.server })}</p>
        <dl className="trust-cert__facts">
          <dt>{t("datasources.tlsTrust.server")}</dt>
          <dd className="trust-cert__mono" translate="no">
            {offer.server}
          </dd>
          <dt>{t("datasources.tlsTrust.sha256")}</dt>
          <dd className="trust-cert__mono" translate="no">
            {offer.sha256}
          </dd>
          <dt>{t("datasources.tlsTrust.subject")}</dt>
          <dd translate="no">{text(offer.subject)}</dd>
          <dt>{t("datasources.tlsTrust.issuer")}</dt>
          <dd translate="no">{text(offer.issuer)}</dd>
          <dt>{t("datasources.tlsTrust.notAfter")}</dt>
          <dd>{validUntil}</dd>
        </dl>
        <Notice icon="alert">{t("datasources.tlsTrust.trustWarning")}</Notice>
        {error === undefined || error === null ? null : (
          <Notice tone="danger" role="alert">
            {error}
          </Notice>
        )}
      </div>
    </Dialog>
  );
}

/**
 * A trusted certificate as a form shows it: a calm row with the start of its fingerprint and
 * "Entfernen". Removed but still stored, it says it goes with the next save and can be kept.
 */
export function TrustedCertificateRow({
  value,
  stored,
  disabled = false,
  onChange,
}: {
  /** The fingerprint the form holds; empty when none. */
  value: string;
  /** The fingerprint saved so far; empty when none. */
  stored: string;
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const { t } = useI18n();
  if (value === "" && stored === "") {
    return null;
  }
  return (
    <fieldset className="trust-cert-row" aria-label={t("datasources.settings.tlsPinSha256")}>
      {value === "" ? (
        <>
          <span className="trust-cert-row__text">{t("datasources.tlsTrust.removedOnSave")}</span>
          <Button variant="ghost" size="small" disabled={disabled} onClick={() => onChange(stored)}>
            {t("datasources.tlsTrust.keep")}
          </Button>
        </>
      ) : (
        <>
          <span className="trust-cert-row__text">
            {t("datasources.tlsTrust.trusted")}{" "}
            <span className="trust-cert__mono" translate="no" title={value}>
              {shortSha(value)}
            </span>
            {value === stored ? null : (
              <span className="trust-cert-row__note"> {t("datasources.tlsTrust.onSave")}</span>
            )}
          </span>
          <Button variant="ghost" size="small" disabled={disabled} onClick={() => onChange("")}>
            {t("datasources.tlsTrust.remove")}
          </Button>
        </>
      )}
    </fieldset>
  );
}
