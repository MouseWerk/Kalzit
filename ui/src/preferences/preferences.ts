import {
  queryOptions,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect } from "react";
import { expectShape, isRecord, request } from "../api/client";
import { getTargetLanguage, LANGUAGES, type Language, setLanguage } from "../i18n/i18n";
import { choiceFor, claimChoice, clearChoice, type LocalChoice } from "../lib/localChoice";
import {
  REGIONAL_FORMATS,
  type RegionalFormat,
  regionalFormatOf,
  setRegionalFormat,
} from "../lib/regionalFormat";
import { setTimeZone, setWeekStart, WEEK_STARTS, type WeekStart } from "../lib/timeSettings";
import {
  DARK_VARIANTS,
  type DarkVariant,
  getDarkVariant,
  getLightVariant,
  getTheme,
  LIGHT_VARIANTS,
  type LightVariant,
  setDarkVariant,
  setLightVariant,
  setTheme,
  THEMES,
  type Theme,
} from "../theme/theme";

/**
 * The signed-in user's preferences, stored on the server per user (`/api/me/preferences`,
 * docs/api/shell.md). Language, theme and the theme's light and dark variant left unset follow an
 * explicit choice made on the sign-in page, else the server's default; time zone left unset is
 * the browser's, week start Monday, regional format the organization's. Language and theme also
 * stay in the browser, so the next visit paints in them before the server answers.
 */

export { REGIONAL_FORMATS, type RegionalFormat, WEEK_STARTS, type WeekStart };

export interface StartDashboard {
  orgId: string;
  dashboardId: string;
  title: string;
}

export interface Preferences {
  language: Language | null;
  theme: Theme | null;
  /** The light variant (Light, Paper, Calcite) that the light mode and "System" show. */
  themeLight: LightVariant | null;
  /** The dark variant (Dark, Graphite, Night) that the dark mode and "System" show. */
  themeDark: DarkVariant | null;
  timeZone: string | null;
  weekStart: WeekStart | null;
  /** How dates and times are written; null follows the organization's default. */
  regionalFormat: RegionalFormat | null;
  startDashboard: StartDashboard | null;
  /** Whether tips show (help/tips.ts); on until the user turns them off. */
  showTips: boolean;
  /** The tips already shown, oldest first; each tip appears once. */
  seenTips: string[];
  defaults: { language: string; theme: string; themeLight: string; themeDark: string };
}

export interface PreferencesPatch {
  language?: Language | null;
  theme?: Theme | null;
  themeLight?: LightVariant | null;
  themeDark?: DarkVariant | null;
  timeZone?: string | null;
  weekStart?: WeekStart | null;
  regionalFormat?: RegionalFormat | null;
  startDashboard?: { orgId: string; dashboardId: string } | null;
  /** `null` turns tips on again (the default). */
  showTips?: boolean | null;
  /** Tips seen since: added to the stored list. `null` empties it, so every tip shows again. */
  seenTips?: string[] | null;
}

const oneOf = <T extends string>(options: readonly T[], value: unknown): T | null =>
  options.find((option) => option === value) ?? null;

function parsePreferences(value: unknown): value is Preferences {
  return isRecord(value) && isRecord(value.defaults);
}

function normalize(value: Preferences): Preferences {
  const start = value.startDashboard as unknown;
  return {
    language: oneOf(LANGUAGES, value.language),
    theme: oneOf(THEMES, value.theme),
    themeLight: oneOf(LIGHT_VARIANTS, value.themeLight),
    themeDark: oneOf(DARK_VARIANTS, value.themeDark),
    timeZone: typeof value.timeZone === "string" ? value.timeZone : null,
    weekStart: oneOf(WEEK_STARTS, value.weekStart),
    regionalFormat: regionalFormatOf(value.regionalFormat),
    startDashboard:
      isRecord(start) &&
      typeof start.orgId === "string" &&
      typeof start.dashboardId === "string" &&
      typeof start.title === "string"
        ? { orgId: start.orgId, dashboardId: start.dashboardId, title: start.title }
        : null,
    showTips: value.showTips !== false,
    seenTips: Array.isArray(value.seenTips)
      ? value.seenTips.filter((id): id is string => typeof id === "string")
      : [],
    defaults: {
      language: String(value.defaults.language ?? ""),
      theme: String(value.defaults.theme ?? ""),
      themeLight: String(value.defaults.themeLight ?? ""),
      themeDark: String(value.defaults.themeDark ?? ""),
    },
  };
}

export async function fetchPreferences(signal?: AbortSignal): Promise<Preferences> {
  return normalize(
    expectShape(
      await request("GET", "/api/me/preferences", undefined, { signal }),
      parsePreferences,
      "preferences",
    ),
  );
}

export async function updatePreferences(patch: PreferencesPatch): Promise<Preferences> {
  return normalize(
    expectShape(
      await request("PATCH", "/api/me/preferences", patch),
      parsePreferences,
      "preferences",
    ),
  );
}

export const PREFERENCES_KEY = "preferences";

/** The preferences of one account: keyed by its id, so they never answer for another one. */
export function preferencesQuery(userId: string) {
  return queryOptions({
    queryKey: [PREFERENCES_KEY, userId],
    queryFn: ({ signal }) => fetchPreferences(signal),
    staleTime: 60_000,
  });
}
/**
 * Applies what the preferences decide in the browser. Language, theme and its variants: the
 * account's preference; where there is none, for language and mode an explicit choice made in this
 * browser before signing in (`choice`, until it is adopted), else the server's default
 * (docs/api/shell.md).
 */
export function applyPreferences(preferences: Preferences, choice: LocalChoice = {}): void {
  const language =
    preferences.language ?? choice.language ?? oneOf(LANGUAGES, preferences.defaults.language);
  // Compared with where the language is heading, so a switch made before signing in that still
  // waits for its catalog does not land over the account's preference.
  if (language !== null && language !== getTargetLanguage()) {
    setLanguage(language);
  }
  const theme = preferences.theme ?? choice.theme ?? oneOf(THEMES, preferences.defaults.theme);
  if (theme !== null && theme !== getTheme()) {
    setTheme(theme);
  }
  const light = preferences.themeLight ?? oneOf(LIGHT_VARIANTS, preferences.defaults.themeLight);
  if (light !== null && light !== getLightVariant()) {
    setLightVariant(light);
  }
  const dark = preferences.themeDark ?? oneOf(DARK_VARIANTS, preferences.defaults.themeDark);
  if (dark !== null && dark !== getDarkVariant()) {
    setDarkVariant(dark);
  }
  setTimeZone(preferences.timeZone);
  setWeekStart(preferences.weekStart);
  setRegionalFormat(preferences.regionalFormat);
}

/** The explicit choice the server does not keep yet, as the patch that adopts it. */
export function adoptionPatch(
  preferences: Preferences,
  choice: LocalChoice,
): PreferencesPatch | null {
  const patch: PreferencesPatch = {};
  if (preferences.language === null && choice.language !== undefined) {
    patch.language = choice.language;
  }
  if (preferences.theme === null && choice.theme !== undefined) {
    patch.theme = choice.theme;
  }
  return Object.keys(patch).length === 0 ? null : patch;
}

/**
 * Loads the signed-in user's preferences and applies them whenever they change. A language or
 * theme chosen on the sign-in page becomes the user's preference where the server holds none
 * (one PATCH), so it is not lost to the server's default; values another user left in a shared
 * browser are never taken over (`lib/localChoice.ts`).
 */
export function usePreferencesSync(userId: string): void {
  const queryClient = useQueryClient();
  const query = useQuery(preferencesQuery(userId));
  // A change on its way has applied itself already; the answer of a fetch that started before it
  // must not put the old value back.
  const changing = useIsMutating({ mutationKey: [PREFERENCES_KEY, userId] }) > 0;
  useEffect(() => {
    if (query.data === undefined || changing) {
      return;
    }
    const choice = choiceFor(userId);
    applyPreferences(query.data, choice);
    const patch = adoptionPatch(query.data, choice);
    if (patch === null) {
      // Nothing (left) to adopt: the account has its own preferences, the choice was adopted
      // (the saved answer below comes back through here), or it belongs to another account.
      clearChoice();
      return;
    }
    // Claimed first, so a re-render while the answer is on its way sends nothing twice, and a
    // choice whose saving fails never passes to whoever signs in next.
    claimChoice(userId);
    updatePreferences(patch).then(
      (saved) => queryClient.setQueryData(preferencesQuery(userId).queryKey, saved),
      // Not saved: the choice stays this user's, and the next page view tries again.
      () => undefined,
    );
  }, [query.data, changing, queryClient, userId]);
}

/**
 * Changes preferences on the server. The change applies in the browser at once (language and
 * theme before the server answers); a refused change is taken back.
 */
export function usePreferenceChange(
  userId: string,
  options: {
    onSaved?: (patch: PreferencesPatch, previous: Preferences | undefined) => void;
    onFailed?: (error: unknown) => void;
  },
) {
  const queryClient = useQueryClient();
  const key = preferencesQuery(userId).queryKey;
  return useMutation({
    mutationKey: [PREFERENCES_KEY, userId],
    mutationFn: (patch: PreferencesPatch) => updatePreferences(patch),
    onMutate: async (patch) => {
      const previous = queryClient.getQueryData(key);
      // Applied at once, before anything is awaited.
      if (patch.language !== undefined && patch.language !== null) {
        setLanguage(patch.language);
      }
      if (patch.theme !== undefined && patch.theme !== null) {
        setTheme(patch.theme);
      }
      if (patch.themeLight !== undefined && patch.themeLight !== null) {
        setLightVariant(patch.themeLight);
      }
      if (patch.themeDark !== undefined && patch.themeDark !== null) {
        setDarkVariant(patch.themeDark);
      }
      // Every date on screen follows at once; a refused change is taken back below.
      if (patch.regionalFormat !== undefined) {
        setRegionalFormat(patch.regionalFormat);
      }
      // A fetch on its way would answer with the value before this change.
      await queryClient.cancelQueries({ queryKey: key });
      return { previous };
    },
    onSuccess: (saved, patch, context) => {
      queryClient.setQueryData(key, saved);
      applyPreferences(saved);
      options.onSaved?.(patch, context?.previous);
    },
    onError: (error, _patch, context) => {
      if (context?.previous !== undefined) {
        applyPreferences(context.previous);
      }
      options.onFailed?.(error);
    },
  });
}
