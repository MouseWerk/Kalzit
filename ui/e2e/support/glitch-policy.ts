import type { Category, KnownGlitch } from "./glitches";

/**
 * Which sentinel categories fail a test. All start as reports (e2e/.output/glitches.json and
 * glitches.md). A category may gate only once its known findings below are gone (fixed, and the
 * entries removed); a unit test holds that (glitches.test.ts). From then on a new finding of it
 * fails the test that caused it, unless the test declares it with `glitches.allow` and a reason.
 */
export const GATING: Readonly<Record<Category, boolean>> = {
  "layout-shift": false,
  "long-frame": false,
  "focus-lost": false,
  "scroll-jump": false,
  "error-toast": false,
  "duplicate-request": false,
};

/**
 * Categories whose threshold is not calibrated yet and that may not gate even with no known
 * findings: long frames depend on the machine and its load (SEN-11 in
 * docs/quality/ui/sentinels.md). An entry leaves this list once its threshold is calibrated on the
 * CI machines, as budget.spec.ts does for its budgets; a unit test holds it.
 */
export const UNCALIBRATED: readonly Category[] = ["long-frame"];

/**
 * The findings on main when the sentinels came (docs/quality/ui/sentinels.md), by key. The report
 * marks them as known, so a new finding stands out; an entry leaves the list with its fix.
 */
export const KNOWN_GLITCHES: readonly KnownGlitch[] = [
  { id: "SEN-1", category: "layout-shift", key: "layout-shift / div.start > div.start__pair" },
  { id: "SEN-1", category: "layout-shift", key: "layout-shift / div.start > section" },
  {
    id: "SEN-1",
    category: "layout-shift",
    key: "layout-shift / div.start > section.start__section",
  },
  {
    id: "SEN-1",
    category: "layout-shift",
    key: "layout-shift / div.start__pair > section.start__section",
  },
  {
    id: "SEN-1",
    category: "layout-shift",
    key: "layout-shift / span.stat-tile__text > span.stat-tile__value",
  },
  {
    id: "SEN-2",
    category: "layout-shift",
    key: "layout-shift /admin/audit div.admin-filters > div.field",
  },
  {
    id: "SEN-2",
    category: "layout-shift",
    key: "layout-shift /admin/server/audit div.admin-audit > div.admin-pager",
  },
  {
    id: "SEN-2",
    category: "layout-shift",
    key: "layout-shift /admin/server/audit div.admin-filters > div.field",
  },
  {
    id: "SEN-3",
    category: "layout-shift",
    key: "layout-shift /admin/usage div.usage > section.usage-card",
  },
  {
    id: "SEN-3",
    category: "layout-shift",
    key: "layout-shift /admin/usage section.admin-section > div.usage",
  },
  {
    id: "SEN-4",
    category: "layout-shift",
    key: "layout-shift /admin/service-accounts section.admin-section > div.admin-sa-grid",
  },
  {
    id: "SEN-5",
    category: "layout-shift",
    key: "layout-shift /explore div.explore__main > section.help-start",
  },
  {
    id: "SEN-6",
    category: "layout-shift",
    key: "layout-shift /settings/datasources section.settings-section > div.card",
  },
  {
    id: "SEN-6",
    category: "layout-shift",
    key: "layout-shift /settings/organization section.settings-section > section.card.card--padded",
  },
  {
    id: "SEN-6",
    category: "layout-shift",
    key: "layout-shift /settings/plugins div.plugins > div",
  },
  {
    id: "SEN-6",
    category: "layout-shift",
    key: "layout-shift /settings/profile div.settings-profile > section.admin-section.admin-account__section",
  },
  {
    id: "SEN-7",
    category: "layout-shift",
    key: "layout-shift /admin/server/organizations/:id ol.breadcrumbs__list > li.breadcrumbs__item",
  },
  {
    id: "SEN-7",
    category: "layout-shift",
    key: "layout-shift /handbook/explore article.hb-article > footer.hb-footer",
  },
  { id: "SEN-7", category: "layout-shift", key: "layout-shift /members section.admin-section > p" },
  {
    id: "SEN-8",
    category: "focus-lost",
    key: "focus-lost /alerting/silences div.dialog-backdrop > div.dialog.dialog--small",
  },
  {
    id: "SEN-8",
    category: "focus-lost",
    key: "focus-lost /dashboards/:id div.dialog-backdrop > div.dialog.dialog--large",
  },
  {
    id: "SEN-8",
    category: "focus-lost",
    key: "focus-lost /dashboards/:id div.dialog-backdrop > div.dialog.dialog--small",
  },
  {
    id: "SEN-8",
    category: "focus-lost",
    key: "focus-lost /dashboards/:id span.managed > div.managed__popover",
  },
  {
    id: "SEN-8",
    category: "focus-lost",
    key: "focus-lost /dashboards/:id/snapshots/:id div.dialog-backdrop > div.dialog.dialog--small",
  },
  {
    id: "SEN-8",
    category: "focus-lost",
    key: "focus-lost /explore div.dialog-backdrop > div.dialog.dialog--small",
  },
  { id: "SEN-9", category: "focus-lost", key: "focus-lost / body > div.menu.toolbar-menu__list" },
  { id: "SEN-9", category: "focus-lost", key: "focus-lost /dashboards/:id body > div.time-picker" },
  {
    id: "SEN-9",
    category: "focus-lost",
    key: "focus-lost /dashboards/:id main.shell__main > div.menu.toolbar-menu__list",
  },
  {
    id: "SEN-10",
    category: "duplicate-request",
    key: "duplicate-request POST /api/auth/passkey/options",
  },
];
