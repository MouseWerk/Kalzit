import arangodb from "../../assets/logos/arangodb.svg?raw";
import clickhouse from "../../assets/logos/clickhouse.svg?raw";
import couchbase from "../../assets/logos/couchbase.svg?raw";
import databricks from "../../assets/logos/databricks.svg?raw";
import elasticsearch from "../../assets/logos/elasticsearch.svg?raw";
import googlebigquery from "../../assets/logos/googlebigquery.svg?raw";
import influxdb from "../../assets/logos/influxdb.svg?raw";
import jaeger from "../../assets/logos/jaeger.svg?raw";
import jira from "../../assets/logos/jira.svg?raw";
import mariadb from "../../assets/logos/mariadb.svg?raw";
import mongodb from "../../assets/logos/mongodb.svg?raw";
import mysql from "../../assets/logos/mysql.svg?raw";
import neo4j from "../../assets/logos/neo4j.svg?raw";
import opensearch from "../../assets/logos/opensearch.svg?raw";
import postgresql from "../../assets/logos/postgresql.svg?raw";
import prometheus from "../../assets/logos/prometheus.svg?raw";
import redis from "../../assets/logos/redis.svg?raw";
import snowflake from "../../assets/logos/snowflake.svg?raw";
import sqlite from "../../assets/logos/sqlite.svg?raw";
import { Icon, type IconName } from "../../components/Icon";
import { hasMessage, type MessageKey, type Translate } from "../../i18n/i18n";
import {
  isPluginKind,
  KIND_FAMILIES,
  type KindFamily,
  kindFamily,
  kindMonogram,
} from "./kindFamilies";
import "./datasources.css";

export { isPluginKind, KIND_FAMILIES, type KindFamily, kindFamily, kindMonogram };

/**
 * How a data source kind is shown: the product's logo where there is one (Simple Icons files in
 * ui/src/assets/logos, see NOTICE.md there), used only to identify the data source, next to the
 * product name; otherwise a neutral line glyph for its family of data (kindFamilies.ts). A kind
 * added later only needs an entry in KIND_FAMILIES and, with a logo, in KIND_LOGOS; one without an
 * entry gets the generic glyph.
 */

/** The files as bundled: one filled path each on a 24 px box, read once at load. */
const LOGO_FILES = {
  arangodb,
  clickhouse,
  couchbase,
  databricks,
  elasticsearch,
  googlebigquery,
  influxdb,
  jaeger,
  jira,
  mariadb,
  mongodb,
  mysql,
  neo4j,
  opensearch,
  postgresql,
  prometheus,
  redis,
  snowflake,
  sqlite,
} as const;

export type LogoName = keyof typeof LOGO_FILES;

function pathOf(svg: string): string {
  return /<path d="([^"]+)"/.exec(svg)?.[1] ?? "";
}

export const LOGO_PATHS = Object.fromEntries(
  Object.entries(LOGO_FILES).map(([name, svg]) => [name, pathOf(svg)]),
) as Record<LogoName, string>;

/**
 * The logos per kind. A kind that serves two products (MySQL and MariaDB, Elasticsearch and
 * OpenSearch) shows both. SQL Server, Loki, Memgraph and TigerGraph have no file their owners allow to
 * be copied into another product, and Simple Icons' "Graphite" is another product than the metrics
 * store, so they keep the glyph (NOTICE.md).
 */
export const KIND_LOGOS: Readonly<Record<string, readonly LogoName[]>> = {
  postgres: ["postgresql"],
  mysql: ["mysql", "mariadb"],
  sqlite: ["sqlite"],
  clickhouse: ["clickhouse"],
  clickhouse_native: ["clickhouse"],
  prometheus: ["prometheus"],
  influxdb: ["influxdb"],
  mongodb: ["mongodb"],
  elasticsearch: ["elasticsearch", "opensearch"],
  opensearch: ["opensearch"],
  neo4j: ["neo4j"],
  bigquery: ["googlebigquery"],
  snowflake: ["snowflake"],
  databricks: ["databricks"],
  jaeger: ["jaeger"],
  redis: ["redis"],
  arangodb: ["arangodb"],
  couchbase: ["couchbase"],
  jira: ["jira"],
};

export function kindLogos(kind: string): readonly LogoName[] {
  return Object.hasOwn(KIND_LOGOS, kind) ? (KIND_LOGOS[kind] ?? []) : [];
}

/**
 * The glyph per family: icons of the one icon set (components/Icon.tsx), so they share its grid,
 * stroke and size with every other icon.
 */
const FAMILY_ICONS: Record<KindFamily, IconName> = {
  sql: "table",
  sqlFile: "fileTable",
  metrics: "activity",
  documents: "documents",
  search: "searchIndex",
  file: "file",
  http: "globe",
  graph: "network",
  issues: "checklist",
  plugin: "plugin",
  // A database cylinder, for kinds this UI does not know yet.
  generic: "dataSources",
};

/** The one-line summary of a kind for the picker, when this UI has one. */
export function kindSummary(t: Translate, kind: string): string | null {
  const key = `datasources.kinds.${kind}.summary`;
  return hasMessage(key) ? t(key as MessageKey) : null;
}

/**
 * The kind's logo, or its glyph, in a tile. Decorative: the kind's name always stands next to it,
 * so screen readers skip the mark. Logos keep their brand color on a light tile in every scheme
 * (several are dark blue and would vanish on dark); the contrast theme draws them in the text
 * color. Glyphs follow the text color.
 */
export function KindMark({
  kind,
  small = false,
  name,
}: {
  kind: string;
  small?: boolean;
  /** A plugin kind's name: its letters stand in the tile, where a built-in kind has its logo. */
  name?: string | undefined;
}) {
  const logos = kindLogos(kind);
  const size = small ? " kind-mark--small" : "";
  if (name !== undefined && isPluginKind(kind)) {
    return (
      <span className={`kind-mark${size}`} data-family="plugin" aria-hidden="true">
        <span className="kind-mark__letters">{kindMonogram(name)}</span>
      </span>
    );
  }
  if (logos.length > 0) {
    return (
      <span
        className={`kind-mark kind-mark--logo${size}`}
        data-logos={logos.length}
        aria-hidden="true"
      >
        {logos.map((name) => (
          <svg
            key={name}
            className="kind-logo"
            data-logo={name}
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
            focusable="false"
          >
            <path d={LOGO_PATHS[name]} />
          </svg>
        ))}
      </span>
    );
  }
  return (
    <span
      className={small ? "kind-mark kind-mark--small" : "kind-mark"}
      data-family={kindFamily(kind)}
      aria-hidden="true"
    >
      {/* Glyph and logo tiles look about equally full side by side: 24 px, 16 px when small. */}
      <Icon name={FAMILY_ICONS[kindFamily(kind)]} size={small ? undefined : "xl"} />
    </span>
  );
}

/** A kind's mark and its name, as a list shows it. */
export function KindLabel({ kind, name }: { kind: string; name: string }) {
  return (
    <span className="kind-label">
      <KindMark kind={kind} small name={name} />
      <span>{name}</span>
    </span>
  );
}
