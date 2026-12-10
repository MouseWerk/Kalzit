import type { Locator, Page } from "@playwright/test";
import { WIDTHS, type Width } from "./variants";

/**
 * The kit gallery in the visual comparison (board KitCss087, frames 9 and 13): one page with every
 * component of the UI kit in every state (ui/src/kitGallery), taken per group of components in
 * light and dark at 360, 1280 and 1280@2x, and once more at 1280 in each of the four themes
 * beyond Light and Dark (Papier, Kalzit, Graphit, Nacht). The page exists only in a build with
 * KALZIT_KIT_GALLERY=1 (scripts/kit-gallery.mjs), which the e2e and visual builds set.
 */

/** The page, below the server's root: its own small build next to the app's. */
export const GALLERY_PATH = "/__kit/index.html";

/** The widths of the gallery (the Playwright projects `kit <width>`, visual.config.ts). */
export const KIT_WIDTHS: readonly Width[] = WIDTHS.filter((width) =>
  ["360", "1280", "1280@2x"].includes(width.name),
);

/** The project of a width. */
export const kitProject = (width: Width): string => `kit ${width.name}`;

/** The group of the page that each picture is of: the id of its section. */
export const GROUPS = [
  "buttons",
  "fields",
  "choices",
  "menus",
  "navigation",
  "overlays",
  "feedback",
  "data",
  "misc",
] as const;
export type Group = (typeof GROUPS)[number];

export const sectionOf = (page: Page, group: Group): Locator => page.locator(`#kit-${group}`);

/** The themes beyond Light and Dark, taken once, at 1280: the variant and the side it belongs to. */
export const EXTRA_THEMES = [
  { name: "paper", scheme: "light" },
  { name: "calcite", scheme: "light" },
  { name: "graphite", scheme: "dark" },
  { name: "night", scheme: "dark" },
] as const;

/** Brings a group to the top of the window, a whole pixel, as the pictures of open parts show it. */
async function toTop(page: Page, group: Group): Promise<void> {
  await sectionOf(page, group).evaluate((section) => {
    window.scrollTo(0, Math.round(section.getBoundingClientRect().top + window.scrollY));
  });
}

/** Keyboard focus on an element, so `:focus-visible` shows (a script's focus alone may not). */
async function focusByKey(page: Page, target: Locator): Promise<void> {
  await target.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
}

/**
 * A state taken after the page is at rest: the group it is in, the picture's name, and the steps
 * that bring the page to it. Hover, keyboard focus and what opens on a click, which the page at
 * rest cannot show; each is a picture of the window with the group at its top.
 */
export interface Step {
  group: Group;
  name: string;
  run: (page: Page) => Promise<void>;
}

const inGroup = (page: Page, group: Group) => sectionOf(page, group);

export const STEPS: readonly Step[] = [
  {
    group: "buttons",
    name: "hover",
    run: async (page) => {
      await toTop(page, "buttons");
      await inGroup(page, "buttons")
        .getByRole("button", { name: "Primary", exact: true })
        .first()
        .hover();
    },
  },
  {
    group: "buttons",
    name: "focus",
    run: async (page) => {
      await toTop(page, "buttons");
      await focusByKey(
        page,
        inGroup(page, "buttons").getByRole("button", { name: "Secondary", exact: true }).first(),
      );
    },
  },
  {
    group: "fields",
    name: "focus",
    run: async (page) => {
      await toTop(page, "fields");
      await focusByKey(page, inGroup(page, "fields").getByLabel("Name", { exact: true }));
    },
  },
  {
    group: "choices",
    name: "select open",
    run: async (page) => {
      await toTop(page, "choices");
      await inGroup(page, "choices").getByRole("combobox", { name: "Kind", exact: true }).click();
      await page.getByRole("listbox").waitFor();
    },
  },
  {
    group: "choices",
    name: "focus",
    run: async (page) => {
      await toTop(page, "choices");
      await focusByKey(
        page,
        inGroup(page, "choices").getByRole("checkbox", { name: "On", exact: true }),
      );
    },
  },
  {
    group: "menus",
    name: "toolbar menu open",
    run: async (page) => {
      await toTop(page, "menus");
      await inGroup(page, "menus").getByRole("button", { name: "Actions" }).click();
      await page.getByRole("menu").first().waitFor();
    },
  },
  {
    group: "menus",
    name: "context menu open",
    run: async (page) => {
      await toTop(page, "menus");
      await inGroup(page, "menus").locator("#kit-context-row").click({ button: "right" });
      await page.getByRole("menu").first().waitFor();
    },
  },
  {
    group: "navigation",
    name: "focus",
    run: async (page) => {
      await toTop(page, "navigation");
      await focusByKey(page, inGroup(page, "navigation").getByRole("tab", { name: "Query" }));
    },
  },
  {
    group: "overlays",
    name: "popover open",
    run: async (page) => {
      await toTop(page, "overlays");
      await inGroup(page, "overlays").getByRole("button", { name: "Open popover" }).click();
      await page.getByRole("heading", { name: "Popover" }).waitFor();
    },
  },
  {
    group: "overlays",
    name: "drawer open",
    run: async (page) => {
      await toTop(page, "overlays");
      await inGroup(page, "overlays").getByRole("button", { name: "Open drawer" }).click();
      await page.getByRole("dialog", { name: "Drawer" }).waitFor();
    },
  },
  {
    group: "overlays",
    name: "dialog open",
    run: async (page) => {
      await toTop(page, "overlays");
      await inGroup(page, "overlays").getByRole("button", { name: "Open dialog" }).click();
      await page.getByRole("dialog", { name: "Dialog" }).waitFor();
    },
  },
  {
    group: "overlays",
    name: "confirmation open",
    run: async (page) => {
      await toTop(page, "overlays");
      await inGroup(page, "overlays").getByRole("button", { name: "Open confirmation" }).click();
      await page.getByRole("dialog", { name: "Delete the dashboard?" }).waitFor();
    },
  },
  {
    group: "overlays",
    name: "tooltip",
    run: async (page) => {
      await toTop(page, "overlays");
      await focusByKey(
        page,
        inGroup(page, "overlays").getByRole("button", { name: "Help for this page" }),
      );
      await page.locator(".tip").waitFor();
    },
  },
  {
    group: "feedback",
    name: "toast",
    run: async (page) => {
      await toTop(page, "feedback");
      await inGroup(page, "feedback").getByRole("button", { name: "Show a toast" }).click();
      const toast = page.getByText("Dashboard saved");
      await toast.waitFor();
      // A toast under the pointer stays; one left alone would leave on its own after a while.
      await toast.hover();
    },
  },
  {
    group: "data",
    name: "sorted",
    run: async (page) => {
      await toTop(page, "data");
      const header = inGroup(page, "data").getByRole("columnheader", { name: "Name" }).first();
      await header.getByRole("button").click();
      await header.getByRole("button").click();
    },
  },
  {
    group: "data",
    name: "row hover",
    run: async (page) => {
      await toTop(page, "data");
      await inGroup(page, "data").getByText("Interactive row").hover();
    },
  },
];

/** A picture's name: the group at rest, or a state of it. */
export const restName = (group: Group): string => `kit ${group}`;
export const stepName = (step: Step): string => `kit ${step.group} ${step.name}`;

/** Every picture name of the gallery at a width, with the themes it is taken in. */
export function kitPictures(width: Width): { name: string; themes: readonly string[] }[] {
  const wide = width.name === "1280";
  return [
    ...GROUPS.map((group) => ({
      name: restName(group),
      themes: ["light", "dark", ...(wide ? EXTRA_THEMES.map((theme) => theme.name) : [])],
    })),
    ...STEPS.map((step) => ({ name: stepName(step), themes: ["light", "dark"] })),
  ];
}
