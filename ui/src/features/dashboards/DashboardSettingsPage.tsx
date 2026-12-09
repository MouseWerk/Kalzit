import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
  type ComponentProps,
  type KeyboardEvent,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Breadcrumbs, type Crumb } from "../../components/Breadcrumbs";
import { Icon } from "../../components/Icon";
import { TextField } from "../../components/TextField";
import { loadArea, type MessageKey, useI18n } from "../../i18n/i18n";
import { useOrgPermissions } from "../../org/useOrg";
import { datasourcesQuery, kindsQuery } from "../datasources/api";
import { QueryEditor } from "../datasources/editors/QueryEditor";
import { emptyQuery } from "../datasources/queryKinds";
import { MAX_FILTERS, storedFilters } from "./adhoc";
import { foldersQuery } from "./api";
import {
  ALL_VALUE,
  type AnnotationQueryModel,
  allWithoutQuery,
  cleanVariable,
  currentValue,
  currentValues,
  type DashboardLinkModel,
  type DashboardModel,
  isAll,
  optionValues,
  VALUES_SOURCES,
  VARIABLE_HIDE,
  VARIABLE_TYPES,
  type ValuesFrom,
  type VariableModel,
  type VariableType,
  type VariableValue,
  type VariableValues,
} from "./model";
import { helperOf, PrometheusHelperForm } from "./PrometheusHelpers";
import { intervalLabel, refreshIntervals } from "./refresh";
import { AnnotationQueriesEditor, LinksEditor, linkProblem, parseTags } from "./SettingsParts";
import {
  applyTimeOptions,
  parseIntervals,
  TimeOptionsEditor,
  timeOptionsDraft,
  timeOptionsProblems,
} from "./TimeOptionsEditor";
import { FolderPicker } from "./ToolDialogs";
import type { TextRange } from "./timeRange";
import type { VariableDependencies } from "./VariableDependencies";
import { AdhocVariableForm, DatasourceVariableForm, SwitchVariableForm } from "./VariableKindForms";
import { AllOptionEditor, QueryVariableOptions, VariablePreview } from "./VariableOptionsEditor";
import { initialVariables } from "./Variables";
import "./dashboards.css";
import "./dashboardTools.css";
import { Checkbox } from "../../components/Checkbox";
import { LazyPiece, pieceSource } from "../../components/LazyPiece";
import { Select } from "../../components/Select";

// The history is its own page as well; it loads only when its section opens.
const VersionHistory = lazy(() =>
  import("./VersionsPage").then((m) => ({ default: m.VersionHistory })),
);

// The variables' dependencies load with their texts when their tab opens.
const DEPENDENCIES = pieceSource<ComponentProps<typeof VariableDependencies>>(() =>
  loadArea("dependencies")
    .then(() => import("./VariableDependencies"))
    .then((m) => ({ default: m.VariableDependencies })),
);

/** Kinds whose form sets the value they open with itself. */
const OWN_DEFAULT: ReadonlySet<VariableType> = new Set(["datasource", "adhoc", "switch"]);

/** What a variable of the new kinds still lacks, as the server would refuse it; null if nothing. */
function kindProblem(variable: VariableModel): MessageKey | null {
  switch (variable.type) {
    case "datasource":
      return (variable.datasourceKind ?? "") === "" || (currentValue(variable) ?? "") === ""
        ? "dashboards.variables.datasourceMissing"
        : null;
    case "adhoc":
      return (variable.datasourceId ?? "") === "" ? "dashboards.variables.adhocMissing" : null;
    case "switch":
      return variable.onValue === undefined ||
        variable.offValue === undefined ||
        variable.onValue === variable.offValue
        ? "dashboards.variables.switchSame"
        : null;
    default:
      return null;
  }
}

/** Variable names become bind parameters ($name); the server accepts identifiers only. */
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export const SETTINGS_SECTIONS = [
  "general",
  "variables",
  "annotations",
  "links",
  "time",
  "access",
  "versions",
  "json",
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

const SECTION_LABEL: Record<SettingsSection, MessageKey> = {
  general: "dashboards.settingsPage.section.general",
  variables: "dashboards.settingsPage.section.variables",
  annotations: "dashboards.settingsPage.section.annotations",
  links: "dashboards.settingsPage.section.links",
  time: "dashboards.settingsPage.section.time",
  access: "dashboards.settingsPage.section.access",
  versions: "dashboards.settingsPage.section.versions",
  json: "dashboards.settingsPage.section.json",
};

interface DashboardSettingsPageProps {
  orgId: string;
  dashboardId: string;
  /** The dashboard as it is now: the edit draft when there is one, else the saved version. */
  model: DashboardModel;
  /** The newest saved version, for the Versions section. */
  version: number;
  section: SettingsSection;
  /** The way to the dashboard, for the breadcrumbs. */
  trail: Crumb[];
  canEdit: boolean;
  /** The dashboard itself has unsaved changes (edit mode): Save saves them too. */
  unsaved: boolean;
  /** The dashboard's access button, or null when the caller may not manage access. */
  access: ReactNode;
  /**
   * Saves the changed dashboard (the page then asks for a message, as Save does), on the version
   * the page started from, so a version saved elsewhere meanwhile is not overwritten unasked.
   */
  onSave: (next: DashboardModel, base: number, folderId: string | null) => void;
  /**
   * The dashboard's folder as the caller sees it (`null`: top level), or the one applied into the
   * unsaved dashboard.
   */
  folderId: string | null;
  /** Moves the dashboard to the trash after asking; left out for people who may not delete it. */
  onDelete?: (() => void) | undefined;
  /** Told whenever the page gets or loses changes; the dashboard's leave guard asks for them. */
  onDirtyChange: (dirty: boolean) => void;
  /**
   * In edit mode: takes the settings into the unsaved dashboard and goes back to it, as the panel
   * editor's Apply does; left out outside edit mode.
   */
  onApply?: ((next: DashboardModel, folderId: string | null) => void) | undefined;
  /** Opens the JSON model, starting from the dashboard with this page's changes. */
  onJson: (pending: DashboardModel) => void;
}

/**
 * The dashboard's settings as a page of their own, after the settings page: a navigation of
 * sections on the left (a select on phones), the section on the right, and Save and Discard at
 * the top. Leaving with changes asks first.
 */
export function DashboardSettingsPage({
  orgId,
  dashboardId,
  model,
  version,
  section,
  trail,
  canEdit,
  unsaved,
  access,
  onSave,
  onDirtyChange,
  onApply,
  onJson,
  folderId,
  onDelete,
}: DashboardSettingsPageProps) {
  const { t } = useI18n();
  const permissions = useOrgPermissions();
  const folders = useQuery({
    ...foldersQuery(orgId),
    enabled: permissions.has("folders:read"),
  });
  const [folder, setFolder] = useState(folderId);
  const navigate = useNavigate();
  const refreshId = useId();
  const ids = useId();
  const [title, setTitle] = useState(model.title);
  const [refresh, setRefresh] = useState(model.refreshSeconds ?? 0);
  const [variables, setVariables] = useState<VariableModel[]>(model.variables);
  // Names change while typing, so editors are keyed by an id that lives only on this page.
  const [keys, setKeys] = useState(() => model.variables.map(() => crypto.randomUUID()));
  const [errors, setErrors] = useState<Record<number, string>>({});
  // Variables: the list of editors, or which variable needs and is used by which (frame 11).
  const [variablesTab, setVariablesTab] = useState<"list" | "dependencies">("list");
  const [tags, setTags] = useState((model.tags ?? []).join(", "));
  const [links, setLinks] = useState<DashboardLinkModel[]>(model.links ?? []);
  const [annotations, setAnnotations] = useState<AnnotationQueryModel[]>(model.annotations ?? []);
  const [checked, setChecked] = useState(false);
  const [time, setTime] = useState(() => timeOptionsDraft(model));
  const [dirty, setDirty] = useState(false);
  // The version this page started from; one saved elsewhere since is said, and Save asks.
  const [base] = useState(version);
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  // Gone from the page (to the dashboard or elsewhere): nothing of it is pending any more.
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);
  const annotationsBad = annotations.some((a) => a.datasourceId === "" || a.name.trim() === "");
  const listRef = useRef<HTMLUListElement>(null);
  // The arrow just used keeps focus while its editor moves in the list.
  const variablesRef = useRef<HTMLDivElement>(null);
  const moved = useRef<{ key: string; by: -1 | 1 } | null>(null);
  useEffect(() => {
    const last = moved.current;
    if (last === null) return;
    moved.current = null;
    variablesRef.current
      ?.querySelector<HTMLButtonElement>(
        `[data-variable="${last.key}"] [data-move="${last.by === -1 ? "up" : "down"}"]`,
      )
      ?.focus();
  });
  const timeProblems = checked ? timeOptionsProblems(t, time) : {};
  // The default refresh offers the intervals typed here, as the toolbar will.
  const typedIntervals = parseIntervals(t, time.intervals);
  const intervalChoices = [
    0,
    ...refreshIntervals(typedIntervals.ok ? typedIntervals.seconds : undefined, refresh),
  ];

  /** Every change marks the page as changed, so leaving asks first. */
  function changed<T>(set: (value: T) => void) {
    return (value: T) => {
      set(value);
      setDirty(true);
    };
  }
  const update = (index: number, patch: Partial<VariableModel>) => {
    setVariables((list) => list.map((v, i) => (i === index ? { ...v, ...patch } : v)));
    setDirty(true);
  };
  // Order matters: the bar shows variables in this order, and a query variable may use the ones
  // before it. Editors keep their keys, so what is typed in them moves along.
  const moveVariable = (index: number, by: -1 | 1) => {
    const key = keys[index];
    if (key !== undefined) moved.current = { key, by };
    const swap = <T,>(list: T[]) => {
      const next = [...list];
      const other = index + by;
      [next[index], next[other]] = [next[other] as T, next[index] as T];
      return next;
    };
    setVariables(swap);
    setKeys(swap);
    setErrors({});
    setDirty(true);
  };
  const duplicateVariable = (index: number) => {
    const source = variables[index];
    if (source === undefined) return;
    const taken = new Set(variables.map((v) => v.name));
    let n = 1;
    let name = `${source.name}_copy`;
    while (taken.has(name)) {
      n += 1;
      name = `${source.name}_copy${n}`;
    }
    const copy: VariableModel = structuredClone({ ...source, name });
    setVariables((list) => [...list.slice(0, index + 1), copy, ...list.slice(index + 1)]);
    setKeys((list) => [...list.slice(0, index + 1), crypto.randomUUID(), ...list.slice(index + 1)]);
    setErrors({});
    setDirty(true);
  };
  const goTo = (next: SettingsSection) =>
    void navigate({
      to: "/dashboards/$dashboardId/settings",
      params: { dashboardId },
      search: (prev) => ({ ...prev, section: next === "general" ? undefined : next }),
    });
  // Back, or Discard with changes: leaving on purpose drops them without asking again.
  const back = () => {
    onDirtyChange(false);
    void navigate({
      to: "/dashboards/$dashboardId",
      params: { dashboardId },
      search: (prev) => ({ ...prev, section: undefined }),
    });
  };

  /** The dashboard with these settings, or null when one needs a look (its section opens). */
  function build(): DashboardModel | null {
    const found: Record<number, string> = {};
    const names = new Set<string>();
    variables.forEach((variable, index) => {
      if (!VARIABLE_NAME.test(variable.name)) {
        found[index] = t("dashboards.variables.nameInvalid");
      } else if (names.has(variable.name)) {
        found[index] = t("dashboards.variables.nameTaken");
      } else {
        const problem = kindProblem(variable);
        if (problem !== null) found[index] = t(problem);
      }
      names.add(variable.name);
    });
    setErrors(found);
    setChecked(true);
    const linksBad = links.some((link) => linkProblem(link) !== null);
    const timeBad = Object.keys(timeOptionsProblems(t, time)).length > 0;
    // The first section with a problem opens, so the problem is in view.
    const bad: SettingsSection | undefined =
      Object.keys(found).length > 0
        ? "variables"
        : annotationsBad
          ? "annotations"
          : linksBad
            ? "links"
            : timeBad
              ? "time"
              : undefined;
    if (bad !== undefined) {
      goTo(bad);
      return null;
    }
    const next: DashboardModel = applyTimeOptions(
      t,
      {
        ...model,
        title: title.trim(),
        variables: variables.map(cleanVariable),
      },
      time,
    );
    if (refresh > 0) {
      next.refreshSeconds = refresh;
    } else {
      delete next.refreshSeconds;
    }
    const tagList = parseTags(tags);
    const parts = { tags: tagList, links, annotations } as const;
    for (const [key, list] of Object.entries(parts) as [keyof typeof parts, unknown[]][]) {
      if (list.length > 0) {
        Object.assign(next, { [key]: list });
      } else {
        delete next[key];
      }
    }
    return next;
  }

  // Apply leaves for the dashboard with the change in it: nothing is pending here any more.
  // The folder goes along, so the dashboard's Save moves it.
  function apply(then: (next: DashboardModel, folderId: string | null) => void) {
    const next = build();
    if (next === null) {
      return;
    }
    setDirty(false);
    onDirtyChange(false);
    then(next, folder);
  }

  // Save keeps the changes marked until the save went through: a cancelled save dialog leaves
  // them unsaved.
  function save() {
    const next = build();
    if (next !== null) {
      onSave(next, base, folder);
    }
  }

  function openJson() {
    const next = build();
    if (next !== null) {
      onJson(next);
    }
  }

  function onListKey(event: KeyboardEvent<HTMLUListElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") {
      return;
    }
    const items = [...(listRef.current?.querySelectorAll<HTMLAnchorElement>("a") ?? [])];
    const index = items.indexOf(document.activeElement as HTMLAnchorElement);
    if (index === -1) {
      return;
    }
    event.preventDefault();
    items[(index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
  }

  let body: ReactNode = null;
  switch (section) {
    case "general":
      body = (
        <div className="form">
          <TextField
            label={t("dashboards.settings.dashboardTitle")}
            value={title}
            onValueChange={changed(setTitle)}
            autoComplete="off"
          />
          <TextField
            label={t("dashboardTools.tags.label")}
            hint={t("dashboardTools.tags.hint")}
            value={tags}
            onValueChange={changed(setTags)}
            autoComplete="off"
          />
          <div className="field">
            <label className="field__label" htmlFor={refreshId}>
              {t("dashboards.settings.refresh")}
            </label>
            <Select
              id={refreshId}
              value={refresh}
              onChange={(next) => changed(setRefresh)(Number(next))}
            >
              {intervalChoices.map((seconds) => (
                <option key={seconds} value={seconds}>
                  {intervalLabel(t, seconds)}
                </option>
              ))}
            </Select>
          </div>
          {folders.data === undefined ? null : (
            <FolderPicker
              folders={folders.data}
              value={folder}
              onChange={changed(setFolder)}
              label={t("dashboards.column.folder")}
              topLevel={permissions.has("dashboards:write")}
            />
          )}
        </div>
      );
      break;
    case "variables":
      body = (
        <div className="settings__variables" ref={variablesRef}>
          <div
            className="tabs settings__variables-tabs"
            role="tablist"
            aria-label={t("dashboards.settingsPage.section.variables")}
            onKeyDown={(event) => {
              const keys: Record<string, "list" | "dependencies" | "other"> = {
                ArrowLeft: "other",
                ArrowRight: "other",
                Home: "list",
                End: "dependencies",
              };
              const to = keys[event.key];
              if (to === undefined) return;
              event.preventDefault();
              const next =
                to === "other" ? (variablesTab === "list" ? "dependencies" : "list") : to;
              setVariablesTab(next);
              document.getElementById(`${ids}-tab-${next}`)?.focus();
            }}
          >
            {(["list", "dependencies"] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                id={`${ids}-tab-${tab}`}
                className="tabs__tab"
                aria-selected={variablesTab === tab}
                aria-controls={`${ids}-panel`}
                tabIndex={variablesTab === tab ? 0 : -1}
                onClick={() => setVariablesTab(tab)}
              >
                {t(`dashboards.variables.tab.${tab}`)}
              </button>
            ))}
          </div>
          <div role="tabpanel" id={`${ids}-panel`} aria-labelledby={`${ids}-tab-${variablesTab}`}>
            {variablesTab === "dependencies" ? (
              <LazyPiece
                source={DEPENDENCIES}
                props={{
                  model: { ...model, variables, links, annotations },
                  onRemove: canEdit
                    ? (name: string) => {
                        const index = variables.findIndex((v) => v.name === name);
                        if (index === -1) return;
                        setVariables((list) => list.filter((_, i) => i !== index));
                        setKeys((list) => list.filter((_, i) => i !== index));
                        setErrors({});
                        setDirty(true);
                      }
                    : undefined,
                  onCreate: canEdit
                    ? (name: string) => {
                        setVariables((list) => [...list, { name, type: "custom", options: [] }]);
                        setKeys((list) => [...list, crypto.randomUUID()]);
                        setDirty(true);
                        setVariablesTab("list");
                      }
                    : undefined,
                }}
              />
            ) : (
              <>
                <p className="field__hint">{t("dashboards.variables.hint")}</p>
                {variables.map((variable, index) => (
                  <VariableEditor
                    key={keys[index]}
                    editorKey={keys[index] ?? ""}
                    orgId={orgId}
                    variable={variable}
                    timeRange={model.timeRange}
                    values={allWithoutQuery(initialVariables(variables), variables)}
                    dashboardId={dashboardId}
                    error={errors[index]}
                    filterRoom={
                      MAX_FILTERS -
                      variables.reduce(
                        (sum, v, i) =>
                          i === index || v.type !== "adhoc"
                            ? sum
                            : sum + storedFilters(v.current).length,
                        0,
                      )
                    }
                    onChange={(patch) => update(index, patch)}
                    onMoveUp={index === 0 ? undefined : () => moveVariable(index, -1)}
                    onMoveDown={
                      index === variables.length - 1 ? undefined : () => moveVariable(index, 1)
                    }
                    onDuplicate={() => duplicateVariable(index)}
                    onRemove={() => {
                      setVariables((list) => list.filter((_, i) => i !== index));
                      setKeys((list) => list.filter((_, i) => i !== index));
                      setErrors({});
                      setDirty(true);
                    }}
                  />
                ))}
                <button
                  type="button"
                  className="button button--secondary dash-settings__add"
                  onClick={() => {
                    setVariables((list) => [
                      ...list,
                      { name: `var${list.length + 1}`, type: "custom", options: [] },
                    ]);
                    setKeys((list) => [...list, crypto.randomUUID()]);
                    setDirty(true);
                  }}
                >
                  <Icon name="plus" />
                  {t("dashboards.variables.add")}
                </button>
              </>
            )}
          </div>
        </div>
      );
      break;
    case "annotations":
      body = (
        <>
          <AnnotationQueriesEditor
            orgId={orgId}
            queries={annotations}
            onChange={changed(setAnnotations)}
          />
          {checked && annotationsBad ? (
            <p className="notice notice--danger" role="alert">
              {t("annotations.queries.incomplete")}
            </p>
          ) : null}
        </>
      );
      break;
    case "links":
      body = <LinksEditor links={links} onChange={changed(setLinks)} showErrors={checked} />;
      break;
    case "time":
      body = (
        <TimeOptionsEditor
          draft={time}
          onChange={(patch) => {
            setTime((current) => ({ ...current, ...patch }));
            setDirty(true);
          }}
          problems={timeProblems}
        />
      );
      break;
    case "access":
      body = (
        <div className="dash-settings__plain">
          <p>{t("dashboards.settingsPage.accessText")}</p>
          {access ?? <p className="field__hint">{t("dashboards.settingsPage.noAccess")}</p>}
        </div>
      );
      break;
    case "versions":
      body = (
        <div className="dash-settings__versions">
          <p className="field__hint">{t("dashboards.settingsPage.versionsText", { version })}</p>
          <Suspense fallback={<p className="loading">{t("common.loading")}</p>}>
            <VersionHistory
              orgId={orgId}
              dashboardId={dashboardId}
              embedded
              unsaved={dirty || unsaved}
            />
          </Suspense>
        </div>
      );
      break;
    case "json":
      body = (
        <div className="dash-settings__plain">
          <p>{t("dashboards.settingsPage.jsonText")}</p>
          <button type="button" className="button button--secondary" onClick={openJson}>
            <Icon name="code" />
            {t("dashboardTools.json.open")}
          </button>
        </div>
      );
      break;
  }

  // Sections that only show or open something keep their content usable for viewers.
  const editable = section !== "access" && section !== "versions" && section !== "json";
  return (
    <>
      <Breadcrumbs crumbs={[...trail, { label: t("dashboards.settings.title") }]} />
      <div className="page dash-settings">
        <div className="page__top">
          <div className="page__header">
            <h1>{t("dashboards.settings.title")}</h1>
            <p className="page__lead">{model.title}</p>
          </div>
          <div className="page__actions">
            {dirty || unsaved ? (
              <span className="dash-settings__unsaved" role="status">
                {t("dashboards.settingsPage.unsaved")}
              </span>
            ) : null}
            <button type="button" className="button button--secondary" onClick={back}>
              {dirty ? t("dashboards.settingsPage.discard") : t("dashboards.settingsPage.back")}
            </button>
            {canEdit && onApply !== undefined ? (
              <button
                type="button"
                className="button button--secondary"
                disabled={!dirty}
                onClick={() => apply(onApply)}
              >
                {t("dashboards.editor.apply")}
              </button>
            ) : null}
            {canEdit ? (
              <button
                type="button"
                className="button button--primary"
                disabled={!dirty && !unsaved}
                onClick={save}
              >
                {t("dashboards.settingsPage.save")}
              </button>
            ) : null}
          </div>
        </div>
        <div className="dash-settings__layout">
          <nav className="dash-settings__nav" aria-label={t("dashboards.settingsPage.nav")}>
            <label className="dash-settings__select field">
              <span className="field__label">{t("dashboards.settingsPage.sectionSelect")}</span>
              <Select value={section} onChange={(next) => goTo(next as SettingsSection)}>
                {SETTINGS_SECTIONS.map((name) => (
                  <option key={name} value={name}>
                    {t(SECTION_LABEL[name])}
                  </option>
                ))}
              </Select>
            </label>
            <ul className="dash-settings__list" ref={listRef} onKeyDown={onListKey}>
              {SETTINGS_SECTIONS.map((name) => (
                <li key={name}>
                  <Link
                    to="/dashboards/$dashboardId/settings"
                    params={{ dashboardId }}
                    search={(prev) => ({ ...prev, section: name === "general" ? undefined : name })}
                    className="dash-settings__link"
                    // Exact: with a partial match "Allgemein" (no section in its address) would
                    // count as current in every section.
                    activeOptions={{ exact: true }}
                    aria-current={name === section ? "page" : undefined}
                  >
                    {t(SECTION_LABEL[name])}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          <section className="dash-settings__section" aria-labelledby={`${ids}-section`}>
            <h2 id={`${ids}-section`} className="dash-settings__title">
              {t(SECTION_LABEL[section])}
            </h2>
            {canEdit || !editable ? null : (
              <p className="field__hint">{t("dashboards.settingsPage.readOnly")}</p>
            )}
            {version === base || !dirty ? null : (
              <p className="notice" role="status">
                <Icon name="alert" />
                <span>{t("dashboards.settingsPage.changedElsewhere")}</span>
              </p>
            )}
            {/* Inert as well: a query editor is no form field a fieldset could disable. */}
            <fieldset
              className="dash-settings__body"
              disabled={!canEdit && editable}
              inert={!canEdit && editable}
            >
              {body}
            </fieldset>
            {section === "general" && onDelete !== undefined ? (
              <div className="dash-settings__delete">
                <h3 className="dash-settings__subtitle">
                  {t("dashboards.settingsPage.deleteTitle")}
                </h3>
                <p className="field__hint">{t("dashboards.settingsPage.deleteText")}</p>
                <button type="button" className="button button--danger" onClick={onDelete}>
                  <Icon name="trash" />
                  {t("dashboards.settingsPage.delete")}
                </button>
              </div>
            ) : null}
          </section>
        </div>
      </div>
    </>
  );
}

/**
 * Where a query variable's values come from when its source answers a graph or documents: the
 * first column of a table (the default), node or edge properties, or a document field. A result
 * keeps its shape, so this is the visible step that turns it into a list of values.
 */
function ValuesFromEditor({
  orgId,
  kind,
  valuesFrom,
  onChange,
}: {
  orgId: string;
  kind: string;
  valuesFrom: ValuesFrom | undefined;
  onChange: (valuesFrom: ValuesFrom | undefined) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const kinds = useQuery(kindsQuery(orgId));
  const shapes = kinds.data?.find((k) => k.kind === kind)?.shapes ?? [];
  const sources = VALUES_SOURCES.filter((source) =>
    source === "documents" ? shapes.includes("documents") : shapes.includes("graph"),
  );
  if (sources.length === 0 && valuesFrom === undefined) {
    return null;
  }
  const choices =
    valuesFrom === undefined || sources.includes(valuesFrom.from)
      ? sources
      : [valuesFrom.from, ...sources];
  const set = (patch: Partial<ValuesFrom>) => {
    if (valuesFrom === undefined) return;
    const next: ValuesFrom = { from: valuesFrom.from };
    for (const key of ["label", "value", "text"] as const) {
      const text = key in patch ? patch[key] : valuesFrom[key];
      if (text !== undefined && text !== "") next[key] = text;
    }
    onChange(next);
  };
  const graph = valuesFrom !== undefined && valuesFrom.from !== "documents";
  return (
    <>
      <div className="field">
        <label className="field__label" htmlFor={id}>
          {t("dashboards.variables.valuesFrom")}
        </label>
        <Select
          id={id}
          value={valuesFrom?.from ?? ""}
          aria-describedby={`${id}-hint`}
          onChange={(next) => {
            const from = VALUES_SOURCES.find((s) => s === next);
            onChange(from === undefined ? undefined : { from });
          }}
        >
          <option value="">{t("dashboards.variables.valuesFrom.frame")}</option>
          {choices.map((source) => (
            <option key={source} value={source}>
              {t(`dashboards.variables.valuesFrom.${source}`)}
            </option>
          ))}
        </Select>
        <p className="field__hint" id={`${id}-hint`}>
          {t("dashboards.variables.valuesFromHint")}
        </p>
      </div>
      {graph ? (
        <TextField
          label={
            valuesFrom.from === "nodes"
              ? t("dashboards.variables.valuesFrom.nodeLabel")
              : t("dashboards.variables.valuesFrom.edgeType")
          }
          value={valuesFrom.label ?? ""}
          onValueChange={(label) => set({ label })}
          maxLength={500}
          mono
          autoComplete="off"
        />
      ) : null}
      {valuesFrom === undefined ? null : (
        <>
          <TextField
            label={
              graph
                ? t("dashboards.variables.valuesFrom.property")
                : t("dashboards.variables.valuesFrom.path")
            }
            hint={
              graph
                ? t("dashboards.variables.valuesFrom.propertyHint")
                : t("dashboards.variables.valuesFrom.pathHint")
            }
            value={valuesFrom.value ?? ""}
            onValueChange={(value) => set({ value })}
            maxLength={500}
            mono
            autoComplete="off"
          />
          <TextField
            label={t("dashboards.variables.valuesFrom.text")}
            hint={t("dashboards.variables.valuesFrom.textHint")}
            value={valuesFrom.text ?? ""}
            onValueChange={(text) => set({ text })}
            maxLength={500}
            mono
            autoComplete="off"
          />
        </>
      )}
    </>
  );
}

function VariableEditor({
  orgId,
  dashboardId,
  variable,
  timeRange,
  values,
  error,
  filterRoom,
  onChange,
  editorKey,
  onMoveUp,
  onMoveDown,
  onDuplicate,
  onRemove,
}: {
  /** The editor's key on the page, so a moved editor's arrow can take focus again. */
  editorKey: string;
  orgId: string;
  /** The saved dashboard, which fills in another query variable at "All" for the preview. */
  dashboardId: string;
  variable: VariableModel;
  /** The dashboard's range, for the preview of a query variable's values. */
  timeRange: TextRange;
  /**
   * Every variable's start value, as sent (`allWithoutQuery`); the preview fills the query's
   * variables with them.
   */
  values: VariableValues;
  error: string | undefined;
  /** How many more ad hoc filters the dashboard may hold besides this variable's. */
  filterRoom: number;
  onChange: (patch: Partial<VariableModel>) => void;
  /** Left out for the first variable. */
  onMoveUp: (() => void) | undefined;
  /** Left out for the last variable. */
  onMoveDown: (() => void) | undefined;
  onDuplicate: () => void;
  onRemove: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const datasources = useQuery({ ...datasourcesQuery(orgId), enabled: variable.type === "query" });
  const datasource = datasources.data?.find((d) => d.id === variable.datasourceId);
  const [valuesText, setValuesText] = useState(optionValues(variable).join(", "));
  const [defaultText, setDefaultText] = useState(currentValues(variable).join(", "));
  const [regexError, setRegexError] = useState<string | undefined>(undefined);
  const opensAll =
    variable.includeAll === true && isAll(variable.current as VariableValue | undefined);
  return (
    <section className="variable-editor" aria-label={variable.name} data-variable={editorKey}>
      <div className="variable-editor__row">
        <TextField
          label={t("dashboards.variables.name")}
          value={variable.name}
          onValueChange={(name) => onChange({ name })}
          error={error}
          mono
          autoComplete="off"
        />
        <TextField
          label={t("dashboards.variables.labelField")}
          value={variable.label ?? ""}
          onValueChange={(label) => onChange({ label })}
          autoComplete="off"
        />
        <div className="field">
          <label className="field__label" htmlFor={`${id}-type`}>
            {t("dashboards.variables.type")}
          </label>
          <Select
            id={`${id}-type`}
            value={variable.type}
            onChange={(next) => {
              const type = next as VariableType;
              // Only fixed-value and query variables take several values.
              const patch: Partial<VariableModel> =
                type === "custom" || type === "query" ? { type } : { type, multi: false };
              // A switch needs two values and opens off; the other new kinds start empty.
              if (type === "switch") {
                const on = variable.onValue ?? "true";
                const off = variable.offValue ?? "false";
                Object.assign(patch, { onValue: on, offValue: off, current: off });
              } else if (
                type === "adhoc" ||
                type === "datasource" ||
                variable.type === "adhoc" ||
                variable.type === "switch"
              ) {
                // Filters or a switch value mean nothing to another kind, and the reverse.
                Object.assign(patch, { current: undefined });
              }
              onChange(patch);
            }}
          >
            {(VARIABLE_TYPES as readonly VariableType[]).includes(variable.type) ? null : (
              <option value={variable.type}>{variable.type}</option>
            )}
            {VARIABLE_TYPES.map((type) => (
              <option key={type} value={type}>
                {t(`dashboards.variables.type.${type}`)}
              </option>
            ))}
          </Select>
        </div>
        {variable.type === "constant" ? null : (
          <div className="field">
            <label className="field__label" htmlFor={`${id}-hide`}>
              {t("dashboards.variables.hide")}
            </label>
            <Select
              id={`${id}-hide`}
              value={variable.hide ?? ""}
              onChange={(next) => onChange({ hide: VARIABLE_HIDE.find((hide) => hide === next) })}
            >
              <option value="">{t("dashboards.variables.hide.none")}</option>
              <option value="label">{t("dashboards.variables.hide.label")}</option>
              <option value="variable">{t("dashboards.variables.hide.variable")}</option>
            </Select>
          </div>
        )}
      </div>
      {variable.type === "custom" || variable.type === "interval" ? (
        <TextField
          label={t("dashboards.variables.values")}
          hint={
            variable.type === "interval"
              ? t("dashboards.variables.intervalHint")
              : t("dashboards.variables.valuesHint")
          }
          value={valuesText}
          onValueChange={(text) => {
            // The text stays as typed; a trailing comma is the start of the next value.
            setValuesText(text);
            onChange({
              options: text
                .split(",")
                .map((v) => v.trim())
                .filter((v) => v !== ""),
            });
          }}
          autoComplete="off"
        />
      ) : null}
      {variable.type === "query" ? (
        <>
          <div className="field">
            <label className="field__label" htmlFor={`${id}-ds`}>
              {t("dashboards.editor.datasource")}
            </label>
            <Select
              id={`${id}-ds`}
              value={variable.datasourceId ?? ""}
              onChange={(choice) => {
                const next = datasources.data?.find((d) => d.id === choice);
                onChange({
                  datasourceId: choice,
                  query: emptyQuery(next?.kind ?? ""),
                });
              }}
            >
              <option value="">{t("dashboards.editor.pickDatasource")}</option>
              {(datasources.data ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          </div>
          {datasource?.kind === "prometheus" ? (
            <PrometheusHelperForm
              query={variable.query}
              onChange={(query) => onChange({ query })}
            />
          ) : null}
          {datasource === undefined || helperOf(variable.query) !== null ? null : (
            <QueryEditor
              orgId={orgId}
              datasource={datasource}
              query={variable.query}
              onChange={(query) => onChange({ query })}
            />
          )}
          {datasource === undefined ? null : (
            <ValuesFromEditor
              orgId={orgId}
              kind={datasource.kind}
              valuesFrom={variable.valuesFrom}
              onChange={(valuesFrom) => onChange({ valuesFrom })}
            />
          )}
          {variable.valuesFrom === undefined ? (
            <p className="field__hint">{t("dashboards.variables.queryHint")}</p>
          ) : null}
          {datasource === undefined ? null : (
            <>
              <QueryVariableOptions
                variable={variable}
                regexError={regexError}
                onChange={onChange}
              />
              <VariablePreview
                orgId={orgId}
                variable={variable}
                kind={datasource.kind}
                timeRange={timeRange}
                values={values}
                dashboardId={dashboardId}
                onRegexError={setRegexError}
              />
            </>
          )}
        </>
      ) : null}
      {variable.type === "datasource" ? (
        <DatasourceVariableForm
          orgId={orgId}
          dashboardId={dashboardId}
          variable={variable}
          timeRange={timeRange}
          regexError={regexError}
          onRegexError={setRegexError}
          onChange={onChange}
        />
      ) : null}
      {variable.type === "adhoc" ? (
        <AdhocVariableForm
          orgId={orgId}
          variable={variable}
          room={filterRoom - storedFilters(variable.current).length}
          onChange={onChange}
        />
      ) : null}
      {variable.type === "switch" ? (
        <SwitchVariableForm variable={variable} onChange={onChange} />
      ) : null}
      {variable.type === "custom" || variable.type === "query" ? (
        <Checkbox
          checked={variable.multi === true}
          onChange={(event) => {
            const multi = event.currentTarget.checked;
            onChange({
              multi,
              current: opensAll
                ? multi
                  ? [ALL_VALUE]
                  : ALL_VALUE
                : multi
                  ? currentValues(variable)
                  : (currentValue(variable) ?? ""),
            });
          }}
          label={t("dashboardTools.variables.multi")}
        />
      ) : null}
      {variable.type === "custom" || variable.type === "query" ? (
        <>
          <Checkbox
            checked={variable.allowCustom === true}
            onChange={(event) => onChange({ allowCustom: event.currentTarget.checked })}
            label={t("dashboards.variables.allowCustom")}
          />
          <AllOptionEditor variable={variable} onChange={onChange} />
        </>
      ) : null}
      {(variable.type === "custom" || variable.type === "query") && variable.multi === true ? (
        <Checkbox
          checked={variable.allByDefault === true}
          onChange={(event) => onChange({ allByDefault: event.currentTarget.checked })}
          label={t("dashboardTools.variables.allByDefault")}
        />
      ) : null}
      {variable.type === "constant" ? (
        <TextField
          label={t("dashboards.variables.constantValue")}
          hint={t("dashboards.variables.constantHint")}
          value={currentValue(variable) ?? ""}
          onValueChange={(current) => onChange({ current })}
          autoComplete="off"
        />
      ) : opensAll || OWN_DEFAULT.has(variable.type) ? null : variable.multi === true ? (
        <TextField
          label={t("dashboards.variables.default")}
          hint={t("dashboardTools.variables.multiDefaultHint")}
          value={defaultText}
          onValueChange={(text) => {
            setDefaultText(text);
            onChange({ current: parseTags(text) });
          }}
          autoComplete="off"
        />
      ) : (
        <TextField
          label={t("dashboards.variables.default")}
          value={currentValue(variable) ?? ""}
          onValueChange={(current) => onChange({ current })}
          autoComplete="off"
        />
      )}
      <div className="variable-editor__actions">
        <button
          type="button"
          className="button button--ghost button--small"
          // aria-disabled, not disabled: focus stays on the button after a move to the edge.
          aria-disabled={onMoveUp === undefined}
          data-move="up"
          onClick={onMoveUp}
          aria-label={t("dashboards.variables.moveUp", { name: variable.name })}
        >
          <Icon name="arrowUp" />
        </button>
        <button
          type="button"
          className="button button--ghost button--small"
          aria-disabled={onMoveDown === undefined}
          data-move="down"
          onClick={onMoveDown}
          aria-label={t("dashboards.variables.moveDown", { name: variable.name })}
        >
          <Icon name="arrowDown" />
        </button>
        <button
          type="button"
          className="button button--ghost button--small"
          onClick={onDuplicate}
          aria-label={t("dashboards.variables.duplicateNamed", { name: variable.name })}
        >
          {t("dashboards.editor.duplicate")}
        </button>
        <button type="button" className="button button--ghost" onClick={onRemove}>
          {t("dashboards.variables.remove", { name: variable.name })}
        </button>
      </div>
    </section>
  );
}
