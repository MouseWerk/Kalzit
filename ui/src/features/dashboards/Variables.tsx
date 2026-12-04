import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { ApiError, isApiError } from "../../api/client";
import type { QueryResponse, TimeRange } from "../../api/generated/shapes";
import { BUSY_RETRY } from "../../api/retry";
import { valueAt } from "../../documents/paths";
import { useI18n } from "../../i18n/i18n";
import { variableText } from "../../panels/variableClick";
import { useSourceKinds } from "../datasources/useSourceKinds";
import { AdhocFilters } from "./AdhocFilters";
import { decodeFilters, MAX_FILTERS, operatorsFor } from "./adhoc";
import { fetchVariableOptions, previewVariableOptions, type VariableOption } from "./api";
import {
  ALL_VALUE,
  allWithoutQuery,
  anyAll,
  cleanVariable,
  currentValue,
  currentValues,
  type DashboardModel,
  filterTexts,
  isAll,
  type LoadedOptions,
  MAX_ALL_VALUES,
  optionChoices,
  storedQueryVariables,
  type ValuesFrom,
  type VariableModel,
  type VariableValue,
  type VariableValues,
  valueList,
  valueText,
} from "./model";
import type { TextRange } from "./timeRange";
import { errorMessage } from "./ui/errors";
import { VariableMultiSelect } from "./VariableMultiSelect";
import "./dashboards.css";
import "./dashboardTools.css";
import { Select } from "../../components/Select";

/**
 * The value each variable starts with: its stored current value, else "All" where it offers it,
 * else the first fixed value (or every one, for a variable that starts with all picked).
 */
export function initialVariables(variables: readonly VariableModel[]): VariableValues {
  return Object.fromEntries(
    variables.map((v) => {
      if (v.type === "adhoc") return [v.name, filterTexts(v)];
      if (v.type === "switch") return [v.name, currentValue(v) ?? v.offValue ?? ""];
      const choices = optionChoices(v).map((c) => c.value);
      const first = choices[0];
      if (v.includeAll === true && currentValues(v).length === 0) {
        return [v.name, v.multi === true ? [ALL_VALUE] : ALL_VALUE];
      }
      if (v.multi === true) {
        const stored = currentValues(v);
        const start = v.allByDefault === true ? choices : first === undefined ? [] : [first];
        return [v.name, stored.length > 0 ? stored : start];
      }
      return [v.name, currentValue(v) ?? first ?? ""];
    }),
  );
}

/**
 * Whether the values someone picked (`picked`, by name) differ from those the dashboard opens
 * with. Values the bar chose on its own (a query variable's first option) or an address brought
 * do not count, nor do constants: their value is the dashboard's own and nobody picks it.
 */
export function valuesDifferFromDefaults(
  variables: readonly VariableModel[],
  values: VariableValues,
  picked: ReadonlySet<string>,
): boolean {
  const start = initialVariables(variables);
  return variables.some(
    (v) =>
      v.type !== "constant" &&
      picked.has(v.name) &&
      values[v.name] !== undefined &&
      valueList(values[v.name]).join("\u0000") !== valueList(start[v.name]).join("\u0000"),
  );
}

/**
 * The dashboard with the values on screen as the ones it opens with (`values`) and the range on
 * screen as its default (`range`); left out, the stored defaults stay.
 */
export function withDefaults(
  model: DashboardModel,
  keep: { range?: TextRange | undefined; values?: VariableValues | undefined },
): DashboardModel {
  const next: DashboardModel = { ...model };
  if (keep.range !== undefined) {
    next.timeRange = { from: keep.range.from, to: keep.range.to };
  }
  const values = keep.values;
  if (values !== undefined) {
    next.variables = model.variables.map((v) => {
      const value = values[v.name];
      if (v.type === "constant" || value === undefined) {
        return v;
      }
      const list = valueList(value);
      const out: VariableModel = { ...v };
      if (v.type === "adhoc") {
        // Filters are stored as `{ key, operator, value }` objects.
        const filters = decodeFilters(list);
        if (filters.length === 0) delete out.current;
        else out.current = filters;
      } else if (list.length === 0) {
        delete out.current;
      } else {
        out.current = v.multi === true ? list : list[0];
      }
      return out;
    });
  }
  return next;
}

interface VariablesBarProps {
  orgId: string;
  dashboardId: string;
  variables: readonly VariableModel[];
  values: VariableValues;
  /** The range as stored text; options are read again only when it changes, not as time moves. */
  textRange: TextRange;
  /** The resolved range of the last run, sent with the request. */
  range: TimeRange;
  /** Bumped by "Refresh", which reads the options again too. */
  run: number;
  /**
   * The saved variables, in edit mode. A new or changed query variable runs through the free
   * query route; the options route only knows the saved dashboard.
   */
  stored?: readonly VariableModel[] | undefined;
  /** `auto`: the bar chose the value itself (a query variable's first option), nobody picked it. */
  onChange: (name: string, value: VariableValue, auto?: boolean) => void;
  /**
   * A query variable's options loaded: the values "All" stands for (`sentValues`), or the error
   * of its options query while it has none (`heldVariables`).
   */
  onOptions?: ((name: string, loaded: LoadedOptions) => void) | undefined;
}

/** Names a query mentions as $name, ${name} or ${name:format}. */
export function referencedNames(query: unknown): Set<string> {
  const text = JSON.stringify(query ?? null);
  return new Set([...text.matchAll(/\$\{?([A-Za-z_]\w*)/g)].map((m) => m[1] ?? ""));
}

/** The most options a query variable offers, as on the server (`MAX_OPTIONS`). */
export const MAX_VARIABLE_OPTIONS = 10_000;

/**
 * The options of a query variable's result, as the server reads them (`options_from`): a frame's
 * first field as values and its second (if any) as labels; a graph or documents result only
 * through `valuesFrom`, the explicit projection. Another shape gives no options. Distinct by
 * value, at most `MAX_VARIABLE_OPTIONS`; `truncated` when that cap or a limit of the result cut
 * the list.
 */
export function optionsFromResponse(
  response: QueryResponse,
  valuesFrom?: ValuesFrom,
): { options: VariableOption[]; truncated: boolean } {
  const outcome = Object.values(response.results)[0];
  if (outcome === undefined) {
    return { options: [], truncated: false };
  }
  if ("error" in outcome) {
    throw new ApiError(outcome.error.code, 200, outcome.error.message);
  }
  const seen = new Set<string>();
  const options: VariableOption[] = [];
  let truncated = false;
  const add = (value: string | null, label: string | null) => {
    if (value === null || seen.has(value)) {
      return;
    }
    if (options.length === MAX_VARIABLE_OPTIONS) {
      truncated = true;
      return;
    }
    seen.add(value);
    options.push({ value, label: label ?? value });
  };
  const result = outcome.result;
  if (result.shape === "frame") {
    truncated = result.frame.meta?.rowsTruncated === true;
  } else if (result.shape === "graph") {
    truncated = result.graph.truncated !== undefined;
  } else if (result.shape === "trace") {
    truncated = result.trace.truncated !== undefined;
  } else {
    truncated =
      result.documents.truncated !== undefined || result.documents.nextCursor !== undefined;
  }
  if (result.shape === "frame" && valuesFrom === undefined) {
    const [values, labels] = result.frame.fields;
    (values?.values ?? []).forEach((raw, row) => {
      if (raw !== null && raw !== undefined) {
        const label = labels?.values[row];
        add(String(raw), label === null || label === undefined ? null : String(label));
      }
    });
  } else if (
    result.shape === "graph" &&
    valuesFrom !== undefined &&
    valuesFrom.from !== "documents"
  ) {
    const { label: wanted, value: key, text } = valuesFrom;
    const elements =
      valuesFrom.from === "nodes"
        ? result.graph.nodes
            .filter((n) => !wanted || n.labels.includes(wanted))
            .map((n) => ({ id: n.id, properties: n.properties }))
        : result.graph.edges
            .filter((e) => !wanted || e.type === wanted)
            .map((e) => ({ id: e.id, properties: e.properties }));
    for (const element of elements) {
      add(
        key ? variableText(element.properties[key]) : element.id,
        text ? variableText(element.properties[text]) : null,
      );
    }
  } else if (result.shape === "documents" && valuesFrom?.from === "documents") {
    const path = valuesFrom.value ?? "";
    for (const document of result.documents.documents) {
      const label = valuesFrom.text ? variableText(valueAt(document, valuesFrom.text)) : null;
      const value = valueAt(document, path);
      for (const item of Array.isArray(value) ? value : [value]) {
        add(variableText(item), label);
      }
    }
  }
  return { options, truncated };
}

/** One control per dashboard variable, above the panels. */
export function VariablesBar({
  orgId,
  dashboardId,
  variables,
  values,
  textRange,
  range,
  run,
  stored,
  onChange,
  onOptions,
}: VariablesBarProps) {
  const { t } = useI18n();
  const kindOf = useSourceKinds(orgId);
  if (variables.length === 0) {
    return null;
  }
  // The server takes at most 20 filters over all ad hoc variables together.
  const filterCount = variables
    .filter((v) => v.type === "adhoc")
    .reduce((sum, v) => sum + valueList(values[v.name]).length, 0);
  return (
    <section className="variables" aria-label={t("dashboards.variables.label")}>
      {variables
        // A constant has one fixed value; there is nothing to choose. A hidden variable still
        // applies its value, it is only left out of the bar.
        .filter((variable) => variable.type !== "constant" && variable.hide !== "variable")
        .map((variable) =>
          variable.type === "adhoc" ? (
            <AdhocFilters
              key={variable.name}
              label={variable.label ?? variable.name}
              hideLabel={variable.hide === "label"}
              value={valueList(values[variable.name])}
              operators={operatorsFor(
                variable.datasourceId === undefined ? undefined : kindOf(variable.datasourceId),
              )}
              room={MAX_FILTERS - filterCount}
              onChange={(next) => onChange(variable.name, next)}
            />
          ) : variable.type === "switch" ? (
            <SwitchControl
              key={variable.name}
              variable={variable}
              value={valueText(values[variable.name])}
              onChange={(next) => onChange(variable.name, next)}
            />
          ) : (
            <VariableControl
              key={variable.name}
              orgId={orgId}
              dashboardId={dashboardId}
              variable={variable}
              value={values[variable.name] ?? ""}
              values={values}
              textRange={textRange}
              range={range}
              run={run}
              saved={stored ?? variables}
              defined={variables}
              draft={
                stored !== undefined &&
                JSON.stringify(stored.find((s) => s.name === variable.name)) !==
                  JSON.stringify(variable)
              }
              onChange={(value, auto) => onChange(variable.name, value, auto)}
              onOptions={onOptions}
            />
          ),
        )}
    </section>
  );
}

/** A label hidden by the variable's `hide` stays for screen readers. */
function labelClass(variable: VariableModel): string {
  return variable.hide === "label" ? "variables__label visually-hidden" : "variables__label";
}

/** A switch variable: on sends its `onValue`, off its `offValue`. */
function SwitchControl({
  variable,
  value,
  onChange,
}: {
  variable: VariableModel;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const on = value === variable.onValue;
  return (
    <div className="variables__item variables__switch">
      <label className={labelClass(variable)} htmlFor={id}>
        {variable.label ?? variable.name}
      </label>
      <input
        id={id}
        type="checkbox"
        role="switch"
        className="settings-switch"
        checked={on}
        aria-checked={on}
        onChange={(event) =>
          onChange((event.currentTarget.checked ? variable.onValue : variable.offValue) ?? "")
        }
      />
    </div>
  );
}

function VariableControl({
  orgId,
  dashboardId,
  variable,
  value,
  values,
  textRange,
  range,
  run,
  draft,
  saved,
  defined,
  onChange,
  onOptions,
}: {
  orgId: string;
  dashboardId: string;
  variable: VariableModel;
  value: VariableValue;
  values: VariableValues;
  textRange: TextRange;
  range: TimeRange;
  run: number;
  draft: boolean;
  saved: readonly VariableModel[];
  /** The variables as they are now (in edit mode, with unsaved changes). */
  defined: readonly VariableModel[];
  onChange: (value: VariableValue, auto?: boolean) => void;
  onOptions?: ((name: string, loaded: LoadedOptions) => void) | undefined;
}) {
  const { t } = useI18n();
  const id = useId();
  const [text, setText] = useState(valueText(value));
  // A value set from elsewhere (a panel click setting the variable) replaces the typed text.
  const [shown, setShown] = useState(valueText(value));
  if (shown !== valueText(value)) {
    setShown(valueText(value));
    setText(valueText(value));
  }
  // Only the variables this query mentions feed it; changing any other one asks nothing.
  const mentioned = referencedNames(variable.query);
  const mentionedValues = Object.fromEntries(
    Object.entries(values).filter(([name]) => name !== variable.name && mentioned.has(name)),
  );
  // The options route takes only saved, non-constant variables and fills in another one at
  // "All" itself; the preview of an unsaved variable gets "All" resolved as far as the browser
  // can, and the saved dashboard fills in the rest.
  const draftInputs = allWithoutQuery(mentionedValues, defined);
  const inputs = draft ? draftInputs : storedQueryVariables(mentionedValues, saved);
  // "On load" reads the options once (and on "Refresh"); otherwise a new range reads them again.
  const rangeKey = variable.refresh === "load" ? null : [textRange.from, textRange.to];
  const options = useQuery({
    queryKey: [
      "variable-options",
      orgId,
      dashboardId,
      variable.name,
      draft ? variable : null,
      rangeKey,
      run,
      inputs,
    ],
    queryFn: async ({ signal }) => {
      if (!draft) {
        const answer = await fetchVariableOptions(
          orgId,
          dashboardId,
          variable.name,
          { timeRange: range, variables: inputs },
          signal,
        );
        return answer;
      }
      // The server reads the result as the saved variable would: shape, regex, order, extras.
      return previewVariableOptions(
        orgId,
        {
          variable: cleanVariable(variable),
          timeRange: range,
          variables: inputs,
          ...(anyAll(draftInputs) ? { dashboardId } : {}),
        },
        signal,
      );
    },
    enabled:
      (variable.type === "query" && (!draft || variable.datasourceId !== undefined)) ||
      (variable.type === "datasource" && (!draft || variable.datasourceKind !== undefined)),
    // Options belong to the stored range text; "Refresh" or a new range reads them again.
    staleTime: Number.POSITIVE_INFINITY,
    ...BUSY_RETRY,
  });
  const optionsError = options.isError
    ? isApiError(options.error, "not_found")
      ? t("dashboards.variables.notFound")
      : errorMessage(t, options.error)
    : null;
  const label = variable.label ?? variable.name;
  // A query variable without a stored value opens with its first option once they load (or with
  // every one, when it starts with all picked), as a custom one opens with its fixed values; one
  // that offers "All" opens on "All".
  const includeAll = variable.includeAll === true;
  const multi = variable.multi === true;
  const all = multi && variable.allByDefault === true;
  const loaded = options.data?.options;
  // The same list until the options load again, so the effect runs once per load.
  const start = useMemo(() => {
    const values = (loaded ?? []).map((o) => o.value);
    return values.length === 0 ? null : all ? values : values.slice(0, 1);
  }, [loaded, all]);
  const opensEmpty =
    variable.type === "query" && currentValue(variable) === undefined && !includeAll;
  const empty = valueList(value).length === 0;
  useEffect(() => {
    if (opensEmpty && empty && start !== null) {
      onChange(multi ? start : (start[0] as string), true);
    }
  }, [opensEmpty, empty, start, onChange, multi]);
  // The values "All" stands for, as the page sends them (`sentValues`).
  // Without any, the error of the options query: what uses the variable shows it instead of
  // running with an empty list.
  // A query variable without a source (a draft) has no options to wait for: that is its reason.
  const noSource =
    variable.type === "query" &&
    (variable.datasourceId === undefined || variable.datasourceId === "");
  const failed = noSource
    ? t("dashboards.variables.noSource")
    : loaded === undefined
      ? optionsError
      : null;
  useEffect(() => {
    if (onOptions === undefined) return;
    if (failed !== null) {
      onOptions(variable.name, { error: failed });
    } else if (loaded !== undefined) {
      onOptions(
        variable.name,
        loaded.map((o) => o.value),
      );
    }
  }, [loaded, failed, onOptions, variable.name]);

  const list =
    variable.type === "custom" || variable.type === "interval"
      ? optionChoices(variable)
      : (options.data?.options ?? []);
  // "All" as a list has a limit; above it, the custom value for "All" is the way (board 9).
  const allTooLong =
    includeAll && isAll(value) && !variable.allValue && list.length > MAX_ALL_VALUES;
  let control: ReactNode;
  // Typed text as a value: the word for "All" picks "All".
  const typed = (typedText: string) =>
    includeAll && typedText === t("dashboards.variables.all") ? ALL_VALUE : typedText;
  if (variable.type === "textbox" || (variable.allowCustom === true && !multi)) {
    const listId = variable.type === "textbox" ? undefined : `${id}-list`;
    control = (
      <>
        <input
          id={id}
          className="input variables__input"
          list={listId}
          value={includeAll && text === ALL_VALUE ? t("dashboards.variables.all") : text}
          onChange={(event) => setText(event.currentTarget.value)}
          onBlur={() => text !== valueText(value) && onChange(typed(text))}
          onKeyDown={(event) => {
            // An Enter that confirms an input method composition is not a submit.
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              onChange(typed(text));
            }
          }}
          aria-describedby={optionsError === null ? undefined : `${id}-error`}
        />
        {listId === undefined ? null : (
          <datalist id={listId}>
            {includeAll ? <option value={t("dashboards.variables.all")} /> : null}
            {list.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label === option.value ? null : option.label}
              </option>
            ))}
          </datalist>
        )}
      </>
    );
  } else {
    const picked = valueList(value).map((v) => optionValue(list, v));
    const unknown = picked.filter(
      (v) => !list.some((option) => option.value === v) && !(includeAll && v === ALL_VALUE),
    );
    control = multi ? (
      <VariableMultiSelect
        id={id}
        label={label}
        picked={picked}
        options={list}
        truncated={options.data?.truncated === true}
        includeAll={includeAll}
        allowCustom={variable.allowCustom === true}
        describedBy={optionsError === null ? undefined : `${id}-error`}
        onChange={onChange}
      />
    ) : (
      <Select
        id={id}
        value={valueText(picked)}
        onChange={(next) => onChange(next)}
        aria-describedby={optionsError === null ? undefined : `${id}-error`}
      >
        {unknown.length === 0 && picked.length > 0 ? null : (
          <option value={valueText(picked)}>
            {picked.length === 0 ? t("dashboards.variables.none") : valueText(picked)}
          </option>
        )}
        {includeAll ? <option value={ALL_VALUE}>{t("dashboards.variables.all")}</option> : null}
        {list.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
    );
  }
  return (
    <div className="variables__item">
      <label className={labelClass(variable)} htmlFor={id}>
        {label}
      </label>
      {control}
      {allTooLong ? (
        <span className="field__hint" title={t("dashboards.variables.allTooLong")}>
          {t("dashboards.variables.allTooLong")}
        </span>
      ) : null}
      {options.data?.truncated === true ? (
        <span className="field__hint" title={t("dashboards.variables.truncated")}>
          {t("dashboards.variables.truncated")}
        </span>
      ) : null}
      {optionsError === null ? null : (
        <span className="field__error" id={`${id}-error`} title={optionsError}>
          {optionsError}
        </span>
      )}
    </div>
  );
}

/**
 * The option a stored value names: the same text, or the same number written another way. A
 * decimal column's options are exact text ("12.50", "1"), while a selection saved before may
 * read "12.5" or "1.0"; it stays selected instead of showing as an unknown value.
 */
export function optionValue(list: readonly { value: string }[], value: string): string {
  if (list.some((option) => option.value === value)) return value;
  const number = value.trim() === "" ? Number.NaN : Number(value);
  if (!Number.isFinite(number)) return value;
  return (
    list.find((option) => option.value.trim() !== "" && Number(option.value) === number)?.value ??
    value
  );
}
