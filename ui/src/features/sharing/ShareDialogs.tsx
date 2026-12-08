import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Button } from "../../components/Button";
import { Hint } from "../../components/Hint";
import { useI18n } from "../../i18n/i18n";
import { showToast } from "../../lib/toasts";
import { ConfirmDialog, Dialog } from "../dashboards/ui/Dialog";
import { changeExpiry, revokeShare, SHARING_KEY, type Share, shareOf } from "./api";
import { refusedMaxDays, sharingErrorText } from "./limits";
import {
  DAY_MS,
  dateText,
  durationText,
  fromDateInput,
  kindText,
  shareName,
  toDateInput,
} from "./model";
import "./sharing.css";

/**
 * Asks before a link or snapshot is revoked (board frame 13): revoking is final, so it is an
 * `alertdialog` whose focus starts on Cancel.
 */
export function RevokeDialog({
  share,
  onRevoked,
  onClose,
}: {
  share: Share;
  /** Told once the server revoked it, before the dialog closes. */
  onRevoked?: () => void;
  onClose: () => void;
}) {
  const { t, language } = useI18n();
  const queryClient = useQueryClient();
  const item = shareOf(share);
  const name = shareName(t, share);
  const revoke = useMutation({
    mutationFn: () => revokeShare(share),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [SHARING_KEY] });
      showToast({ message: t("sharing.revoke.done", { name }) });
      onRevoked?.();
      onClose();
    },
  });
  return (
    <ConfirmDialog
      alert
      title={t("sharing.revoke.title", { name })}
      confirmLabel={t("sharing.revoke.confirm")}
      busy={revoke.isPending}
      error={revoke.isError ? sharingErrorText(t, revoke.error, language) : undefined}
      onConfirm={() => revoke.mutate()}
      onCancel={onClose}
    >
      {t(
        share.kind === "link" || share.kind === "explorationLink"
          ? "sharing.revoke.textLink"
          : "sharing.revoke.textSnapshot",
      )}
      <span className="share-confirm__facts">
        <span>
          {item.createdByName === null
            ? kindText(t, share)
            : t("sharing.revoke.by", { kind: kindText(t, share), name: item.createdByName })}
        </span>
        <span>{t("sharing.views", { count: item.views })}</span>
      </span>
    </ConfirmDialog>
  );
}

/**
 * "Ablauf ändern" (board frame 15): a new day up to the longest expiry from today. The problem
 * shows at the field; Save stays available and reports the same reason.
 */
export function ExpiryDialog({
  share,
  maxExpiryDays,
  onClose,
}: {
  share: Share;
  /** The longest expiry in days, once the server said it; undefined while it is not known. */
  maxExpiryDays: number | undefined;
  onClose: () => void;
}) {
  const { dateLocale, t, language, timeZone } = useI18n();
  const queryClient = useQueryClient();
  const fieldId = useId();
  const hintId = `${fieldId}-hint`;
  const errorId = `${fieldId}-error`;
  const [now] = useState(() => Date.now());
  const [date, setDate] = useState(() => toDateInput(shareOf(share).expiresAt));
  const [checked, setChecked] = useState(false);
  // The server's own limit, once a refusal named it.
  const [refusedMax, setRefusedMax] = useState<number | undefined>(undefined);
  const maxDays = refusedMax ?? maxExpiryDays;
  // A minute inside the limit: the server counts it from its own clock, a moment later.
  const latest = maxDays === undefined ? undefined : now + maxDays * DAY_MS - 60_000;
  const picked = fromDateInput(date);
  // The last day the hint names counts whole: its end may lie past the limit, the limit itself
  // is what is saved then.
  const chosen =
    picked !== undefined && latest !== undefined && toDateInput(picked) === toDateInput(latest)
      ? Math.min(picked, latest)
      : picked;

  const save = useMutation({
    mutationFn: (expiresAt: number) => changeExpiry(share, expiresAt),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [SHARING_KEY] });
      showToast({ message: t("sharing.expiry.saved", { name: shareName(t, share) }) });
      onClose();
    },
    onError: (error) => setRefusedMax(refusedMaxDays(error)),
  });

  let problem: string | undefined;
  if (chosen === undefined) {
    problem = checked ? t("sharing.expiry.invalid") : undefined;
  } else if (chosen <= now) {
    problem = t("sharing.expiry.past");
  } else if (latest !== undefined && chosen > latest) {
    problem = t("sharing.expiry.tooLate", { date: dateText(latest, dateLocale, timeZone) });
  } else if (save.isError && refusedMaxDays(save.error) === undefined) {
    problem = sharingErrorText(t, save.error, language);
  }

  return (
    <Dialog
      title={t("sharing.expiry.title")}
      onClose={onClose}
      actions={
        <>
          <Button onClick={onClose}>{t("dashboards.dialog.cancel")}</Button>
          <Button
            variant="primary"
            type="submit"
            form={`${fieldId}-form`}
            disabled={save.isPending}
          >
            {t("sharing.save")}
          </Button>
        </>
      }
    >
      <form
        id={`${fieldId}-form`}
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          setChecked(true);
          if (chosen !== undefined && chosen > now && (latest === undefined || chosen <= latest)) {
            save.mutate(chosen);
          }
        }}
      >
        <div className="field">
          <label className="field__label" htmlFor={fieldId}>
            {t("sharing.expiry.label")}
          </label>
          <input
            id={fieldId}
            type="date"
            className="input"
            value={date}
            min={toDateInput(now + DAY_MS)}
            max={latest === undefined ? undefined : toDateInput(latest)}
            data-autofocus
            aria-invalid={problem === undefined ? undefined : true}
            aria-describedby={problem === undefined ? hintId : `${errorId} ${hintId}`}
            onChange={(event) => {
              setDate(event.currentTarget.value);
              save.reset();
            }}
          />
          {problem === undefined ? null : (
            <p className="field__error" id={errorId} role="alert">
              {problem}
            </p>
          )}
          <Hint id={hintId}>
            {latest === undefined || maxDays === undefined
              ? t("sharing.expiry.hintPlain")
              : t("sharing.expiry.hint", {
                  date: dateText(latest, dateLocale, timeZone),
                  duration: durationText(t, maxDays * DAY_MS),
                })}
          </Hint>
        </div>
      </form>
    </Dialog>
  );
}
