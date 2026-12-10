export interface TopLevelItem {
  prelude: string;
  body: string | null;
}

export function topLevel(css: string): TopLevelItem[];
export function declaredOrder(css: string): string[];
export function checkSheet(
  file: string,
  css: string,
  order: readonly string[],
  parent?: string,
): string[];
export function linkedSheets(html: string): string[];
export function checkBundle(dist: string, source: string): string[];
