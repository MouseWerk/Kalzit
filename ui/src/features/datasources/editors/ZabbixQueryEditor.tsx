import { useId } from "react";
import { Checkbox } from "../../../components/Checkbox";
import { Field } from "../../../components/Field";
import { Hint } from "../../../components/Hint";
import { Select } from "../../../components/Select";
import { TextField } from "../../../components/TextField";
import { useI18n } from "../../../i18n/i18n";
import { parseZabbixQuery, ZABBIX_HISTORY_TYPES, type ZabbixQuery } from "../queryKinds";
import type { QueryEditorProps } from "./QueryEditor";
import "./editors.css";
import "./sourceEditors.css";

type FindBy = "key" | "itemid";

/** How the query finds its item: by ID when it names one, else by key. */
export function findBy(query: ZabbixQuery): FindBy {
  return query.itemid !== undefined && query.key === undefined ? "itemid" : "key";
}

/** The query without empty fields, as it is sent. */
export function cleanZabbixQuery(next: ZabbixQuery, by: FindBy): ZabbixQuery {
  const clean: ZabbixQuery = {};
  if (by === "itemid") {
    clean.itemid = next.itemid ?? "";
  } else {
    clean.key = next.key ?? "";
    if (next.host !== undefined && next.host.trim() !== "") {
      clean.host = next.host;
    }
  }
  if (next.history !== undefined) {
    clean.history = next.history;
  }
  if (next.latest === true) {
    clean.latest = true;
  }
  return clean;
}

/**
 * Zabbix: the history of items through Zabbix's API, found by item key (on one host, or every
 * host with that key) or by item ID. Kalzit calls only `item.get` and `history.get` for it.
 */
export function ZabbixQueryEditor({ query, onChange, label }: QueryEditorProps) {
  const { t } = useI18n();
  const id = useId();
  const value = parseZabbixQuery(query);
  const by = findBy(value);
  const update = (next: ZabbixQuery, nextBy: FindBy = by) =>
    onChange(cleanZabbixQuery(next, nextBy));

  return (
    <fieldset className="query-editor source-query">
      <legend className="visually-hidden">{label ?? t("datasources.editor.label")}</legend>
      <Field id={`${id}-by`} label={t("datasources.editor.zabbix.findBy")}>
        <Select value={by} onChange={(next) => update(value, next as FindBy)}>
          <option value="key">{t("datasources.editor.zabbix.byKey")}</option>
          <option value="itemid">{t("datasources.editor.zabbix.byItemid")}</option>
        </Select>
      </Field>
      {by === "key" ? (
        <>
          <TextField
            label={t("datasources.editor.zabbix.key")}
            value={value.key ?? ""}
            onValueChange={(key) => update({ ...value, key })}
            hint={t("datasources.editor.zabbix.keyHint")}
            placeholder="system.cpu.load[all,avg1]"
            autoComplete="off"
            spellCheck={false}
            mono
          />
          <TextField
            label={t("datasources.editor.zabbix.host")}
            value={value.host ?? ""}
            onValueChange={(host) => update({ ...value, host })}
            hint={t("datasources.editor.zabbix.hostHint")}
            autoComplete="off"
            spellCheck={false}
            mono
          />
        </>
      ) : (
        <TextField
          label={t("datasources.editor.zabbix.itemid")}
          value={value.itemid ?? ""}
          onValueChange={(itemid) => update({ ...value, itemid })}
          hint={t("datasources.editor.zabbix.itemidHint")}
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          mono
        />
      )}
      <Field id={`${id}-history`} label={t("datasources.editor.zabbix.history")}>
        <Select
          value={value.history === undefined ? "" : String(value.history)}
          onChange={(next) => {
            const { history: _, ...rest } = value;
            update(next === "" ? rest : { ...rest, history: Number(next) });
          }}
        >
          <option value="">{t("datasources.editor.zabbix.historyAuto")}</option>
          {ZABBIX_HISTORY_TYPES.map((type) => (
            <option key={type} value={String(type)}>
              {t(`datasources.editor.zabbix.historyType.${type}`)}
            </option>
          ))}
        </Select>
      </Field>
      <Checkbox
        checked={value.latest === true}
        onChange={(event) => update({ ...value, latest: event.currentTarget.checked })}
        label={t("datasources.editor.zabbix.latest")}
        description={t("datasources.editor.zabbix.latestHint")}
      />
      <Hint>{t("datasources.editor.zabbix.hint")}</Hint>
    </fieldset>
  );
}
