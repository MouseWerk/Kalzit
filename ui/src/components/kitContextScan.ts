import { readdirSync, readFileSync, statSync } from "node:fs";
import { relative, resolve } from "node:path";

/**
 * Finds context menus of their own outside the kit (kit.test.ts, board ContextMenus086, D1): a
 * right click is handled only by `useContextTrigger` and `ContextMenu`
 * (components/ContextMenu.tsx), so every menu at the pointer has the same keys, placement,
 * touch and the same cases left to the browser. Plain Node, like kitScan.ts.
 */

/** The kit module that owns the right click. */
export const CONTEXT_MENU_MODULE = "components/ContextMenu.tsx";

/** Comment lines and JSX comments, whose words are prose. */
function withoutComments(source: string): string {
  return source
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

/** Whether a module handles the right click itself: an `onContextMenu` or a "contextmenu" listener. */
export function handlesContextMenu(source: string): boolean {
  return /\bonContextMenu\b|["'`]contextmenu["'`]/.test(withoutComments(source));
}

function modules(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = resolve(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "test" ? [] : modules(path);
    }
    return /\.tsx?$/.test(name) && !/\.(test|d)\.tsx?$/.test(name) ? [path] : [];
  });
}

/** The modules below `src` (paths relative to it) that handle the right click outside the kit. */
export function ownContextMenus(src: string): string[] {
  return modules(src)
    .map((path) => [relative(src, path).replaceAll("\\", "/"), path] as const)
    .filter(([name]) => name !== CONTEXT_MENU_MODULE)
    .filter(([, path]) => handlesContextMenu(readFileSync(path, "utf8")))
    .map(([name]) => name)
    .sort();
}
