import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useState } from "react";
import { Button } from "../../../components/Button";
import { Input } from "../../../components/Field";
import { Notice } from "../../../components/Notice";
import { Skeleton } from "../../../components/Skeleton";
import { TabPanel, Tabs } from "../../../components/Tabs";
import {
  fetchRows,
  type GroupLevel,
  goneCauseOf,
  type HeldRef,
  type HeldRows,
  type HeldRowsRequest,
  type HeldTable as TableName,
} from "../../../features/datasources/heldResults";
import { errorReason, reasonText } from "../../../features/datasources/reasons";
import { useI18n } from "../../../i18n/i18n";
import { isComposingKey } from "../../../lib/ime";
import { nodeCaption } from "../adapter";
import { type GroupWords, groupName } from "./heldView";
import "../../panels.css";
import "../graph.css";
import "./held.css";

/** Rows of one page (the server's default). */
export const PAGE_ROWS = 50;
const ROWS_KEY = "graph-held-rows";
const SEARCH_SETTLE_MS = 300;

/** What the nodes or edges table is narrowed to: one group, or one bundle. */
type Scope = { group: string } | { between: [string, string] } | null;

/**
 * The tables of a held result (board Graph087, frame 14; D17): its groups as a tree, its nodes,
 * its edges and its bundles, each worked out on the server and read a page at a time. Opening a
 * row of the tree shows its next level below it; a group's nodes or a bundle's edges open the
 * other tables narrowed to them. Nothing here changes what the canvas draws.
 */
export function HeldTable({
  held,
  levels,
  expand,
  caption,
  words,
  title,
  name,
  onLost,
}: {
  held: HeldRef;
  levels: readonly GroupLevel[];
  /** Groups open in the tree at first: those divided or open on the canvas. */
  expand: readonly string[];
  caption: string;
  words: GroupWords;
  title: string;
  /** The name of a group by its id, for the narrowed tables. */
  name: (group: string) => string;
  onLost: (error: Error) => void;
}) {
  const { t } = useI18n();
  const idBase = useId();
  const [table, setTable] = useState<TableName>("groups");
  const [open, setOpen] = useState<readonly string[]>(expand);
  const [scope, setScope] = useState<Scope>(null);
  const [sort, setSort] = useState<{ by: string; desc: boolean } | null>(null);
  const [offset, setOffset] = useState(0);
  const [text, setText] = useState("");
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(text.trim()), SEARCH_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [text]);
  // Another table, search or narrowing starts at its first page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: these start the page over
  useEffect(() => setOffset(0), [table, settled, scope, sort, open, levels]);

  const narrowed = table === "nodes" || table === "edges";
  const body: HeldRowsRequest = {
    table,
    levels,
    ...(table === "groups" || table === "bundles" ? { expand: open } : {}),
    ...(narrowed && scope !== null && "group" in scope ? { group: scope.group } : {}),
    ...(table === "edges" && scope !== null && "between" in scope
      ? { between: scope.between }
      : {}),
    ...(narrowed && settled !== "" ? { text: settled } : {}),
    ...(narrowed && sort !== null ? { sort } : {}),
    offset,
    limit: PAGE_ROWS,
  };
  const rows = useQuery({
    queryKey: [ROWS_KEY, held.orgId, held.resultId, body],
    queryFn: ({ signal }) => fetchRows(held, body, signal),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    // The page on screen stays until the next one is there.
    placeholderData: (previous) => previous,
  });
  const lost = rows.error !== null && goneCauseOf(rows.error) !== null ? rows.error : null;
  useEffect(() => {
    if (lost !== null) onLost(lost);
  }, [lost, onLost]);

  function show(next: TableName, nextScope: Scope) {
    setScope(nextScope);
    setSort(null);
    setText("");
    setSettled("");
    setTable(next);
  }

  const tabs = [
    { key: "groups" as const, label: t("graphCanvas.held.table.groups") },
    { key: "nodes" as const, label: t("graphCanvas.held.table.nodes") },
    { key: "edges" as const, label: t("graphCanvas.held.table.edges") },
    { key: "bundles" as const, label: t("graphCanvas.held.table.bundles") },
  ];
  const data = rows.data?.table === table ? rows.data : undefined;
  return (
    <div className="graph-held-table">
      <Tabs
        label={t("graphCanvas.held.table.label", { title })}
        idBase={idBase}
        tabs={tabs}
        value={table}
        onChange={(next) => show(next, null)}
      />
      <TabPanel idBase={idBase} value={table}>
        {narrowed ? (
          <div className="graph-held-table__bar">
            {scope === null ? null : (
              <p className="graph-held__hint">
                {"group" in scope
                  ? t("graphCanvas.held.table.inGroup", { name: name(scope.group) })
                  : t("graphCanvas.held.table.inBundle", {
                      from: name(scope.between[0]),
                      to: name(scope.between[1]),
                    })}{" "}
                <Button size="small" variant="ghost" onClick={() => setScope(null)}>
                  {t("graphCanvas.held.table.all")}
                </Button>
              </p>
            )}
            <Input
              type="search"
              aria-label={t("graphCanvas.held.table.search")}
              placeholder={t("graphCanvas.held.table.search")}
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && text !== "" && !isComposingKey(event)) {
                  event.stopPropagation();
                  setText("");
                }
              }}
            />
          </div>
        ) : null}
        {data === undefined ? (
          rows.error === null ? (
            <Skeleton variant="panel" className="panel-skeleton" />
          ) : (
            <Notice tone="danger">
              {reasonText(t, errorReason(rows.error) ?? { reason: "" }) ??
                t("graphCanvas.held.table.failed")}
            </Notice>
          )
        ) : (
          <>
            <Rows
              rows={data}
              caption={caption}
              words={words}
              name={name}
              title={title}
              sort={sort}
              onSort={(by) =>
                setSort((s) =>
                  s?.by === by ? { by, desc: !s.desc } : { by, desc: by === "degree" },
                )
              }
              onToggle={(id) =>
                setOpen((list) =>
                  list.includes(id)
                    ? list.filter((g) => g !== id && !g.startsWith(`${id}/`))
                    : [...list, id],
                )
              }
              onNodes={(group) => show("nodes", { group })}
              onEdges={(from, to) => show("edges", { between: [from, to] })}
            />
            <Pager
              offset={offset}
              shown={data.rows.length}
              total={data.total}
              next={data.next}
              onPage={setOffset}
            />
          </>
        )}
      </TabPanel>
    </div>
  );
}

function Rows({
  rows,
  caption,
  words,
  name,
  title,
  sort,
  onSort,
  onToggle,
  onNodes,
  onEdges,
}: {
  rows: HeldRows;
  caption: string;
  words: GroupWords;
  name: (group: string) => string;
  title: string;
  sort: { by: string; desc: boolean } | null;
  onSort: (by: string) => void;
  onToggle: (group: string) => void;
  onNodes: (group: string) => void;
  onEdges: (from: string, to: string) => void;
}) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  const share = new Intl.NumberFormat(language, { style: "percent", maximumFractionDigits: 1 });
  const pathName = (path: readonly string[]) => {
    const last = path.at(-1);
    return last === undefined ? "" : name(last);
  };
  const head = (by: string, label: string) => (
    <th
      scope="col"
      aria-sort={sort?.by !== by ? undefined : sort.desc ? "descending" : "ascending"}
    >
      <Button size="small" variant="ghost" onClick={() => onSort(by)}>
        {label}
      </Button>
    </th>
  );
  const tableCaption = <caption className="graph-table__caption">{title}</caption>;
  if (rows.rows.length === 0) {
    return <p className="graph-held__hint">{t("graphCanvas.held.table.empty")}</p>;
  }
  switch (rows.table) {
    case "groups":
      return (
        <table className="graph-table__table graph-held-table__table">
          {tableCaption}
          <thead>
            <tr>
              <th scope="col">{t("graphCanvas.held.table.group")}</th>
              <th scope="col">{t("graphCanvas.held.table.nodeCount")}</th>
              <th scope="col">{t("graphCanvas.held.table.share")}</th>
              <th scope="col">{t("graphCanvas.held.table.inner")}</th>
              <th scope="col" title={t("graphCanvas.held.table.outerHint")}>
                {t("graphCanvas.held.table.outer")}
              </th>
              <th scope="col">
                <span className="visually-hidden">{t("graphCanvas.held.table.actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.rows.map((row) => (
              <tr key={row.id}>
                <th
                  scope="row"
                  className="graph-held-table__group"
                  data-depth={Math.min(row.depth, 2)}
                >
                  {row.hasNext ? (
                    <Button
                      size="small"
                      variant="ghost"
                      aria-expanded={row.expanded}
                      onClick={() => onToggle(row.id)}
                    >
                      {groupName(row, words)}
                    </Button>
                  ) : (
                    groupName(row, words)
                  )}
                </th>
                <td className="graph-table__number">{number.format(row.nodes)}</td>
                <td className="graph-table__number">{share.format(row.share)}</td>
                <td className="graph-table__number">{number.format(row.innerEdges)}</td>
                <td className="graph-table__number">{number.format(row.outerEdges)}</td>
                <td>
                  <Button size="small" variant="ghost" onClick={() => onNodes(row.id)}>
                    {t("graphCanvas.held.table.showNodes")}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      );
    case "nodes":
      return (
        <table className="graph-table__table graph-held-table__table">
          {tableCaption}
          <thead>
            <tr>
              {head(caption === "" ? "id" : `p:${caption}`, t("graphCanvas.held.table.name"))}
              {head("label", t("graphCanvas.held.table.labels"))}
              {head("group", t("graphCanvas.held.table.group"))}
              {head("degree", t("graphCanvas.held.table.degree"))}
            </tr>
          </thead>
          <tbody>
            {rows.rows.map((row) => (
              <tr key={row.node.id}>
                <th scope="row">{nodeCaption(row.node, caption)}</th>
                <td>{row.node.labels.join(", ")}</td>
                <td>{pathName(row.path)}</td>
                <td className="graph-table__number">{number.format(row.degree)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      );
    case "edges": {
      const ends = new Map(rows.ends.map((n) => [n.id, nodeCaption(n, caption)]));
      return (
        <table className="graph-table__table graph-held-table__table">
          {tableCaption}
          <thead>
            <tr>
              {head("type", t("graphCanvas.held.table.type"))}
              {head("from", t("graphCanvas.held.table.from"))}
              {head("to", t("graphCanvas.held.table.to"))}
              <th scope="col">{t("graphCanvas.held.table.fromGroup")}</th>
              <th scope="col">{t("graphCanvas.held.table.toGroup")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.rows.map((row) => (
              <tr key={row.edge.id}>
                <th scope="row">{row.edge.type}</th>
                <td>{ends.get(row.edge.from) ?? row.edge.from}</td>
                <td>{ends.get(row.edge.to) ?? row.edge.to}</td>
                <td>{pathName(row.fromPath)}</td>
                <td>{pathName(row.toPath)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      );
    }
    case "bundles":
      return (
        <table className="graph-table__table graph-held-table__table">
          {tableCaption}
          <thead>
            <tr>
              <th scope="col">{t("graphCanvas.held.table.fromGroup")}</th>
              <th scope="col">{t("graphCanvas.held.table.toGroup")}</th>
              <th scope="col">{t("graphCanvas.held.table.edgeCount")}</th>
              <th scope="col">
                <span className="visually-hidden">{t("graphCanvas.held.table.actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.rows.map((row) => (
              <tr key={`${row.from}\u0000${row.to}`}>
                <th scope="row">{name(row.from)}</th>
                <td>{name(row.to)}</td>
                <td className="graph-table__number">{number.format(row.edges)}</td>
                <td>
                  <Button size="small" variant="ghost" onClick={() => onEdges(row.from, row.to)}>
                    {t("graphCanvas.held.table.showEdges")}
                  </Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      );
  }
}

/** "1 bis 50 von 431.600" with the steps to the page before and after. */
function Pager({
  offset,
  shown,
  total,
  next,
  onPage,
}: {
  offset: number;
  shown: number;
  total: number;
  next: number | undefined;
  onPage: (offset: number) => void;
}) {
  const { t, language } = useI18n();
  const number = new Intl.NumberFormat(language);
  if (offset === 0 && next === undefined) return null;
  return (
    <div className="graph-held-table__pager">
      <span className="graph-held__hint">
        {t("graphCanvas.held.table.page", {
          from: number.format(offset + 1),
          to: number.format(offset + shown),
          total: number.format(total),
        })}
      </span>
      <Button
        size="small"
        variant="ghost"
        disabled={offset === 0}
        onClick={() => onPage(Math.max(0, offset - PAGE_ROWS))}
      >
        {t("graphCanvas.held.table.previous")}
      </Button>
      <Button
        size="small"
        variant="ghost"
        disabled={next === undefined}
        onClick={() => next !== undefined && onPage(next)}
      >
        {t("graphCanvas.held.table.next")}
      </Button>
    </div>
  );
}
