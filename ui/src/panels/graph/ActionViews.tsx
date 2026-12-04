import { useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Icon } from "../../components/Icon";
import { Select } from "../../components/Select";
import { TextField } from "../../components/TextField";
import { DASHBOARDS_KEY, fetchDashboards } from "../../features/dashboards/api";
import { type Translate, useI18n } from "../../i18n/i18n";
import { MAX_DATA_LINK_TITLE, MAX_DATA_LINK_URL } from "../dataLinks";
import { usePanelHost } from "../host";
import { OptionField } from "../optionFilter";
import {
  ACTION_TARGETS,
  type ActionParam,
  type ActionTarget,
  actionProblem,
  isParamName,
  MAX_ACTION_PARAMS,
  MAX_ACTIONS,
  type MissingParam,
  type NodeAction,
  type OpenAction,
  PARAM_PLACEHOLDER,
  PARAM_SOURCES,
  type ParamSource,
} from "./actions";
import "../dataLinks.css";
import "./graph.css";
import "../../features/dashboards/dashboardTools.css";

/**
 * What a node lacks for an action, in words: the property, the variable or the source. Here, with
 * the views, since its texts load with the graph panels (area graphCanvas).
 */
export function missingText(t: Translate, missing: MissingParam): string {
  switch (missing.from) {
    case "property":
      return t("graphCanvas.actions.missing", { property: missing.name });
    case "variable":
      return t("graphCanvas.actions.missingVariable", { name: missing.name });
    default:
      return t("graphCanvas.actions.missingFrom", {
        what: t(`graphCanvas.actions.from.${missing.from}`),
      });
  }
}

/**
 * The actions of a node in its sheet (Graph084 board, frame 21): links into Kalzit, addresses
 * that leave it with their host ("verlässt Kalzit · crm.example.com"), and actions the node has
 * no value for, greyed with the property it lacks. Addresses outside Kalzit open in a new tab
 * and never hand the page or its address to the target (`noopener noreferrer`).
 */
export function ActionList({ actions, label }: { actions: readonly OpenAction[]; label: string }) {
  const { t } = useI18n();
  if (actions.length === 0) {
    return null;
  }
  return (
    <ul className="data-links graph-actions" aria-label={label}>
      {actions.map((action, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: actions keep their order; titles can repeat
        <li key={index}>
          {"missing" in action ? (
            <span className="graph-actions__missing">
              <span>{action.title}</span>
              <span className="graph-actions__note">{missingText(t, action.missing)}</span>
            </span>
          ) : (
            <a
              className="button button--ghost button--small"
              href={action.href}
              rel="noopener noreferrer"
              {...(action.newTab ? { target: "_blank" } : {})}
            >
              {action.leaves === null ? null : <Icon name="external" />}
              {action.title}
              {action.leaves === null ? null : (
                <span className="graph-actions__note">
                  {t("graphCanvas.actions.leaves", { host: action.leaves })}
                </span>
              )}
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}

const NEW_ACTION: NodeAction = {
  title: "",
  label: "",
  target: "dashboard",
  dashboardId: "",
  params: [],
  keepTime: true,
  newTab: false,
  public: false,
};

/** An action with another target: the fields the old one had and the new one lacks go. */
function withTarget(action: NodeAction, target: ActionTarget): NodeAction {
  const { dashboardId: _dashboard, url: _url, ...rest } = action;
  if (target === "dashboard") return { ...rest, target, dashboardId: "", public: false };
  return {
    ...rest,
    target,
    url: target === "page" ? "/" : "https://",
    public: target === "url" && action.public,
    newTab: target === "url" ? true : action.newTab,
  };
}

/**
 * The actions of a graph panel in its editor (Graph084 board, frame 21): per action a title, the
 * label it is offered for, its target (a dashboard, a page of Kalzit, an address), parameters
 * read from the node or the dashboard, the time range, a new tab, and whether public links
 * offer it. The server refuses what is not allowed, so each field says so while typing.
 */
export function ActionsEditor({
  actions,
  labels,
  variables,
  onChange,
}: {
  actions: readonly NodeAction[];
  /** The node labels of the preview, offered as "for nodes with label". */
  labels: readonly string[];
  /** The dashboard's variables, for parameters that pass one on. */
  variables: readonly string[];
  onChange: (actions: NodeAction[]) => void;
}) {
  const { t } = useI18n();
  // Stable keys, so removing an action keeps the inputs of the others (and their focus) in place.
  const [keys, setKeys] = useState<string[]>(() => actions.map(() => crypto.randomUUID()));
  if (keys.length !== actions.length) {
    setKeys(actions.map((_, i) => keys[i] ?? crypto.randomUUID()));
  }
  const change = (index: number, next: NodeAction) =>
    onChange(actions.map((action, i) => (i === index ? next : action)));
  return (
    <OptionField
      label={t("graphCanvas.actions.title")}
      value={actions}
      className="data-links-editor"
    >
      <p className="field__hint">{t("graphCanvas.actions.hint")}</p>
      {actions.map((action, index) => (
        <ActionFields
          key={keys[index] ?? index}
          action={action}
          labels={labels}
          variables={variables}
          onChange={(next) => change(index, next)}
          onRemove={() => {
            onChange(actions.filter((_, i) => i !== index));
            setKeys(keys.filter((_, i) => i !== index));
          }}
        />
      ))}
      {actions.length >= MAX_ACTIONS ? (
        <p className="field__hint">{t("graphCanvas.actions.full", { count: MAX_ACTIONS })}</p>
      ) : (
        <div>
          <button
            type="button"
            className="button button--secondary button--small"
            onClick={() => {
              onChange([...actions, { ...NEW_ACTION }]);
              setKeys([...keys, crypto.randomUUID()]);
            }}
          >
            {t("graphCanvas.actions.add")}
          </button>
        </div>
      )}
    </OptionField>
  );
}

function ActionFields({
  action,
  labels,
  variables,
  onChange,
  onRemove,
}: {
  action: NodeAction;
  labels: readonly string[];
  variables: readonly string[];
  onChange: (action: NodeAction) => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const problem = actionProblem(action);
  const set = (patch: Partial<NodeAction>) => onChange({ ...action, ...patch });
  const setParam = (at: number, param: ActionParam) =>
    set({ params: action.params.map((p, i) => (i === at ? param : p)) });
  // A label no longer in the preview stays offered, so a stored action never changes by itself.
  const labelChoices = [
    ...new Set([...labels, ...(action.label === "" ? [] : [action.label])]),
  ].sort();
  return (
    <div className="settings__item graph-action">
      <TextField
        label={t("graphCanvas.actions.actionTitle")}
        value={action.title}
        maxLength={MAX_DATA_LINK_TITLE}
        onValueChange={(title) => set({ title })}
        error={problem === "title" ? t("graphCanvas.actions.titleRequired") : undefined}
        autoComplete="off"
      />
      <div className="field">
        <label className="field__label" htmlFor={`${id}-label`}>
          {t("graphCanvas.actions.label")}
        </label>
        <Select id={`${id}-label`} value={action.label} onChange={(label) => set({ label })}>
          <option value="">{t("graphCanvas.actions.everyLabel")}</option>
          {labelChoices.map((label) => (
            <option key={label} value={label}>
              {label}
            </option>
          ))}
        </Select>
      </div>
      <div className="field">
        <label className="field__label" htmlFor={`${id}-target`}>
          {t("graphCanvas.actions.target")}
        </label>
        <Select
          id={`${id}-target`}
          value={action.target}
          onChange={(next) => {
            const target = ACTION_TARGETS.find((x) => x === next);
            if (target !== undefined && target !== action.target) {
              onChange(withTarget(action, target));
            }
          }}
        >
          {ACTION_TARGETS.map((target) => (
            <option key={target} value={target}>
              {t(`graphCanvas.actions.targets.${target}`)}
            </option>
          ))}
        </Select>
      </div>
      {action.target === "dashboard" ? (
        <DashboardChoice
          value={action.dashboardId ?? ""}
          error={problem === "dashboard" ? t("graphCanvas.actions.dashboardRequired") : undefined}
          onChange={(dashboardId) => set({ dashboardId })}
        />
      ) : (
        <TextField
          label={
            action.target === "page"
              ? t("graphCanvas.actions.pagePath")
              : t("graphCanvas.actions.address")
          }
          hint={t(
            action.target === "page"
              ? "graphCanvas.actions.pageHint"
              : "graphCanvas.actions.addressHint",
            { placeholder: PARAM_PLACEHOLDER },
          )}
          value={action.url ?? ""}
          maxLength={MAX_DATA_LINK_URL}
          onValueChange={(url) => set({ url })}
          error={
            problem === "url"
              ? t(
                  action.target === "page"
                    ? "graphCanvas.actions.pageInvalid"
                    : "graphCanvas.actions.addressInvalid",
                )
              : undefined
          }
          mono
          autoComplete="off"
        />
      )}
      <fieldset className="graph-action__params">
        <legend className="field__label">{t("graphCanvas.actions.params")}</legend>
        {action.params.length === 0 ? (
          <p className="field__hint">{t("graphCanvas.actions.noParams")}</p>
        ) : null}
        {action.params.map((param, at) => (
          <ParamFields
            // biome-ignore lint/suspicious/noArrayIndexKey: parameters keep their order
            key={at}
            param={param}
            at={at}
            duplicate={action.params.some((p, i) => i < at && p.name === param.name)}
            variables={variables}
            onChange={(next) => setParam(at, next)}
            onRemove={() => set({ params: action.params.filter((_, i) => i !== at) })}
          />
        ))}
        {action.params.length >= MAX_ACTION_PARAMS ? (
          <p className="field__hint">
            {t("graphCanvas.actions.paramsFull", { count: MAX_ACTION_PARAMS })}
          </p>
        ) : (
          <div>
            <button
              type="button"
              className="button button--ghost button--small"
              onClick={() =>
                set({
                  params: [...action.params, { name: "", from: "property", property: "" }],
                })
              }
            >
              {t("graphCanvas.actions.addParam")}
            </button>
          </div>
        )}
      </fieldset>
      {action.target === "url" ? null : (
        <label className="checkbox">
          <input
            type="checkbox"
            checked={action.keepTime}
            onChange={(event) => set({ keepTime: event.currentTarget.checked })}
          />
          {t("graphCanvas.actions.keepTime")}
        </label>
      )}
      {action.target === "url" ? (
        <label className="checkbox">
          <input
            type="checkbox"
            checked={action.public}
            onChange={(event) => set({ public: event.currentTarget.checked })}
          />
          {t("graphCanvas.actions.public")}
        </label>
      ) : (
        <label className="checkbox">
          <input
            type="checkbox"
            checked={action.newTab}
            onChange={(event) => set({ newTab: event.currentTarget.checked })}
          />
          {t("graphCanvas.actions.newTab")}
        </label>
      )}
      {action.target === "url" ? (
        <p className="field__hint">{t("graphCanvas.actions.leavesHint")}</p>
      ) : null}
      <div>
        <button type="button" className="button button--ghost button--small" onClick={onRemove}>
          {t("graphCanvas.actions.remove", {
            title: action.title.trim() === "" ? t("graphCanvas.actions.untitled") : action.title,
          })}
        </button>
      </div>
    </div>
  );
}

function ParamFields({
  param,
  at,
  duplicate,
  variables,
  onChange,
  onRemove,
}: {
  param: ActionParam;
  at: number;
  duplicate: boolean;
  variables: readonly string[];
  onChange: (param: ActionParam) => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const nameError =
    param.name === "" || !isParamName(param.name)
      ? t("graphCanvas.actions.paramNameInvalid")
      : duplicate
        ? t("graphCanvas.actions.paramNameTaken")
        : undefined;
  const choices = [
    ...new Set([...variables, ...(param.variable === undefined ? [] : [param.variable])]),
  ].filter((v) => v !== "");
  return (
    <div className="graph-action__param">
      <TextField
        label={t("graphCanvas.actions.paramName", { count: at + 1 })}
        value={param.name}
        maxLength={100}
        onValueChange={(name) => onChange({ ...param, name })}
        error={nameError}
        mono
        autoComplete="off"
      />
      <div className="field">
        <label className="field__label" htmlFor={`${id}-from`}>
          {t("graphCanvas.actions.paramFrom")}
        </label>
        <Select
          id={`${id}-from`}
          value={param.from}
          onChange={(next) => {
            const from = PARAM_SOURCES.find((x) => x === next) as ParamSource | undefined;
            if (from === undefined) return;
            const base: ActionParam = { name: param.name, from };
            if (from === "property") base.property = param.property ?? "";
            if (from === "variable") base.variable = choices[0] ?? "";
            onChange(base);
          }}
        >
          {PARAM_SOURCES.map((from) => (
            <option key={from} value={from}>
              {t(`graphCanvas.actions.from.${from}`)}
            </option>
          ))}
        </Select>
      </div>
      {param.from === "property" ? (
        <TextField
          label={t("graphCanvas.actions.property")}
          value={param.property ?? ""}
          maxLength={100}
          onValueChange={(property) => onChange({ ...param, property })}
          error={
            (param.property ?? "") === "" ? t("graphCanvas.actions.propertyRequired") : undefined
          }
          mono
          autoComplete="off"
        />
      ) : null}
      {param.from === "variable" ? (
        <div className="field">
          <label className="field__label" htmlFor={`${id}-variable`}>
            {t("graphCanvas.actions.variable")}
          </label>
          {choices.length === 0 ? (
            <p className="field__hint">{t("graphCanvas.actions.noVariables")}</p>
          ) : (
            <Select
              id={`${id}-variable`}
              value={param.variable ?? ""}
              onChange={(variable) => onChange({ ...param, variable })}
            >
              {choices.map((name) => (
                <option key={name} value={name}>
                  ${name}
                </option>
              ))}
            </Select>
          )}
        </div>
      ) : null}
      <div>
        <button type="button" className="button button--ghost button--small" onClick={onRemove}>
          {t("graphCanvas.actions.removeParam", {
            name: param.name === "" ? t("graphCanvas.actions.untitled") : param.name,
          })}
        </button>
      </div>
    </div>
  );
}

/**
 * The dashboard an action opens, chosen from the organization's dashboards the editor may read
 * (the server lists only those). One whose id is stored but not listed stays as its id.
 */
function DashboardChoice(props: {
  value: string;
  error: string | undefined;
  onChange: (id: string) => void;
}) {
  const { t } = useI18n();
  const orgId = usePanelHost().orgId;
  // Outside an organization's pages there is no list to choose from: the id, typed.
  if (orgId === undefined) {
    return (
      <TextField
        label={t("graphCanvas.actions.dashboard")}
        value={props.value}
        maxLength={64}
        onValueChange={(next) => props.onChange(next.trim())}
        error={props.error}
        mono
        autoComplete="off"
      />
    );
  }
  return <DashboardList orgId={orgId} {...props} />;
}

function DashboardList({
  orgId,
  value,
  error,
  onChange,
}: {
  orgId: string;
  value: string;
  error: string | undefined;
  onChange: (id: string) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const list = useQuery({
    queryKey: [DASHBOARDS_KEY, orgId, "actionTargets"],
    queryFn: ({ signal }) => fetchDashboards(orgId, {}, signal),
  });
  const items = list.data?.items ?? [];
  const known = value === "" || items.some((item) => item.id === value);
  return (
    <div className="field">
      <label className="field__label" htmlFor={id}>
        {t("graphCanvas.actions.dashboard")}
      </label>
      <Select
        id={id}
        value={value}
        searchable
        aria-invalid={error === undefined ? undefined : true}
        aria-describedby={error === undefined ? undefined : `${id}-error`}
        onChange={onChange}
      >
        <option value="" disabled>
          {list.isPending
            ? t("graphCanvas.actions.dashboardsLoading")
            : t("graphCanvas.actions.chooseDashboard")}
        </option>
        {known ? null : <option value={value}>{value}</option>}
        {items.map((item) => (
          <option key={item.id} value={item.id}>
            {item.title}
          </option>
        ))}
      </Select>
      {error === undefined ? null : (
        <p className="field__error" id={`${id}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}
