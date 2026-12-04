import { useId, useState } from "react";
import { isRecord } from "../../api/client";
import { TextField } from "../../components/TextField";
import { useI18n } from "../../i18n/i18n";
import { isCompleteLink, parseDataLinks } from "../../panels/dataLinks";
import { actionProblem, parseActions } from "../../panels/graph/actions";
import { interplayIncomplete } from "../../panels/interplay/model";
import { isAllowedUrl } from "./links";
import type { PanelLink, PanelModel, PanelRepeat, RowModel, VariableModel } from "./model";
import { isTimeFrom, isTimeShift } from "./panelTime";
import { queryOptionsProblem } from "./queryLimits";
import "./dashboards.css";
import "./dashboardTools.css";
import "./ui/shared.css";
import { Select } from "../../components/Select";
import { OptionField } from "../../panels/optionFilter";

/** The groups of the panel's own options, for showing some of them in one place. */
export type PanelExtrasPart = "library" | "row" | "repeat" | "time" | "links";
const ALL_PARTS: readonly PanelExtrasPart[] = ["library", "row", "repeat", "time", "links"];

interface PanelExtrasProps {
  panel: PanelModel;
  /** Which groups to show; all by default (the panel editor). */
  parts?: readonly PanelExtrasPart[];
  /** Without the frame and legend, inside a section that names them (the inspector). */
  bare?: boolean;
  onChange: (change: (panel: PanelModel) => PanelModel) => void;
  rows: readonly RowModel[];
  variables: readonly VariableModel[];
  /** The library panel this one shows, by name; absent for a panel of its own. */
  libraryName?: string | undefined;
  /** Turns the panel into a library panel (asks for a name and folder). */
  onMakeLibrary?: (() => void) | undefined;
}

/** What is wrong with the panel's own settings, or null: the editor keeps Apply until fixed. */
export function panelExtrasProblem(panel: PanelModel): string | null {
  if (panel.timeFrom !== undefined && !isTimeFrom(panel.timeFrom)) return "timeFrom";
  if (panel.timeShift !== undefined && !isTimeShift(panel.timeShift)) return "timeShift";
  const query = queryOptionsProblem(panel);
  if (query !== null) return query;
  if ((panel.links ?? []).some((l) => l.title.trim() === "" || !isAllowedUrl(l.url)))
    return "links";
  // Data links of document and graph panels: one still being typed would fail the whole save.
  const dataLinks = isRecord(panel.options) ? panel.options.dataLinks : undefined;
  if (parseDataLinks(dataLinks, Number.POSITIVE_INFINITY).some((l) => !isCompleteLink(l)))
    return "dataLinks";
  // Actions of graph panels and the interplay's entries, the same way.
  if (
    isRecord(panel.options) &&
    Array.isArray(panel.options.actions) &&
    parseActions(panel.options).some((a) => actionProblem(a) !== null)
  )
    return "actions";
  if (panel.interplay !== undefined && interplayIncomplete(panel.interplay)) return "interplay";
  return null;
}

function without<K extends keyof PanelModel>(
  panel: PanelModel,
  key: K,
  value: PanelModel[K] | undefined,
) {
  const next = { ...panel };
  if (value === undefined || value === "" || (Array.isArray(value) && value.length === 0)) {
    delete next[key];
  } else {
    next[key] = value;
  }
  return next;
}

/**
 * The panel's place and own options in the panel editor: its row, a repeat, a time range or shift
 * of its own, data links and its library panel.
 */
export function PanelExtras({
  panel,
  parts = ALL_PARTS,
  bare = false,
  onChange,
  rows,
  variables,
  libraryName,
  onMakeLibrary,
}: PanelExtrasProps) {
  const { t } = useI18n();
  const id = useId();
  const [linkKeys, setLinkKeys] = useState(() =>
    (panel.links ?? []).map(() => crypto.randomUUID()),
  );
  const multi = variables.filter((v) => v.multi === true);
  const links = panel.links ?? [];
  const inRepeatedRow = rows.some((r) => r.id === panel.rowId && r.repeat !== undefined);
  const setLinks = (next: PanelLink[]) => onChange((p) => without(p, "links", next));
  const shows = (part: PanelExtrasPart) => parts.includes(part);

  const content = (
    <>
      {!shows("library") ? null : libraryName === undefined ? (
        onMakeLibrary === undefined ? null : (
          <OptionField label={t("libraryPanels.make")} value={null}>
            <button type="button" className="button button--secondary" onClick={onMakeLibrary}>
              {t("libraryPanels.make")}
            </button>
          </OptionField>
        )
      ) : (
        <OptionField
          label={t("libraryPanels.unlink")}
          value={libraryName}
          className="panel-extras__library"
        >
          <p className="field__hint">{t("libraryPanels.linkedHint", { name: libraryName })}</p>
          <button
            type="button"
            className="button button--secondary"
            onClick={() => onChange((p) => without(p, "libraryPanelId", undefined))}
          >
            {t("libraryPanels.unlink")}
          </button>
        </OptionField>
      )}
      {rows.length === 0 || !shows("row") ? null : (
        <OptionField label={t("dashboardTools.panel.row")} value={panel.rowId} className="field">
          <label className="field__label" htmlFor={`${id}-row`}>
            {t("dashboardTools.panel.row")}
          </label>
          <Select
            id={`${id}-row`}
            value={panel.rowId ?? ""}
            onChange={(next) => {
              const rowId = next;
              onChange((p) => without(p, "rowId", rowId === "" ? undefined : rowId));
            }}
          >
            <option value="">{t("dashboardTools.panel.noRow")}</option>
            {rows.map((row) => (
              <option key={row.id} value={row.id}>
                {row.title === "" ? t("dashboardTools.rows.untitled") : row.title}
              </option>
            ))}
          </Select>
        </OptionField>
      )}
      {!shows("repeat") ? null : (
        <OptionField
          label={t("dashboardTools.repeat.variable")}
          value={panel.repeat?.variable}
          className="field"
        >
          <label className="field__label" htmlFor={`${id}-repeat`}>
            {t("dashboardTools.repeat.variable")}
          </label>
          <p className="field__hint" id={`${id}-repeat-hint`}>
            {inRepeatedRow ? t("dashboardTools.repeat.inRow") : t("dashboardTools.repeat.hint")}
          </p>
          <Select
            id={`${id}-repeat`}
            aria-describedby={`${id}-repeat-hint`}
            value={panel.repeat?.variable ?? ""}
            disabled={inRepeatedRow}
            onChange={(next) => {
              const variable = next;
              onChange((p) =>
                without(
                  p,
                  "repeat",
                  variable === "" ? undefined : { direction: "horizontal", ...p.repeat, variable },
                ),
              );
            }}
          >
            <option value="">{t("dashboardTools.repeat.none")}</option>
            {multi.map((v) => (
              <option key={v.name} value={v.name}>
                {v.label ?? v.name}
              </option>
            ))}
          </Select>
        </OptionField>
      )}
      {panel.repeat === undefined || !shows("repeat") ? null : (
        <div className="panel-extras__pair">
          <OptionField
            label={t("dashboardTools.repeat.direction")}
            value={panel.repeat.direction}
            className="field"
          >
            <label className="field__label" htmlFor={`${id}-direction`}>
              {t("dashboardTools.repeat.direction")}
            </label>
            <Select
              id={`${id}-direction`}
              value={panel.repeat.direction}
              onChange={(next) => {
                const direction = next as PanelRepeat["direction"];
                onChange((p) =>
                  p.repeat === undefined ? p : { ...p, repeat: { ...p.repeat, direction } },
                );
              }}
            >
              <option value="horizontal">{t("dashboardTools.repeat.horizontal")}</option>
              <option value="vertical">{t("dashboardTools.repeat.vertical")}</option>
            </Select>
          </OptionField>
          {panel.repeat.direction === "horizontal" ? (
            <OptionField
              label={t("dashboardTools.repeat.perRow")}
              value={panel.repeat.maxPerRow}
              className="field"
            >
              <label className="field__label" htmlFor={`${id}-per-row`}>
                {t("dashboardTools.repeat.perRow")}
              </label>
              <Select
                id={`${id}-per-row`}
                value={panel.repeat.maxPerRow ?? 0}
                onChange={(next) => {
                  const n = Number(next);
                  onChange((p) => {
                    if (p.repeat === undefined) return p;
                    const { maxPerRow: _old, ...rest } = p.repeat;
                    return { ...p, repeat: n === 0 ? rest : { ...rest, maxPerRow: n } };
                  });
                }}
              >
                <option value={0}>{t("dashboardTools.repeat.perRowAll")}</option>
                {[1, 2, 3, 4, 6, 8, 12].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            </OptionField>
          ) : null}
        </div>
      )}
      {!shows("time") ? null : (
        <div className="panel-extras__pair">
          <OptionField label={t("dashboardTools.time.from")} value={panel.timeFrom}>
            <TextField
              label={t("dashboardTools.time.from")}
              hint={t("dashboardTools.time.fromHint")}
              value={panel.timeFrom ?? ""}
              onValueChange={(text) => onChange((p) => without(p, "timeFrom", text.trim()))}
              error={
                panel.timeFrom !== undefined && !isTimeFrom(panel.timeFrom)
                  ? t("dashboardTools.time.fromInvalid")
                  : undefined
              }
              mono
              autoComplete="off"
            />
          </OptionField>
          <OptionField label={t("dashboardTools.time.shift")} value={panel.timeShift}>
            <TextField
              label={t("dashboardTools.time.shift")}
              hint={t("dashboardTools.time.shiftHint")}
              value={panel.timeShift ?? ""}
              onValueChange={(text) => onChange((p) => without(p, "timeShift", text.trim()))}
              error={
                panel.timeShift !== undefined && !isTimeShift(panel.timeShift)
                  ? t("dashboardTools.time.shiftInvalid")
                  : undefined
              }
              mono
              autoComplete="off"
            />
          </OptionField>
        </div>
      )}
      {!shows("links") ? null : (
        <OptionField
          label={t("dashboardTools.dataLinks.title")}
          value={panel.links}
          className="panel-extras__links"
        >
          <p className="field__label">{t("dashboardTools.dataLinks.title")}</p>
          <p className="field__hint">{t("dashboardTools.dataLinks.hint")}</p>
          {links.map((link, index) => (
            <div key={linkKeys[index]} className="settings__item">
              <TextField
                label={t("dashboardTools.links.linkTitle")}
                value={link.title}
                onValueChange={(title) =>
                  setLinks(links.map((l, i) => (i === index ? { ...l, title } : l)))
                }
                error={
                  link.title.trim() === "" ? t("dashboardTools.links.titleRequired") : undefined
                }
                autoComplete="off"
              />
              <TextField
                label={t("dashboardTools.links.url")}
                value={link.url}
                onValueChange={(url) =>
                  setLinks(links.map((l, i) => (i === index ? { ...l, url } : l)))
                }
                error={isAllowedUrl(link.url) ? undefined : t("dashboardTools.links.urlInvalid")}
                mono
                autoComplete="off"
              />
              <button
                type="button"
                className="button button--ghost"
                onClick={() => {
                  setLinks(links.filter((_, i) => i !== index));
                  setLinkKeys((keys) => keys.filter((_, i) => i !== index));
                }}
              >
                {t("dashboardTools.links.remove", {
                  title: link.title === "" ? t("dashboardTools.links.untitled") : link.title,
                })}
              </button>
            </div>
          ))}
          <button
            type="button"
            className="button button--secondary"
            onClick={() => {
              setLinks([...links, { title: "", url: "https://" }]);
              setLinkKeys((keys) => [...keys, crypto.randomUUID()]);
            }}
          >
            {t("dashboardTools.dataLinks.add")}
          </button>
        </OptionField>
      )}
    </>
  );
  if (bare) {
    return <div className="panel-extras panel-extras--bare">{content}</div>;
  }
  return (
    <fieldset className="panel-editor__options panel-extras">
      {/* The panel editor's option group around it already shows a heading for these. */}
      <legend className="visually-hidden">{t("dashboards.editor.group.extras")}</legend>
      {content}
    </fieldset>
  );
}
