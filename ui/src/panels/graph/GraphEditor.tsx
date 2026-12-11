import { type ReactNode, useId, useState } from "react";
import { Button } from "../../components/Button";
import { Checkbox } from "../../components/Checkbox";
import { Field, Input } from "../../components/Field";
import { Hint } from "../../components/Hint";
import type { GroupLevel } from "../../features/datasources/heldResults";
import { useI18n } from "../../i18n/i18n";
import { usePanelHost } from "../host";
import type { PanelEditorProps } from "../types";
import { ClickVariableOptions } from "../variableClick";
import { ActionsEditor } from "./ActionViews";
import { MAX_EXPAND_LIMIT } from "./adapter";
import { InfoCardOptions } from "./canvas/InfoCardOptions";
import { labelGroupId } from "./held/heldView";
import { levelTooLong, MAX_LEVEL_TEXT } from "./held/saved";
import { COMMUNITY_LIMIT } from "./metrics";
import {
  CLICK_ACTIONS,
  CLUSTER_MODES,
  COLOR_BY,
  COLOR_RANGES,
  COLOR_SCHEMES,
  ELK_DIRECTIONS,
  ELK_EDGE_ROUTINGS,
  ELK_LAYER_SPACING,
  ELK_NODE_SPACING,
  type GraphPanelOptions,
  HIERARCHY_LAYOUTS,
  LABEL_MODES,
  LABEL_TONES,
  MAX_GROUP_LEVELS,
  MAX_LABEL_TOP,
  MAX_NODE_LIMIT,
  MAX_OPEN_ON_LOAD,
  MAX_SIZE,
  MIN_SIZE,
  NODE_SHAPES,
  ownEntry,
  parseGraphOptions,
  SHOW_WHEN,
  withEntry,
} from "./options";
import { StyleSection } from "./style/StyleSection";
import { basisText } from "./style/usePanelStyle";
import "./graph.css";
import "../../features/dashboards/ui/shared.css";
import { Select } from "../../components/Select";
import { OptionField, OptionFilterContext, useOptionScope } from "../optionFilter";

/**
 * One line of text. It keeps what is typed (spaces included) and passes it on as it goes; with
 * `required`, an empty field keeps the last value instead.
 */
function TextOption({
  label,
  hint,
  value,
  required = false,
  onChange,
}: {
  label: string;
  hint?: string;
  value: string;
  required?: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const [text, setText] = useState(value);
  return (
    <OptionField label={label} value={value} className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      {hint === undefined ? null : (
        <p className="field__hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      <Input
        id={id}
        mono
        value={text}
        maxLength={100}
        aria-describedby={hint === undefined ? undefined : `${id}-hint`}
        onChange={(event) => {
          const next = event.currentTarget.value;
          setText(next);
          if (!required || next.trim() !== "") {
            onChange(next);
          }
        }}
      />
    </OptionField>
  );
}

/** A whole number field that keeps what is typed and stores it once it is in range. */
function NumberOption({
  label,
  hint,
  value,
  min = 1,
  max,
  onChange,
}: {
  label: string;
  hint: string;
  value: number;
  min?: number;
  max: number;
  onChange: (value: number) => void;
}) {
  const id = useId();
  const [text, setText] = useState(String(value));
  const parsed = Number(text);
  const valid = /^\d+$/.test(text.trim()) && parsed >= min && parsed <= max;
  return (
    <OptionField label={label} value={value} className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <p className="field__hint" id={`${id}-hint`}>
        {hint}
      </p>
      <Input
        id={id}
        inputMode="numeric"
        value={text}
        aria-invalid={valid ? undefined : true}
        aria-describedby={`${id}-hint`}
        onChange={(event) => {
          const next = event.currentTarget.value;
          setText(next);
          if (/^\d+$/.test(next.trim()) && Number(next) >= min && Number(next) <= max) {
            onChange(Number(next));
          }
        }}
      />
    </OptionField>
  );
}

/** A select of fixed choices, each with its catalog text. */
function ChoiceOption<T extends string>({
  label,
  hint,
  value,
  choices,
  text,
  onChange,
}: {
  label: string;
  hint?: string;
  value: T;
  choices: readonly T[];
  text: (choice: T) => string;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <OptionField label={label} value={value} className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      {hint === undefined ? null : (
        <p className="field__hint" id={`${id}-hint`}>
          {hint}
        </p>
      )}
      <Select
        id={id}
        value={value}
        aria-describedby={hint === undefined ? undefined : `${id}-hint`}
        onChange={(next) => onChange(next as T)}
      >
        {choices.map((choice) => (
          <option key={choice} value={choice}>
            {text(choice)}
          </option>
        ))}
      </Select>
    </OptionField>
  );
}

/** A number field that may stay empty (null), for the ends of a fixed color range. */
function OptionalNumber({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  const id = useId();
  const [text, setText] = useState(value === null ? "" : String(value));
  const valid = text.trim() === "" || Number.isFinite(Number(text));
  return (
    <OptionField label={label} value={value} className="field">
      <label className="field__label" htmlFor={id}>
        {label}
      </label>
      <Input
        id={id}
        inputMode="decimal"
        value={text}
        aria-invalid={valid ? undefined : true}
        onChange={(event) => {
          const next = event.currentTarget.value;
          setText(next);
          if (next.trim() === "") onChange(null);
          else if (Number.isFinite(Number(next))) onChange(Number(next));
        }}
      />
    </OptionField>
  );
}

/**
 * "Ebenen" (frame 15): up to three levels a held result is grouped by, from outside in; the first
 * by label or a property of all nodes, the next by a property, of one label's nodes if chosen.
 */
function LevelsOption({
  levels,
  labels,
  onChange,
}: {
  levels: readonly GroupLevel[];
  labels: readonly { label: string; keys?: readonly string[] }[];
  onChange: (levels: GroupLevel[]) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const shown: GroupLevel[] = levels.length === 0 ? [{ by: "label" }] : [...levels];
  const allKeys = [...new Set(labels.flatMap((l) => l.keys ?? []))].sort();
  const keysOf = (label: string | undefined) =>
    label === undefined ? allKeys : [...(labels.find((l) => l.label === label)?.keys ?? [])];
  // A key or label the server would refuse is not taken: the levels stay as they were and the
  // field says why, before saving fails.
  const [refused, setRefused] = useState(false);
  const apply = (next: GroupLevel[]) => {
    if (next.some(levelTooLong)) {
      setRefused(true);
      return;
    }
    setRefused(false);
    onChange(next);
  };
  const set = (at: number, level: GroupLevel) => apply(shown.map((l, i) => (i === at ? level : l)));
  const error =
    refused || shown.some(levelTooLong)
      ? t("graphCanvas.held.levels.tooLong", { max: MAX_LEVEL_TEXT })
      : undefined;
  const levelName = (level: GroupLevel): string =>
    level.by === "property"
      ? level.key
      : level.by === "community"
        ? t(`graphCanvas.held.level.${level.algorithm ?? "louvain"}`)
        : t("graphCanvas.held.level.component");
  const text = shown
    .map((level) =>
      level.by === "label"
        ? t("graphCanvas.held.level.label")
        : level.label === undefined
          ? levelName(level)
          : t("graphCanvas.held.levelFor", { key: levelName(level), label: level.label }),
    )
    .join(" › ");
  return (
    <OptionField label={t("graphCanvas.options.levels")} value={text}>
      <Field
        label={t("graphCanvas.options.levels")}
        hint={text}
        error={error}
        id={id}
        readOnlyValue
      >
        <ol className="graph-options__levels" aria-labelledby={`${id}-label`}>
          {shown.map((level, at) => {
            const scope = level.by === "property" ? level.label : undefined;
            const keys = keysOf(scope);
            const current = level.by === "property" ? level.key : "";
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: a level is its place
              <li key={at} className="graph-options__level">
                <Select
                  aria-label={t("graphCanvas.held.levels.by", { n: at + 1 })}
                  value={
                    level.by === "label"
                      ? "label"
                      : level.by === "property"
                        ? `p:${level.key}`
                        : "kept"
                  }
                  onChange={(value) => {
                    // A community or component level saved before stays as it is.
                    if (value === "kept") return;
                    set(
                      at,
                      value === "label"
                        ? { by: "label" }
                        : {
                            by: "property",
                            key: value.slice(2),
                            ...(scope === undefined ? {} : { label: scope }),
                          },
                    );
                  }}
                >
                  {at === 0 ? (
                    <option value="label">{t("graphCanvas.held.level.label")}</option>
                  ) : null}
                  {level.by === "community" || level.by === "component" ? (
                    <option value="kept">{levelName(level)}</option>
                  ) : null}
                  {[...new Set(current === "" ? keys : [current, ...keys])].map((key) => (
                    <option key={key} value={`p:${key}`}>
                      {key}
                    </option>
                  ))}
                </Select>
                {at === 0 || level.by !== "property" ? null : (
                  <Select
                    aria-label={t("graphCanvas.held.levels.only", { n: at + 1 })}
                    value={scope ?? ""}
                    onChange={(value) => {
                      const { label: _label, ...rest } = level;
                      set(at, value === "" ? rest : { ...rest, label: value });
                    }}
                  >
                    <option value="">{t("graphCanvas.held.levels.allNodes")}</option>
                    {labels.map(({ label }) => (
                      <option key={label} value={label}>
                        {label}
                      </option>
                    ))}
                  </Select>
                )}
                {at === 0 ? null : (
                  <Button
                    size="small"
                    variant="ghost"
                    onClick={() => apply(shown.filter((_, i) => i !== at))}
                  >
                    {t("graphCanvas.held.levels.remove", { n: at + 1 })}
                  </Button>
                )}
              </li>
            );
          })}
        </ol>
        <Button
          size="small"
          disabled={shown.length >= MAX_GROUP_LEVELS || allKeys.length === 0}
          onClick={() => {
            const key = allKeys[0];
            if (key !== undefined) apply([...shown, { by: "property", key }]);
          }}
        >
          {t("graphCanvas.held.levels.add")}
        </Button>
      </Field>
    </OptionField>
  );
}

/** "Offen beim Laden" (frame 15): the label groups a held result opens for everyone. */
function OpenOnLoadOption({
  value,
  labels,
  onChange,
}: {
  value: readonly string[];
  labels: readonly string[];
  onChange: (value: string[]) => void;
}) {
  const { t } = useI18n();
  const chosen = new Set(value);
  return (
    <OptionField label={t("graphCanvas.options.openOnLoad")} value={value.join(" ")}>
      <Field
        label={t("graphCanvas.options.openOnLoad")}
        hint={t("graphCanvas.options.openOnLoadHint", { max: MAX_OPEN_ON_LOAD })}
        readOnlyValue
      >
        <div className="graph-options__labels">
          {labels.map((label) => {
            const group = labelGroupId(label);
            return (
              <Checkbox
                key={label}
                label={label}
                checked={chosen.has(group)}
                disabled={!chosen.has(group) && value.length >= MAX_OPEN_ON_LOAD}
                onChange={(event) =>
                  onChange(
                    event.currentTarget.checked
                      ? [...value, group]
                      : value.filter((g) => g !== group),
                  )
                }
              />
            );
          })}
        </div>
      </Field>
    </OptionField>
  );
}

/** A group of options under a heading, as the panel editor board groups them. */
function Group({ title, children }: { title: string; children: ReactNode }) {
  // A title matching the options search shows the whole group.
  const { titleMatches, inner } = useOptionScope(title);
  if (inner.overrides) {
    return null;
  }
  return (
    <fieldset className="graph-options__group" data-option={titleMatches ? "" : undefined}>
      <legend className="graph-options__legend">{title}</legend>
      <OptionFilterContext value={inner}>{children}</OptionFilterContext>
    </fieldset>
  );
}

/**
 * Options of the network and hierarchy panels (Graph board, frame 4): nodes (name, color by
 * label, property, community or component, a color per label, size and its range), edges (width,
 * arrows, type labels), labels, the click on a node, the explorer, the hierarchy's layout
 * (Kalzit's own or ELK with its settings), limits and groups, time.
 */
export function GraphEditor({
  options,
  onChange,
  graphLabels = [],
  network,
}: PanelEditorProps<GraphPanelOptions> & { network: boolean }) {
  const { t, language } = useI18n();
  const host = usePanelHost();
  const explorerId = useId();
  const detailsId = useId();
  const variableId = useId();
  const number = new Intl.NumberFormat(language);
  const set = (patch: Partial<GraphPanelOptions>) =>
    onChange(parseGraphOptions({ ...options, ...patch }));
  const sizeMode =
    options.sizeBy === "degree" ? "degree" : options.sizeBy === "" ? "same" : "property";
  // Single- and multi-value variables: a selection of nodes sets the multi-value ones.
  const variables = [
    ...new Set([...(host.variables?.names ?? []), ...(host.variables?.multi ?? [])]),
  ];
  // Labels of the preview, and labels with a color or shape of their own that the preview lacks.
  const labels = [
    ...graphLabels,
    ...[...new Set([...Object.keys(options.labelColors), ...Object.keys(options.labelShapes)])]
      .filter((label) => !graphLabels.some((l) => l.label === label))
      .map((label) => ({ label, count: 0 })),
  ].filter((l) => l.label !== "");

  return (
    <>
      <Group title={t("graphCanvas.options.group.nodes")}>
        <TextOption
          label={t("graphCanvas.options.caption")}
          hint={t("graphCanvas.options.captionHint")}
          value={options.caption}
          onChange={(caption) => set({ caption })}
        />
        <ChoiceOption
          label={t("graphCanvas.options.colorBy")}
          hint={t("graphCanvas.options.colorByHint", { limit: number.format(COMMUNITY_LIMIT) })}
          value={options.colorBy}
          choices={COLOR_BY}
          text={(mode) => t(`graphCanvas.options.colorBy.${mode}`)}
          onChange={(colorBy) => set({ colorBy })}
        />
        {labels.length > 0 ? (
          <LabelStyles
            labels={labels}
            colors={options.colorBy === "label" ? options.labelColors : null}
            shapes={options.labelShapes}
            onColors={(labelColors) => set({ labelColors })}
            onShapes={(labelShapes) => set({ labelShapes })}
          />
        ) : null}
        {labels.length > 0 ? (
          <InfoCardOptions
            labels={labels.map((l) => l.label)}
            value={options.infoCard}
            onChange={(infoCard) => set({ infoCard })}
          />
        ) : null}
        {options.colorBy === "property" ? (
          <>
            <TextOption
              label={t("graphCanvas.options.colorProperty")}
              value={options.colorProperty}
              required
              onChange={(colorProperty) => set({ colorProperty })}
            />
            <ChoiceOption
              label={t("graphCanvas.options.colorScheme")}
              hint={t("graphCanvas.options.colorSchemeHint")}
              value={options.colorScheme}
              choices={COLOR_SCHEMES}
              text={(scheme) => t(`graphCanvas.options.colorScheme.${scheme}`)}
              onChange={(colorScheme) => set({ colorScheme })}
            />
            {options.colorScheme === "values" ? null : (
              <>
                <ChoiceOption
                  label={t("graphCanvas.options.colorRange")}
                  value={options.colorRange}
                  choices={COLOR_RANGES}
                  text={(range) => t(`graphCanvas.options.colorRange.${range}`)}
                  onChange={(colorRange) => set({ colorRange })}
                />
                {options.colorRange === "fixed" ? (
                  <div className="graph-options__pair">
                    <OptionalNumber
                      label={t("graphCanvas.options.colorMin")}
                      value={options.colorMin}
                      onChange={(colorMin) => set({ colorMin })}
                    />
                    <OptionalNumber
                      label={t("graphCanvas.options.colorMax")}
                      value={options.colorMax}
                      onChange={(colorMax) => set({ colorMax })}
                    />
                  </div>
                ) : null}
              </>
            )}
          </>
        ) : null}
        <ChoiceOption
          label={t("graphCanvas.options.sizeBy")}
          value={sizeMode}
          choices={["degree", "property", "same"] as const}
          text={(mode) => t(`graphCanvas.options.sizeBy.${mode}`)}
          onChange={(mode) =>
            set({ sizeBy: mode === "degree" ? "degree" : mode === "same" ? "" : "size" })
          }
        />
        {sizeMode === "property" ? (
          <TextOption
            label={t("graphCanvas.options.sizeProperty")}
            value={options.sizeBy}
            required
            onChange={(sizeBy) => set({ sizeBy })}
          />
        ) : null}
        <div className="graph-options__pair">
          <NumberOption
            label={t("graphCanvas.options.sizeMin")}
            hint={t("graphCanvas.options.sizeHint", {
              min: number.format(MIN_SIZE),
              max: number.format(MAX_SIZE),
            })}
            value={options.sizeMin}
            max={MAX_SIZE}
            onChange={(sizeMin) => set({ sizeMin: Math.max(MIN_SIZE, sizeMin) })}
          />
          <NumberOption
            label={t("graphCanvas.options.sizeMax")}
            hint={t("graphCanvas.options.sizeMaxHint")}
            value={options.sizeMax}
            max={MAX_SIZE}
            onChange={(sizeMax) => set({ sizeMax: Math.max(MIN_SIZE, sizeMax) })}
          />
        </div>
      </Group>
      <Group title={t("graphCanvas.options.group.edges")}>
        <TextOption
          label={t("graphCanvas.options.edgeWidthBy")}
          hint={t("graphCanvas.options.edgeWidthByHint")}
          value={options.edgeWidthBy}
          onChange={(edgeWidthBy) => set({ edgeWidthBy })}
        />
        <ChoiceOption
          label={t("graphCanvas.options.arrows")}
          value={options.arrows}
          choices={SHOW_WHEN}
          text={(when) => t(`graphCanvas.options.when.${when}`)}
          onChange={(arrows) => set({ arrows })}
        />
        <ChoiceOption
          label={t("graphCanvas.options.edgeLabels")}
          value={options.edgeLabels}
          choices={SHOW_WHEN}
          text={(when) => t(`graphCanvas.options.when.${when}`)}
          onChange={(edgeLabels) => set({ edgeLabels })}
        />
      </Group>
      <Group title={t("graphStyle.title")}>
        <StyleSection
          rules={options.style}
          onChange={(style) => set({ style })}
          basis={basisText(t, options)}
        />
      </Group>
      <Group title={t("graphCanvas.options.group.labels")}>
        <ChoiceOption
          label={t("graphCanvas.options.labels")}
          value={options.labels}
          choices={LABEL_MODES}
          text={(mode) => t(`graphCanvas.options.labels.${mode}`)}
          onChange={(labels) => set({ labels })}
        />
        {options.labels === "zoom" ? (
          <NumberOption
            label={t("graphCanvas.options.labelTop")}
            hint={t("graphCanvas.options.labelTopHint", { max: number.format(MAX_LABEL_TOP) })}
            value={options.labelTop}
            min={0}
            max={MAX_LABEL_TOP}
            onChange={(labelTop) => set({ labelTop })}
          />
        ) : null}
      </Group>
      <Group title={t("graphCanvas.options.group.click")}>
        <ChoiceOption
          label={t("graphCanvas.options.clickAction")}
          hint={t("graphCanvas.options.clickActionHint")}
          value={options.clickAction}
          choices={CLICK_ACTIONS}
          text={(action) => t(`graphCanvas.options.clickAction.${action}`)}
          onChange={(clickAction) => set({ clickAction })}
        />
        <VariableOptions
          id={variableId}
          names={variables}
          options={options}
          onChange={(patch) => set(patch)}
        />
        {options.clickAction === "details" ? null : (
          <OptionField label={t("graphCanvas.options.clickDetails")} value={options.clickDetails}>
            <Checkbox
              id={detailsId}
              label={t("graphCanvas.options.clickDetails")}
              checked={options.clickDetails}
              onChange={(event) => set({ clickDetails: event.currentTarget.checked })}
            />
          </OptionField>
        )}
      </Group>
      <Group title={t("graphCanvas.options.group.explorer")}>
        <OptionField label={t("graphCanvas.options.explorer")} value={options.explorer}>
          <Checkbox
            id={explorerId}
            label={t("graphCanvas.options.explorer")}
            checked={options.explorer}
            onChange={(event) => set({ explorer: event.currentTarget.checked })}
          />
        </OptionField>
        <NumberOption
          label={t("graphCanvas.options.expandLimit")}
          hint={t("graphCanvas.options.expandLimitHint", { max: number.format(MAX_EXPAND_LIMIT) })}
          value={options.expandLimit}
          max={MAX_EXPAND_LIMIT}
          onChange={(expandLimit) => set({ expandLimit })}
        />
      </Group>
      {network ? null : (
        <Group title={t("graphCanvas.options.group.layout")}>
          <ChoiceOption
            label={t("graphCanvas.options.hierarchyLayout")}
            hint={t("graphCanvas.options.hierarchyLayoutHint")}
            value={options.hierarchyLayout}
            choices={HIERARCHY_LAYOUTS}
            text={(layout) => t(`graphCanvas.options.hierarchyLayout.${layout}`)}
            onChange={(hierarchyLayout) => set({ hierarchyLayout })}
          />
          {options.hierarchyLayout === "elk" ? (
            <>
              <ChoiceOption
                label={t("graphCanvas.options.elkDirection")}
                value={options.elkDirection}
                choices={ELK_DIRECTIONS}
                text={(direction) => t(`graphCanvas.options.elkDirection.${direction}`)}
                onChange={(elkDirection) => set({ elkDirection })}
              />
              <div className="graph-options__pair">
                <NumberOption
                  label={t("graphCanvas.options.elkNodeSpacing")}
                  hint={t("graphCanvas.options.elkSpacingHint", {
                    min: number.format(ELK_NODE_SPACING.min),
                    max: number.format(ELK_NODE_SPACING.max),
                  })}
                  value={options.elkNodeSpacing}
                  min={ELK_NODE_SPACING.min}
                  max={ELK_NODE_SPACING.max}
                  onChange={(elkNodeSpacing) => set({ elkNodeSpacing })}
                />
                <NumberOption
                  label={t("graphCanvas.options.elkLayerSpacing")}
                  hint={t("graphCanvas.options.elkSpacingHint", {
                    min: number.format(ELK_LAYER_SPACING.min),
                    max: number.format(ELK_LAYER_SPACING.max),
                  })}
                  value={options.elkLayerSpacing}
                  min={ELK_LAYER_SPACING.min}
                  max={ELK_LAYER_SPACING.max}
                  onChange={(elkLayerSpacing) => set({ elkLayerSpacing })}
                />
              </div>
              <ChoiceOption
                label={t("graphCanvas.options.elkEdgeRouting")}
                hint={t("graphCanvas.options.elkEdgeRoutingHint")}
                value={options.elkEdgeRouting}
                choices={ELK_EDGE_ROUTINGS}
                text={(routing) => t(`graphCanvas.options.elkEdgeRouting.${routing}`)}
                onChange={(elkEdgeRouting) => set({ elkEdgeRouting })}
              />
            </>
          ) : null}
        </Group>
      )}
      <Group
        title={t(network ? "graphCanvas.options.group.large" : "graphCanvas.options.group.limits")}
      >
        {network ? (
          <ChoiceOption
            label={t("graphCanvas.options.cluster")}
            hint={t("graphCanvas.options.clusterHint")}
            value={options.cluster}
            choices={CLUSTER_MODES}
            text={(mode) => t(`graphCanvas.options.cluster.${mode}`)}
            onChange={(cluster) => set({ cluster })}
          />
        ) : null}
        {network ? (
          <LevelsOption
            levels={options.groupLevels}
            labels={labels}
            onChange={(groupLevels) => set({ groupLevels })}
          />
        ) : null}
        {network && labels.length > 0 ? (
          <OpenOnLoadOption
            value={options.openOnLoad}
            labels={labels.map((l) => l.label)}
            onChange={(openOnLoad) => set({ openOnLoad })}
          />
        ) : null}
        <NumberOption
          label={t("graphCanvas.options.nodeLimit")}
          hint={t("graphCanvas.options.nodeLimitHint", { max: number.format(MAX_NODE_LIMIT) })}
          value={options.nodeLimit}
          max={MAX_NODE_LIMIT}
          onChange={(nodeLimit) => set({ nodeLimit })}
        />
        {network ? (
          <OptionField label={t("graphCanvas.options.bundleEdges")} value={options.bundleEdges}>
            <Checkbox
              label={t("graphCanvas.options.bundleEdges")}
              description={t("graphCanvas.options.bundleEdgesHint")}
              checked={options.bundleEdges}
              onChange={(event) => set({ bundleEdges: event.currentTarget.checked })}
            />
          </OptionField>
        ) : null}
      </Group>
      <Group title={t("graphCanvas.options.group.time")}>
        <TextOption
          label={t("graphCanvas.options.timeProperty")}
          hint={t("graphCanvas.options.timePropertyHint")}
          value={options.timeProperty}
          onChange={(timeProperty) => set({ timeProperty })}
        />
      </Group>
      <Group title={t("graphCanvas.actions.title")}>
        <ActionsEditor
          actions={options.actions}
          labels={labels.map((l) => l.label)}
          variables={variables}
          onChange={(actions) => set({ actions })}
        />
      </Group>
    </>
  );
}

/**
 * A palette color (where nodes are colored by label) and a shape per label; "automatic" keeps
 * the order of the labels, for both.
 */
function LabelStyles({
  labels,
  colors,
  shapes,
  onColors,
  onShapes,
}: {
  labels: readonly { label: string; count: number }[];
  /** null: nodes are colored by something else, and the labels choose only their shape. */
  colors: GraphPanelOptions["labelColors"] | null;
  shapes: GraphPanelOptions["labelShapes"];
  onColors: (colors: GraphPanelOptions["labelColors"]) => void;
  onShapes: (shapes: GraphPanelOptions["labelShapes"]) => void;
}) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  return (
    <fieldset className="graph-options__labels">
      <legend className="field__label">
        {colors === null
          ? t("graphCanvas.options.labelShapes")
          : t("graphCanvas.options.labelStyles")}
      </legend>
      {colors === null ? null : <Hint>{t("graphCanvas.options.labelColorsHint")}</Hint>}
      <Hint>{t("graphCanvas.options.labelShapesHint")}</Hint>
      {labels.map(({ label, count }) => (
        <div
          key={label}
          className={`graph-options__label-row${colors === null ? "" : " graph-options__label-row--both"}`}
        >
          <span className="graph-options__label-name">
            {label}
            {count > 0 ? (
              <span className="graph-options__label-count"> {number.format(count)}</span>
            ) : null}
          </span>
          {colors === null ? null : (
            <Select
              aria-label={t("graphCanvas.options.labelColorFor", { name: label })}
              value={ownEntry(colors, label) ?? ""}
              onChange={(next) => {
                const tone = LABEL_TONES.find((x) => x === next);
                onColors(withEntry(colors, label, tone));
              }}
            >
              <option value="">{t("graphCanvas.options.labelColorAuto")}</option>
              {LABEL_TONES.map((tone, n) => (
                <option key={tone} value={tone}>
                  {t("graphCanvas.options.labelColor", { number: number.format(n + 1) })}
                </option>
              ))}
            </Select>
          )}
          <Select
            aria-label={t("graphCanvas.options.labelShapeFor", { name: label })}
            value={ownEntry(shapes, label) ?? ""}
            onChange={(next) => {
              const shape = NODE_SHAPES.find((x) => x === next);
              onShapes(withEntry(shapes, label, shape));
            }}
          >
            <option value="">{t("graphCanvas.options.labelShapeAuto")}</option>
            {NODE_SHAPES.map((shape) => (
              <option key={shape} value={shape}>
                {t(`graph.shape.${shape}`)}
              </option>
            ))}
          </Select>
        </div>
      ))}
    </fieldset>
  );
}

/** Which dashboard variable a click on a node sets, and to which of its properties. */
export function VariableOptions({
  id,
  names,
  options,
  onChange,
}: {
  id: string;
  names: readonly string[];
  options: { variable: string; variableProperty: string };
  onChange: (patch: { variable?: string; variableProperty?: string }) => void;
}) {
  const { t } = useI18n();
  return (
    <ClickVariableOptions
      id={id}
      names={names}
      variable={options.variable}
      source={options.variableProperty}
      texts={{
        trigger: t("graphCanvas.options.variable"),
        hint: t("graphCanvas.options.variableHint"),
        none: t("graphCanvas.options.variableNone"),
        off: t("graphCanvas.options.variableOff"),
        source: t("graphCanvas.options.variableProperty"),
        sourceHint: t("graphCanvas.options.variablePropertyHint"),
      }}
      onChange={(patch) =>
        onChange(
          patch.source === undefined
            ? { variable: patch.variable ?? "" }
            : { variableProperty: patch.source },
        )
      }
    />
  );
}
