import { Button } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { FormAlert } from "../../components/FormAlert";
import { Hint } from "../../components/Hint";
import { useI18n } from "../../i18n/i18n";
import { panelParts } from "./diff";
import type { PanelModel } from "./model";
import { PART_KEYS } from "./SaveDialogs";

/**
 * Leaving the panel editor opened from the view with a change (board ContextMenus086, D13): save
 * it or let it go. The close button in the title stays in the editor; the footer holds only the
 * two real actions.
 */
export function LeavePanelDialog({
  title,
  busy,
  error,
  onSave,
  onDiscard,
  onStay,
}: {
  /** The panel's title. */
  title: string;
  busy: boolean;
  error?: string | null | undefined;
  onSave: () => void;
  onDiscard: () => void;
  onStay: () => void;
}) {
  const { t } = useI18n();
  return (
    <Dialog
      title={t("dashboards.editor.leaveTitle", { title })}
      onClose={onStay}
      backGuard={false}
      footer={
        <>
          <Button variant="ghost" onClick={onDiscard}>
            {t("dashboards.editor.discard")}
          </Button>
          <Button variant="primary" onClick={onSave} loading={busy} data-autofocus>
            {t("dashboards.editor.saveFromView")}
          </Button>
        </>
      }
    >
      <p>{t("dashboards.editor.leaveText")}</p>
      <FormAlert>{error ?? undefined}</FormAlert>
    </Dialog>
  );
}

/** One side of the comparison: what changed in the panel since the editor opened, in words. */
function Side({
  heading,
  before,
  after,
}: {
  heading: string;
  before: PanelModel;
  after: PanelModel | undefined;
}) {
  const { t } = useI18n();
  const parts = after === undefined ? [] : panelParts(before, after);
  return (
    <section className="conflict__side" aria-label={heading}>
      <h3 className="conflict__title">{heading}</h3>
      {after === undefined ? (
        <Hint>{t("dashboards.panelConflict.gone")}</Hint>
      ) : parts.length === 0 ? (
        <Hint>{t("dashboards.diff.none")}</Hint>
      ) : (
        <ul className="conflict__list">
          {parts.map((part) => (
            <li key={part}>
              {part === "title"
                ? t("dashboards.diff.title", { from: before.title, to: after.title })
                : t(PART_KEYS[part])}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Someone saved a newer version that changed or removed the panel being edited (board
 * ContextMenus086, D12): only this panel is compared. The close button in the title (and
 * Escape) goes back to the editor, which then builds on the newer version.
 */
export function PanelConflictDialog({
  title,
  byName,
  version,
  time,
  opened,
  mine,
  theirs,
  busy,
  error,
  onSaveMine,
  onDiscardMine,
  onStay,
}: {
  /** The panel's title as edited. */
  title: string;
  /** Who saved the newer version; null once the account is gone. */
  byName: string | null;
  version: number;
  /** When it was saved, as the person reads times. */
  time: string;
  /** The panel as the editor opened it. */
  opened: PanelModel;
  mine: PanelModel;
  /** Their panel; absent when they removed it. */
  theirs: PanelModel | undefined;
  busy: boolean;
  error?: string | null | undefined;
  onSaveMine: () => void;
  onDiscardMine: () => void;
  onStay: () => void;
}) {
  const { t } = useI18n();
  const name = byName ?? t("dashboards.panelConflict.someone");
  const removed = theirs === undefined;
  return (
    <Dialog
      title={
        removed
          ? t("dashboards.panelConflict.removed", { name })
          : t("dashboards.panelConflict.title", { name })
      }
      onClose={onStay}
      size="medium"
      footer={
        <>
          <Button variant="secondary" onClick={onDiscardMine}>
            {t("dashboards.panelConflict.discardMine")}
          </Button>
          <Button variant="primary" onClick={onSaveMine} loading={busy} data-autofocus>
            {removed
              ? t("dashboards.panelConflict.addBack")
              : t("dashboards.panelConflict.saveMine")}
          </Button>
        </>
      }
    >
      <p>{t("dashboards.panelConflict.text", { version: String(version), time, title })}</p>
      <FormAlert>{error ?? undefined}</FormAlert>
      <div className="conflict">
        <Side heading={t("dashboards.panelConflict.mine")} before={opened} after={mine} />
        <Side
          heading={t("dashboards.panelConflict.theirs", { name })}
          before={opened}
          after={theirs}
        />
      </div>
    </Dialog>
  );
}
