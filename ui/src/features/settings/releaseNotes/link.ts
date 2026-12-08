/**
 * Links of the release notes into the built-in handbook. The build writes them as
 * `handbook:<slug>#<anchor>` (./parse.ts); the About page reads them back here. Its own module, so
 * the page does not load the Markdown parser for it.
 */

export const HANDBOOK_SCHEME = "handbook:";

/** The page and section a link of the notes names, or null for any other link. */
export function readHandbookHref(href: string): { page: string; section?: string } | null {
  if (!href.startsWith(HANDBOOK_SCHEME)) return null;
  const [page = "", section = ""] = href.slice(HANDBOOK_SCHEME.length).split("#");
  if (page === "") return null;
  return section === "" ? { page } : { page, section };
}
