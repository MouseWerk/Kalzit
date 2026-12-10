import type { Plugin } from "vite";

type Texts = Record<string, string>;
export type Catalogs = Record<string, { start: Map<string, Texts>; area: Map<string, Texts> }>;

export interface ModuleInfo {
  imports: Set<string>;
  lazy: { target: string; start: number; end: number }[];
  unresolved: string[];
  strings: string[];
  templates: string[][];
}

export interface Analysis {
  graph: Map<string, ModuleInfo>;
  usage: Map<string, Set<string>>;
  start: Set<string>;
  startKeys: Set<string>;
  startFamilies: string[];
  gates: Record<string, string[]>;
  areas: Set<string>;
  unresolved: string[];
}

export const UI_ROOT: string;
export const SRC: string;
export const I18N: string;
export const LANGUAGES: string[];
export const ENTRY: string;

export function readSources(src?: string): Map<string, string>;
export function resolveImport(
  names: { has(name: string): boolean },
  from: string,
  specifier: string,
): string | undefined;
export function moduleGraph(files: ReadonlyMap<string, string>): Map<string, ModuleInfo>;
export function staticClosure(
  graph: ReadonlyMap<string, ModuleInfo>,
  roots: readonly string[],
): Set<string>;
export function keyMatcher(
  keys: Iterable<string>,
): (strings: readonly string[], templates: readonly (readonly string[])[]) => Set<string>;
export function areaOfKey(key: string, areas: ReadonlySet<string>): string;
export function readCatalogs(i18n?: string): Catalogs;
export function analyze(input?: {
  files?: ReadonlyMap<string, string>;
  catalogs?: Catalogs;
}): Analysis;
export function expectedFiles(result: Analysis, catalogs: Catalogs): Map<string, string>;
export function presentFiles(i18n?: string): Map<string, string>;
export function differences(
  expected: ReadonlyMap<string, string>,
  present: ReadonlyMap<string, string>,
): string[];
export function i18nGates(options?: { src?: string }): Plugin;
export function i18nCatalogs(): Plugin;
export function nestCatalog(texts: Readonly<Record<string, string>>): object;
export function loadTimeLookups(input?: {
  files?: ReadonlyMap<string, string>;
  result?: Pick<Analysis, "graph" | "gates" | "start">;
}): string[];
export function gateImports(
  code: string,
  name: string,
  gates: Readonly<Record<string, readonly string[]>>,
  names: { has(name: string): boolean },
): string | null;
