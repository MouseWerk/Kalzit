// The areas' catalogs: every key no module of the first page load uses lives in its area's file
// (`<lang>/<area>.json`) and loads with the modules that use it, not with the language chunk every
// page waits for (owner decision of 2026-12-09). scripts/i18n-split.mjs (npm run i18n:split)
// decides by where each key is used and writes gates.json: the areas each module loaded with
// import() needs. The build loads those imports together with `loadAreas` (the plugin `i18nGates`
// in the same script), so a lazy page renders only once its texts are in the catalogs. Their keys
// are part of `MessageKey` like all others; i18n.ts merges an area into the loaded catalogs
// (`loadArea`).
import { AREAS, type AreaMessages, START_FAMILIES, START_ONLY_AREAS } from "./areas";
import { flatten } from "./flatten";

export type DeferredMessages = AreaMessages;

export const DEFERRED_AREAS = AREAS;
export type DeferredArea = (typeof DEFERRED_AREAS)[number];

type Messages = Record<string, string>;

// One chunk per area and language (`i18n-<lang>-<area>` in the bundle, vite.config.ts), fetched
// when the area is first needed in that language. The start catalogs sit in a folder of their own
// (`<lang>/start/`), which these patterns do not reach.
const GERMAN = import.meta.glob<Messages>("./de/*.json", { import: "default" });
const ENGLISH = import.meta.glob<Messages>("./en/*.json", { import: "default" });

function loader(
  files: Record<string, () => Promise<Messages>>,
  path: string,
): () => Promise<Messages> {
  const load = files[path];
  if (load === undefined) {
    throw new Error(`no catalog ${path}`);
  }
  // The bundle holds the file as a tree of its key segments (flatten.ts).
  return () => load().then(flatten);
}

/** One chunk per area and language, fetched when the area is first shown in that language. */
export const AREA_LOADERS = Object.fromEntries(
  AREAS.map((area) => [
    area,
    {
      de: loader(GERMAN, `./de/${area}.json`),
      en: loader(ENGLISH, `./en/${area}.json`),
    },
  ]),
) as Record<DeferredArea, Record<"de" | "en", () => Promise<Messages>>>;

const AREA_NAMES: ReadonlySet<string> = new Set(AREAS);

/**
 * The area a key lives in: its first segment when that names an area, else core (areas.test.ts
 * holds every file to this, and scripts/i18n-split.mjs splits by it).
 */
export function areaOfKey(key: string): DeferredArea {
  const prefix = key.split(".")[0] ?? "";
  return (AREA_NAMES.has(prefix) ? prefix : "core") as DeferredArea;
}

/** Areas with nothing left to load: all their texts are in the start catalog. */
export const START_ONLY: ReadonlySet<string> = new Set(START_ONLY_AREAS);

const FAMILIES = START_FAMILIES.map((family) => {
  const parts = family.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${parts.join("[\\w.-]*")}$`);
});

/**
 * Whether a key belongs to a family the first page load spells at run time (areas.ts): all keys
 * of those are in the start catalog, so one it lacks does not exist, whatever is loaded.
 */
export function inStartFamily(key: string): boolean {
  return FAMILIES.some((family) => family.test(key));
}
