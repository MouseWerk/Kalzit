import { useQuery } from "@tanstack/react-query";
import { useOrgPermissions } from "../../org/useOrg";
import { datasourcesQuery, sourceAccess } from "./api";

/** The name of each data source the caller can see, by id (the same list as `useSourceKinds`). */
export function useSourceNames(orgId: string | undefined): (id: string) => string | undefined {
  const sources = useQuery({ ...datasourcesQuery(orgId ?? ""), enabled: orgId !== undefined });
  const names = new Map((sources.data ?? []).map((source) => [source.id, source.name]));
  return (id) => names.get(id);
}

/**
 * The kind of each data source the caller can see, by id, for deciding whether a stored query
 * has anything to run. A source missing here (not visible, or the list still loading) has no
 * kind; `hasQuery` then reads the query's own fields.
 */
export function useSourceKinds(orgId: string | undefined): (id: string) => string | undefined {
  const sources = useQuery({ ...datasourcesQuery(orgId ?? ""), enabled: orgId !== undefined });
  const kinds = new Map((sources.data ?? []).map((source) => [source.id, source.kind]));
  return (id) => kinds.get(id);
}

/**
 * Whether the caller may see a data source's own words, such as the text of its errors: read or
 * query rights on it (Panels.dc.html, frame 3). A source missing here (not visible to the caller,
 * or the list still loading) does not show them.
 */
export function useSourceReadable(orgId: string | undefined): (id: string) => boolean {
  const permissions = useOrgPermissions();
  const sources = useQuery({ ...datasourcesQuery(orgId ?? ""), enabled: orgId !== undefined });
  const readable = new Set(
    (sources.data ?? [])
      .filter((source) => {
        const access = sourceAccess(source.access, permissions);
        return access.read || access.query;
      })
      .map((source) => source.id),
  );
  return (id) => readable.has(id);
}
