import { type InfiniteData, type QueryKey, useInfiniteQuery } from "@tanstack/react-query";
import type { ListPage } from "../api";

/**
 * A server list read page by page (`Page<T>` with an opaque cursor); "Show more" loads the next
 * page and the items of all loaded pages are shown together.
 */
export function usePagedList<P extends ListPage<unknown>>(
  queryKey: QueryKey,
  fetchPage: (cursor: string | undefined) => Promise<P>,
  enabled = true,
  /** Keeps the last list on screen while a new search loads, instead of a loading line. */
  keepPrevious = false,
) {
  const query = useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => fetchPage(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled,
    placeholderData: (previous: InfiniteData<P, string | undefined> | undefined) =>
      keepPrevious ? previous : undefined,
  });
  type T = P["items"][number];
  const items: T[] | undefined = query.data?.pages.flatMap((page) => page.items);
  return {
    query,
    /** The loaded items as picker options, with the paging a picker needs. */
    picker: (option: (item: T) => { id: string; label: string }) => ({
      options: items?.map(option),
      error: query.error,
      onRetry: () => void query.refetch(),
      hasMore: query.hasNextPage,
      onMore: () => void query.fetchNextPage(),
      loadingMore: query.isFetchingNextPage,
    }),
    items,
    /** The first page, for what a list route answers next to its items (counts). */
    firstPage: query.data?.pages[0],
    hasMore: query.hasNextPage,
    loadMore: () => void query.fetchNextPage(),
    loadingMore: query.isFetchingNextPage,
  };
}
