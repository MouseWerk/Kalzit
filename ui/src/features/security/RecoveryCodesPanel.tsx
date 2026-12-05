import { type ReactNode, useId } from "react";
import { Button } from "../../components/Button";
import { Checkbox } from "../../components/Checkbox";
import { Icon } from "../../components/Icon";
import { useI18n } from "../../i18n/i18n";
import { CopyButton } from "./CopyButton";
import "./recoveryCodes.css";

/**
 * The recovery codes in a module of their own: they show only after a factor was set up, so the
 * sign-in pages before the app load them when that step comes, not with the first page.
 */

/** The codes as a text file. */
function download(codes: readonly string[], header: string) {
  const text = [header, "", ...codes, ""].join("\n");
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "kalzit-recovery-codes.txt";
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export interface RecoveryCodesPanelProps {
  codes: readonly string[];
  account: string;
  saved: boolean;
  onSavedChange: (saved: boolean) => void;
  children?: ReactNode;
}

/**
 * Recovery codes, shown once (frame 4C): download, copy and print, and a check that they were put
 * away; `children` is the button that goes on, which the caller enables with `saved`.
 */
export function RecoveryCodesPanel({
  codes,
  account,
  saved,
  onSavedChange,
  children,
}: RecoveryCodesPanelProps) {
  const { t } = useI18n();
  const listId = useId();
  return (
    <div className="recovery-codes">
      <ol className="recovery-codes__list" id={listId} aria-label={t("security.codes.list")}>
        {codes.map((code, index) => (
          <li key={code} className="recovery-codes__item">
            <span className="recovery-codes__number" aria-hidden="true">
              {index + 1}
            </span>
            <span translate="no">{code}</span>
          </li>
        ))}
      </ol>
      <div className="recovery-codes__actions">
        <Button onClick={() => download(codes, t("security.codes.fileHeader", { account }))}>
          <Icon name="download" />
          {t("security.codes.download")}
        </Button>
        <CopyButton
          text={codes.join("\n")}
          label={t("security.codes.copy")}
          done={t("security.codes.copied")}
        />
        <Button onClick={() => window.print()}>{t("security.codes.print")}</Button>
      </div>
      <p className="recovery-codes__note">{t("security.codes.note")}</p>
      <Checkbox
        label={t("security.codes.saved")}
        checked={saved}
        onChange={(event) => onSavedChange(event.currentTarget.checked)}
      />
      {children}
    </div>
  );
}
