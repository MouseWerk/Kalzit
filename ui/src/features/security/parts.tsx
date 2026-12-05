import type { Ref } from "react";
import { LinkButton } from "../../components/Button";
import { TextField } from "../../components/TextField";
import { useI18n } from "../../i18n/i18n";
import type { TotpSetup } from "./api";
import { CopyButton } from "./CopyButton";
import "./security.css";

/** Six digits, with or without spaces; what the person typed otherwise stays as it is. */
export function digitsOf(text: string): string {
  return text.replace(/[\s-]/g, "");
}

/**
 * The field of a six-digit code. It takes the code with or without spaces and sends it on its own
 * at the sixth digit; Enter sends what is there.
 */
export function CodeField({
  label,
  value,
  onValueChange,
  onComplete,
  error,
  hint,
  readOnly,
  ref,
}: {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  onComplete: (code: string) => void;
  error?: string | undefined;
  hint?: string | undefined;
  readOnly?: boolean;
  ref?: Ref<HTMLInputElement> | undefined;
}) {
  return (
    <div className="factor__code">
      <TextField
        {...(ref === undefined ? {} : { ref })}
        label={label}
        name="one-time-code"
        autoComplete="one-time-code"
        inputMode="numeric"
        spellCheck={false}
        maxLength={9}
        readOnly={readOnly}
        value={value}
        hint={hint}
        error={error}
        onValueChange={(next) => {
          onValueChange(next);
          const digits = digitsOf(next);
          if (/^\d{6}$/.test(digits) && digitsOf(value) !== digits) {
            onComplete(digits);
          }
        }}
      />
    </div>
  );
}

/** The QR code the server computed, drawn in the theme-independent QR colors. */
export function QrImage({ setup }: { setup: TotpSetup }) {
  const { t } = useI18n();
  if (setup.qr === null) {
    return null;
  }
  // Four modules of quiet zone on every side, as scanners expect.
  const size = setup.qr.size + 8;
  return (
    <svg
      className="totp-setup__qr"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={t("security.totp.qrLabel")}
      shapeRendering="crispEdges"
    >
      <path transform="translate(4 4)" d={setup.qr.path} />
    </svg>
  );
}

/**
 * Setting up an authenticator app (frame 4B): the QR code and the key to type by hand, then the
 * first code from the app, which the server checks before it keeps the key.
 */
export function TotpSetupPanel({
  setup,
  code,
  onCodeChange,
  onComplete,
  error,
  busy,
  codeRef,
}: {
  setup: TotpSetup;
  code: string;
  onCodeChange: (value: string) => void;
  onComplete: (code: string) => void;
  error?: string | undefined;
  busy: boolean;
  codeRef?: Ref<HTMLInputElement> | undefined;
}) {
  const { t } = useI18n();
  return (
    <div className="totp-setup">
      <p className="totp-setup__step">{t("security.totp.scan")}</p>
      <div className="totp-setup__scan">
        <QrImage setup={setup} />
        <div className="totp-setup__manual">
          <span>{t("security.totp.manual")}</span>
          <span className="totp-setup__key" translate="no">
            {setup.secret}
          </span>
          <span className="totp-setup__meta">
            {t("security.totp.meta", { issuer: setup.issuer })}
          </span>
        </div>
      </div>
      <div className="totp-setup__actions">
        <CopyButton
          text={setup.secret.replace(/\s/g, "")}
          label={t("security.totp.copyKey")}
          done={t("security.totp.copied")}
        />
        {/* On a phone the app can take the key straight from the link. */}
        <LinkButton variant="ghost" href={setup.uri}>
          {t("security.totp.open")}
        </LinkButton>
      </div>
      <p className="totp-setup__step">{t("security.totp.codeStep")}</p>
      <CodeField
        ref={codeRef}
        label={t("security.factor.code")}
        value={code}
        readOnly={busy}
        onValueChange={onCodeChange}
        onComplete={onComplete}
        error={error}
      />
    </div>
  );
}
