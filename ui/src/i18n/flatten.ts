/**
 * A catalog file as the app reads it: flat, `{ "admin.users.title": "Users", ... }`. The build
 * stores each file as a tree of its key segments instead (`nestCatalog` in
 * scripts/i18n-split.mjs, the plugin `i18nCatalogs`), which leaves out the repeated prefixes and
 * makes the catalogs about a tenth smaller gzip-compressed; this gives the flat object back, in
 * the file's order. A child named "" is the text of the key its parent spells (a key that is also
 * the prefix of others); "|" ends a segment's name where the tree needs a second child of that
 * name to keep the order, or where a number would be sorted first. A flat object passes as it is.
 */
export function flatten<T extends object>(tree: T): T {
  const out: Record<string, string> = {};
  const walk = (node: object, prefix: string) => {
    for (const [name, value] of Object.entries(node)) {
      const segment = name.split("|")[0] ?? name;
      const key = name === "" ? prefix : prefix === "" ? segment : `${prefix}.${segment}`;
      if (typeof value === "string") {
        out[key] = value;
      } else if (typeof value === "object" && value !== null) {
        walk(value, key);
      }
    }
  };
  walk(tree, "");
  return out as T;
}
