/**
 * Glitch sentinels: what every e2e test watches besides its own assertions (the fixture in
 * support/test.ts). A probe in every document records layout shifts, long animation frames,
 * focus falling to `<body>`, scroll jumps and error toasts; the fixture records the requests that
 * change data. The judging is plain functions here, so unit tests can feed them records
 * (glitches.test.ts). How to use, read and extend them: e2e/README.md, "Glitch sentinels".
 *
 * The sentinels report; a category fails tests only once it gates (glitch-policy.ts), and it may
 * gate only once its list of known findings is empty.
 */

export const CATEGORIES = [
  "layout-shift",
  "long-frame",
  "focus-lost",
  "scroll-jump",
  "error-toast",
  "duplicate-request",
] as const;
export type Category = (typeof CATEGORIES)[number];

/**
 * The thresholds, fixed so a run judges the same way every time. Each is far from what a
 * healthy page does, so load on the machine does not push a healthy page over it.
 */
export const THRESHOLDS = {
  /**
   * Layout shifts the browser does not tie to input (`hadRecentInput` false), summed per session
   * as CLS does (shifts at most 1 s apart, a session at most 5 s long). 0.1 is the line between
   * "good" and "needs improvement" of the web's own metric.
   */
  layoutShift: 0.1,
  shiftSessionGapMs: 1000,
  shiftSessionMaxMs: 5000,
  /**
   * An animation frame this long is a visible freeze (Chromium's long-animation-frame entries;
   * the browser itself counts 50 ms as long). Five times that, so a busy test machine is not
   * reported, only real stalls.
   */
  longFrameMs: 250,
  /** A scroll of at least this many pixels without input around it is a jump. */
  scrollJumpPx: 200,
  /** No input and no route change this long before the scroll... */
  scrollQuietBeforeMs: 1000,
  /** ...and no input this soon after it (Playwright scrolls an element into view, then clicks). */
  scrollQuietAfterMs: 500,
  /** How long after focus left a dialog or menu the page has to put it somewhere. */
  focusSettleMs: 100,
  /** The same state-changing request twice within this time is a duplicate. */
  duplicateWindowMs: 1000,
} as const;

/**
 * The API routes that take a POST only to read: queries, previews, plans, checks and connection
 * tests that change nothing and send nothing. They may repeat (two panels with one query). Named one
 * by one (`*` is one path segment): a test that sends something, such as a contact point's or the
 * mail server's test message, an AI provider test (it spends tokens) or a backup target test (it
 * writes a file), counts like any other state-changing request.
 */
export const READ_ONLY_POST_ROUTES = [
  "/api/orgs/*/query",
  "/api/orgs/*/query/distribution",
  "/api/orgs/*/query/variable-options",
  "/api/orgs/*/dashboards/*/panels/*/query",
  "/api/orgs/*/dashboards/*/annotation-queries/*/query",
  "/api/orgs/*/analyses/*/query",
  "/api/public/dashboards/*/panels/*/query",
  // Streamed graph queries and the read routes of held graph results (docs/api/datasources.md).
  "/api/orgs/*/query/stream",
  "/api/orgs/*/dashboards/*/panels/*/query/stream",
  "/api/orgs/*/graph/results/*/summary",
  "/api/orgs/*/graph/results/*/open",
  "/api/orgs/*/graph/results/*/search",
  "/api/public/dashboards/*/panels/*/query/stream",
  "/api/public/dashboards/*/graph/results/*/summary",
  "/api/public/dashboards/*/graph/results/*/open",
  "/api/public/dashboards/*/graph/results/*/search",
  "/api/orgs/*/dashboards/validate",
  "/api/orgs/*/datasources/test",
  "/api/orgs/*/datasources/*/plan",
  "/api/orgs/*/provisioning/plan",
  "/api/orgs/*/alerting/rules/preview",
  "/api/orgs/*/alerting/silences/preview",
  "/api/orgs/*/reports/preview",
  "/api/orgs/*/settings/import/preview",
  "/api/admin/settings/import/preview",
  "/api/admin/sign-in/mappings/preview",
  "/api/admin/sign-in/ldap/check",
  "/api/admin/sign-in/providers/check",
  "/api/admin/sign-in/saml/check",
  "/api/admin/map/test",
] as const;

const READ_ONLY_POST = new RegExp(
  `^(?:${READ_ONLY_POST_ROUTES.map((route) => route.replaceAll("*", "[^/]+")).join("|")})/?$`,
);

/** Whether a POST to this address only reads (READ_ONLY_POST_ROUTES). */
export function isReadOnlyPost(url: string): boolean {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    path = url.split(/[?#]/)[0] ?? url;
  }
  return READ_ONLY_POST.test(path);
}

/** What the probe in the page records; `doc` and `seq` identify a record across deliveries. */
export type Probe = { doc: string; seq: number; at: number; url: string } & (
  | { type: "shift"; value: number; sources: string[] }
  | { type: "frame"; duration: number; blocking: number; script: string }
  | { type: "focus-lost"; from: string; scope: string }
  | { type: "scroll"; target: string; from: number; to: number }
  | { type: "toast"; text: string; error: boolean }
);

export interface Request {
  method: string;
  url: string;
  body: string;
  /** Milliseconds, on the test runner's clock. */
  at: number;
  /**
   * The page and its document that sent it: two pages, or a page after a reload, may send the
   * same request on their own, which is no duplicate.
   */
  source: string;
}

export interface Glitch {
  category: Category;
  /** Stable across runs: the category, the route without ids, and what it concerns. */
  key: string;
  /** What happened, with the measured values. */
  detail: string;
  url: string;
}

/** A finding a test declared as expected, with the reason (`glitches.allow`). */
export interface Allowance {
  category: Category;
  pattern: RegExp;
  reason: string;
}

/** The path of an address with ids, numbers and the like replaced, so keys repeat across runs. */
export function routeOf(url: string): string {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    path = url.split(/[?#]/)[0] ?? url;
  }
  return path
    .split("/")
    .map((part) =>
      /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(part) || /\d/.test(part) || part.length > 24
        ? ":id"
        : part,
    )
    .join("/");
}

/** A text without what changes between runs: numbers and the suffixes of generated names. */
export function stableText(text: string): string {
  return text
    .replace(/\b(?=[a-z0-9]*\d)[a-z0-9]{6,}\b/gi, "#")
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

/** Layout shift sessions as CLS counts them, per document. */
export function shiftSessions(
  shifts: readonly Extract<Probe, { type: "shift" }>[],
): { doc: string; url: string; value: number; sources: string[] }[] {
  const sessions: {
    doc: string;
    url: string;
    value: number;
    sources: string[];
    start: number;
    last: number;
  }[] = [];
  const byDoc = new Map<string, typeof shifts>();
  for (const shift of shifts) {
    byDoc.set(shift.doc, [...(byDoc.get(shift.doc) ?? []), shift]);
  }
  for (const [doc, list] of byDoc) {
    let current: (typeof sessions)[number] | null = null;
    for (const shift of [...list].sort((a, b) => a.at - b.at)) {
      if (
        current === null ||
        shift.at - current.last > THRESHOLDS.shiftSessionGapMs ||
        shift.at - current.start > THRESHOLDS.shiftSessionMaxMs
      ) {
        current = { doc, url: shift.url, value: 0, sources: [], start: shift.at, last: shift.at };
        sessions.push(current);
      }
      current.value += shift.value;
      current.last = shift.at;
      for (const source of shift.sources) {
        if (!current.sources.includes(source)) {
          current.sources.push(source);
        }
      }
    }
  }
  return sessions.map(({ doc, url, value, sources }) => ({ doc, url, value, sources }));
}

/**
 * The same state-changing request (method, address and body) twice within the window, from one
 * document of one page.
 */
export function duplicateRequests(requests: readonly Request[]): Glitch[] {
  const last = new Map<string, number>();
  const found: Glitch[] = [];
  for (const request of [...requests].sort((a, b) => a.at - b.at)) {
    const method = request.method.toUpperCase();
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      continue;
    }
    if (method === "POST" && isReadOnlyPost(request.url)) {
      continue;
    }
    const id = `${request.source} ${method} ${request.url} ${request.body}`;
    const before = last.get(id);
    if (before !== undefined && request.at - before <= THRESHOLDS.duplicateWindowMs) {
      found.push({
        category: "duplicate-request",
        key: `duplicate-request ${method} ${routeOf(request.url)}`,
        detail: `${method} ${routeOf(request.url)} sent twice within ${Math.round(request.at - before)} ms with the same body`,
        url: request.url,
      });
    }
    last.set(id, request.at);
  }
  return found;
}

/** Everything the records of one test show, before allowances. */
export function findGlitches(probes: readonly Probe[], requests: readonly Request[]): Glitch[] {
  const found: Glitch[] = [];
  const shifts = probes.filter((probe) => probe.type === "shift");
  for (const session of shiftSessions(shifts)) {
    if (session.value > THRESHOLDS.layoutShift) {
      const route = routeOf(session.url);
      found.push({
        category: "layout-shift",
        key: `layout-shift ${route} ${session.sources[0] ?? "(no source)"}`,
        detail: `layout shift ${session.value.toFixed(3)} without input; moved: ${session.sources.slice(0, 3).join(", ") || "(not named)"}`,
        url: session.url,
      });
    }
  }
  for (const probe of probes) {
    const route = routeOf(probe.url);
    switch (probe.type) {
      case "frame":
        if (probe.duration >= THRESHOLDS.longFrameMs) {
          found.push({
            category: "long-frame",
            key: `long-frame ${route} ${probe.script}`,
            detail: `animation frame of ${Math.round(probe.duration)} ms (blocking ${Math.round(probe.blocking)} ms), longest script: ${probe.script}`,
            url: probe.url,
          });
        }
        break;
      case "focus-lost":
        found.push({
          category: "focus-lost",
          key: `focus-lost ${route} ${probe.scope}`,
          detail: `focus fell to <body> after it left ${probe.from} in ${probe.scope}`,
          url: probe.url,
        });
        break;
      case "scroll":
        if (Math.abs(probe.to - probe.from) >= THRESHOLDS.scrollJumpPx) {
          found.push({
            category: "scroll-jump",
            key: `scroll-jump ${route} ${probe.target}`,
            detail: `${probe.target} scrolled from ${Math.round(probe.from)} to ${Math.round(probe.to)} without input`,
            url: probe.url,
          });
        }
        break;
      case "toast":
        if (probe.error) {
          found.push({
            category: "error-toast",
            key: `error-toast ${route} ${stableText(probe.text)}`,
            detail: `error toast: ${probe.text.slice(0, 160)}`,
            url: probe.url,
          });
        }
        break;
      default:
        break;
    }
  }
  found.push(...duplicateRequests(requests));
  return found;
}

/**
 * A finding with nothing in it but its category and the shape every key has (a route, a subject, a
 * detail). A declaration that matches it names nothing particular, so it would allow every finding
 * of its category: `/./`, `/\S/`, `/[\s\S]/`, `/ /`, `/\//` or the category itself.
 */
function placeholderText(category: Category): string {
  return `${category} /~ ~ ~`;
}

/**
 * Checks a declaration before it is kept: it needs a reason, and a pattern that names something in
 * particular (one that matches the empty text or a placeholder finding would set aside every
 * finding of its category).
 */
export function checkAllowance(allowance: Allowance): void {
  if (allowance.reason.trim() === "") {
    throw new Error(`glitches.allow(${allowance.category}, ${allowance.pattern}): give a reason`);
  }
  const pattern = new RegExp(
    allowance.pattern.source,
    allowance.pattern.flags.replace(/[gy]/g, ""),
  );
  if (pattern.test("") || pattern.test(placeholderText(allowance.category))) {
    throw new Error(
      `glitches.allow(${allowance.category}, ${allowance.pattern}): the pattern matches any finding, so it would allow every finding of the category; name the route, element or text`,
    );
  }
}

/** A declaration that set aside no finding, as the report lists it. */
export interface UnusedAllowance {
  category: Category;
  pattern: string;
  reason: string;
}

/**
 * Splits findings into those a test declared (with the reason) and the rest, and names the
 * declarations that matched nothing: stale once the glitch is gone, or wrong from the start.
 */
export function applyAllowances(
  glitches: readonly Glitch[],
  allowances: readonly Allowance[],
): { open: Glitch[]; allowed: (Glitch & { reason: string })[]; unused: UnusedAllowance[] } {
  const open: Glitch[] = [];
  const allowed: (Glitch & { reason: string })[] = [];
  const used = new Set<Allowance>();
  for (const glitch of glitches) {
    const match = allowances.find(
      (one) =>
        one.category === glitch.category &&
        new RegExp(one.pattern.source, one.pattern.flags.replace(/[gy]/g, "")).test(
          `${glitch.key} ${glitch.detail}`,
        ),
    );
    if (match === undefined) {
      open.push(glitch);
    } else {
      used.add(match);
      allowed.push({ ...glitch, reason: match.reason });
    }
  }
  const unused = allowances
    .filter((one) => !used.has(one))
    .map((one) => ({ category: one.category, pattern: String(one.pattern), reason: one.reason }));
  return { open, allowed, unused };
}

/** A finding known on main, listed until it is fixed (glitch-policy.ts). */
export interface KnownGlitch {
  category: Category;
  key: string;
  /** The finding's id in docs/quality/ui/sentinels.md. */
  id: string;
}

/** The findings that fail the test: open, in a gating category and not known. */
export function gatingFailures(
  open: readonly Glitch[],
  gating: Readonly<Record<Category, boolean>>,
  known: readonly KnownGlitch[],
): Glitch[] {
  const knownKeys = new Set(known.map((entry) => entry.key));
  return open.filter((glitch) => gating[glitch.category] && !knownKeys.has(glitch.key));
}

/** The findings of one test, as the report collects them. */
export interface TestGlitches {
  test: string;
  file: string;
  open: Glitch[];
  allowed: (Glitch & { reason: string })[];
  /** Declarations of the test that matched no finding. */
  unused: UnusedAllowance[];
}

/** The run's report: counts per category, every finding with its test, new ones marked. */
export function summarize(
  tests: readonly TestGlitches[],
  testCount: number,
  known: readonly KnownGlitch[],
  gating: Readonly<Record<Category, boolean>>,
): {
  json: {
    tests: number;
    testsWithFindings: number;
    findings: number;
    newFindings: number;
    counts: Record<Category, number>;
    gating: Readonly<Record<Category, boolean>>;
    findingsByKey: {
      key: string;
      category: Category;
      known: string | null;
      tests: string[];
      detail: string;
    }[];
    allowed: { test: string; key: string; reason: string }[];
    unusedAllowances: ({ test: string } & UnusedAllowance)[];
    /** Known findings no test of this run showed: fixed, or not covered by the run. */
    knownNotSeen: KnownGlitch[];
  };
  markdown: string;
} {
  const knownIds = new Map(known.map((entry) => [entry.key, entry.id]));
  const counts = Object.fromEntries(CATEGORIES.map((category) => [category, 0])) as Record<
    Category,
    number
  >;
  const byKey = new Map<
    string,
    { key: string; category: Category; known: string | null; tests: string[]; detail: string }
  >();
  let findings = 0;
  for (const one of tests) {
    for (const glitch of one.open) {
      findings += 1;
      counts[glitch.category] += 1;
      const entry = byKey.get(glitch.key) ?? {
        key: glitch.key,
        category: glitch.category,
        known: knownIds.get(glitch.key) ?? null,
        tests: [],
        detail: glitch.detail,
      };
      if (!entry.tests.includes(one.test)) {
        entry.tests.push(one.test);
      }
      byKey.set(glitch.key, entry);
    }
  }
  const findingsByKey = [...byKey.values()].sort(
    (a, b) =>
      CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || a.key.localeCompare(b.key),
  );
  const newFindings = findingsByKey.filter((entry) => entry.known === null).length;
  const allowed = tests.flatMap((one) =>
    one.allowed.map((glitch) => ({ test: one.test, key: glitch.key, reason: glitch.reason })),
  );
  const unusedAllowances = tests.flatMap((one) =>
    (one.unused ?? []).map((allowance) => ({ test: one.test, ...allowance })),
  );
  const seen = new Set(findingsByKey.map((entry) => entry.key));
  const knownNotSeen = known.filter((entry) => !seen.has(entry.key));
  const lines = [
    "# Glitch sentinels",
    "",
    `${findings} findings (${findingsByKey.length} distinct, ${newFindings} not known) in ` +
      `${tests.filter((one) => one.open.length > 0).length} of ${testCount} tests. ` +
      "Thresholds and categories: e2e/support/glitches.ts; known findings: docs/quality/ui/sentinels.md.",
    "",
    "| Category | Findings | Gating |",
    "| --- | --- | --- |",
    ...CATEGORIES.map(
      (category) => `| ${category} | ${counts[category]} | ${gating[category] ? "yes" : "no"} |`,
    ),
    "",
  ];
  for (const category of CATEGORIES) {
    const entries = findingsByKey.filter((entry) => entry.category === category);
    if (entries.length === 0) {
      continue;
    }
    lines.push(`## ${category}`, "");
    for (const entry of entries) {
      lines.push(
        `- ${entry.known === null ? "**new**" : entry.known}: \`${entry.key}\`: ${entry.detail}`,
        `  - ${entry.tests.length} test(s): ${entry.tests.slice(0, 3).join("; ")}${entry.tests.length > 3 ? "; ..." : ""}`,
      );
    }
    lines.push("");
  }
  if (allowed.length > 0) {
    lines.push("## Declared by tests", "");
    for (const one of allowed) {
      lines.push(`- \`${one.key}\` in ${one.test}: ${one.reason}`);
    }
    lines.push("");
  }
  if (unusedAllowances.length > 0) {
    lines.push(
      "## Declarations that matched nothing",
      "",
      "Remove them once the glitch is gone, or fix the pattern.",
      "",
    );
    for (const one of unusedAllowances) {
      lines.push(`- ${one.category} \`${one.pattern}\` in ${one.test}: ${one.reason}`);
    }
    lines.push("");
  }
  if (knownNotSeen.length > 0) {
    lines.push(
      "## Known, not seen in this run",
      "",
      "Fixed (then remove the entry from support/glitch-policy.ts), or the run did not cover the page.",
      "",
    );
    for (const entry of knownNotSeen) {
      lines.push(`- ${entry.id}: \`${entry.key}\``);
    }
    lines.push("");
  }
  return {
    json: {
      tests: testCount,
      testsWithFindings: tests.filter((one) => one.open.length > 0).length,
      findings,
      newFindings,
      counts,
      gating,
      findingsByKey,
      allowed,
      unusedAllowances,
      knownNotSeen,
    },
    markdown: `${lines.join("\n")}\n`,
  };
}

/**
 * The probe, as the text of an init script: runs in every document before its scripts. Records
 * go to the runner through the binding as they happen and stay in `window.__kalzitGlitches`, from
 * which the fixture reads what a binding call has not delivered yet when the test ends.
 */
export function probeScript(binding: string): string {
  return `(${probe.toString()})(${JSON.stringify(binding)}, ${JSON.stringify(THRESHOLDS)});`;
}

/** Runs in the page; everything it needs is inside (it is sent as text). */
function probe(binding: string, limits: typeof THRESHOLDS): void {
  type Record = { type: string; at: number; [field: string]: unknown };
  const store = window as unknown as {
    __kalzitGlitches?: Record[];
    [name: string]: unknown;
  };
  if (store.__kalzitGlitches !== undefined) {
    return;
  }
  const buffer: Record[] = [];
  store.__kalzitGlitches = buffer;
  const doc = Math.random().toString(36).slice(2);
  let seq = 0;
  const emit = (record: Record) => {
    const full = { ...record, doc, seq: seq++, url: location.href };
    buffer.push(full);
    const send = store[binding] as ((value: unknown) => Promise<void>) | undefined;
    send?.(full).catch(() => {});
  };
  const own = (element: Element) => {
    const classes = [...element.classList]
      .filter((name) => !/^(is|has)-/.test(name))
      .slice(0, 2)
      .map((name) => `.${name}`)
      .join("");
    return `${element.tagName.toLowerCase()}${classes}`;
  };
  const nameOf = (node: Node | null | undefined): string => {
    const element = node instanceof Element ? node : (node?.parentElement ?? null);
    if (element === null) {
      return "(not named)";
    }
    return element.parentElement === null
      ? own(element)
      : `${own(element.parentElement)} > ${own(element)}`;
  };

  // Input and route changes, for the scroll and focus judgement.
  let lastInput = Number.NEGATIVE_INFINITY;
  let lastNavigation = 0;
  let lastPointer: { at: number; target: EventTarget | null } = {
    at: Number.NEGATIVE_INFINITY,
    target: null,
  };
  const input = (event: Event) => {
    lastInput = performance.now();
    if (event.type === "pointerdown") {
      lastPointer = { at: lastInput, target: event.target };
    }
  };
  for (const type of [
    "pointerdown",
    "pointermove",
    "keydown",
    "wheel",
    "touchstart",
    "beforeinput",
    "input",
    "change",
  ]) {
    addEventListener(type, input, { capture: true, passive: true });
  }
  for (const method of ["pushState", "replaceState"] as const) {
    const original = history[method];
    history[method] = function (this: History, ...args: Parameters<History["pushState"]>) {
      lastNavigation = performance.now();
      return original.apply(this, args);
    };
  }
  addEventListener("popstate", () => {
    lastNavigation = performance.now();
  });
  addEventListener("hashchange", () => {
    lastNavigation = performance.now();
  });

  // Only entry types the engine knows: Firefox and WebKit do not throw on an unknown type but log
  // a console warning, which the console guard of the e2e tests fails.
  const observe = (type: string, read: (list: PerformanceObserverEntryList) => void) => {
    if (
      typeof PerformanceObserver === "undefined" ||
      !(PerformanceObserver.supportedEntryTypes ?? []).includes(type)
    ) {
      return;
    }
    new PerformanceObserver(read).observe({ type, buffered: true });
  };

  // Layout shifts without recent input, with the elements that moved.
  observe("layout-shift", (list) => {
    for (const entry of list.getEntries() as (PerformanceEntry & {
      value: number;
      hadRecentInput: boolean;
      sources?: { node?: Node | null }[];
    })[]) {
      if (!entry.hadRecentInput && entry.value > 0) {
        emit({
          type: "shift",
          at: entry.startTime,
          value: entry.value,
          sources: (entry.sources ?? []).map((source) => nameOf(source.node)),
        });
      }
    }
  });

  // Long animation frames (Chromium), with the script that took longest.
  observe("long-animation-frame", (list) => {
    for (const entry of list.getEntries() as (PerformanceEntry & {
      blockingDuration: number;
      scripts?: { duration: number; invoker: string; sourceURL: string }[];
    })[]) {
      if (entry.duration < limits.longFrameMs) {
        continue;
      }
      const scripts = entry.scripts ?? [];
      // The page's policy runs no script without an address (CSP script-src 'self'): such a
      // script is the test's own (axe, an evaluate), not the app's.
      if (scripts.length > 0 && scripts.every((script) => script.sourceURL === "")) {
        continue;
      }
      const longest = [...scripts].sort((a, b) => b.duration - a.duration)[0];
      const file = (longest?.sourceURL ?? "")
        .split("/")
        .pop()
        ?.replace(/-[\w-]{8}\.js$/, ".js");
      emit({
        type: "frame",
        at: entry.startTime,
        duration: entry.duration,
        blocking: entry.blockingDuration,
        script: longest === undefined ? "(no script)" : `${longest.invoker} (${file || "inline"})`,
      });
    }
  });

  // Focus that leaves a dialog, menu or popup and lands nowhere.
  const SCOPES =
    '[role="dialog"], [role="alertdialog"], dialog, [role="menu"], [role="listbox"], [data-select-popup]';
  // Where focus is, when it is inside such a scope: a scope that closes takes its element out of
  // the document, and browsers do not always send focusout for that.
  // Named while they are in the document.
  type Scoped = { element: Element; scope: Element; fromName: string; scopeName: string };
  let scoped: Scoped | null = null;
  let checking = false;
  const leftScope = ({ scope, fromName, scopeName }: Scoped) => {
    const at = performance.now();
    // A click on something that takes no focus, outside the scope, puts focus on <body> on
    // purpose: the person left the dialog or menu.
    const clickedOutside =
      at - lastPointer.at < limits.focusSettleMs &&
      !(lastPointer.target instanceof Node && scope.contains(lastPointer.target));
    if (clickedOutside || checking) {
      return;
    }
    checking = true;
    setTimeout(() => {
      checking = false;
      const active = document.activeElement;
      if ((active === null || active === document.body) && document.visibilityState === "visible") {
        emit({ type: "focus-lost", at, from: fromName, scope: scopeName });
      }
    }, limits.focusSettleMs);
  };
  document.addEventListener(
    "focusin",
    (event) => {
      const target = event.target;
      const scope = target instanceof Element ? target.closest(SCOPES) : null;
      scoped =
        target instanceof Element && scope !== null
          ? { element: target, scope, fromName: nameOf(target), scopeName: nameOf(scope) }
          : null;
    },
    true,
  );
  document.addEventListener(
    "focusout",
    (event) => {
      const from = event.target;
      if (!(from instanceof Element) || event.relatedTarget !== null) {
        return;
      }
      const scope = from.closest(SCOPES);
      if (scope !== null) {
        const left =
          scoped?.element === from
            ? scoped
            : { element: from, scope, fromName: nameOf(from), scopeName: nameOf(scope) };
        scoped = null;
        leftScope(left);
      }
    },
    true,
  );

  // Scrolls without input before or after them.
  const positions = new WeakMap<Element, number>();
  addEventListener(
    "scroll",
    (event) => {
      const target =
        event.target === document ? document.scrollingElement : (event.target as Element | null);
      if (!(target instanceof Element)) {
        return;
      }
      const now = performance.now();
      const position = target.scrollTop;
      const base = positions.get(target) ?? 0;
      const quiet =
        now - lastInput > limits.scrollQuietBeforeMs &&
        now - lastNavigation > limits.scrollQuietBeforeMs;
      if (!quiet) {
        positions.set(target, position);
        return;
      }
      if (Math.abs(position - base) < limits.scrollJumpPx) {
        return;
      }
      positions.set(target, position);
      const name = target === document.scrollingElement ? "the page" : nameOf(target);
      setTimeout(() => {
        if (lastInput <= now) {
          emit({ type: "scroll", at: now, target: name, from: base, to: position });
        }
      }, limits.scrollQuietAfterMs);
    },
    { capture: true, passive: true },
  );

  // Toasts as they appear (components/Toaster.tsx), and a focused element taken out with its
  // dialog or menu.
  const toastsSeen = new WeakSet<Element>();
  new MutationObserver((records) => {
    if (scoped !== null && !scoped.element.isConnected) {
      const left = scoped;
      scoped = null;
      leftScope(left);
    }
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) {
          continue;
        }
        // A toast added on its own, or inside a region added with it; `data-kind` says error.
        const toasts = node.matches(".toast") ? [node] : [...node.querySelectorAll(".toast")];
        for (const toast of toasts) {
          // One batch may add a region and, in a later record, the toast inside it.
          if (toastsSeen.has(toast)) {
            continue;
          }
          toastsSeen.add(toast);
          emit({
            type: "toast",
            at: performance.now(),
            text: (toast.querySelector(".toast__text")?.textContent ?? "").trim(),
            error: toast.getAttribute("data-kind") === "error",
          });
        }
      }
    }
  }).observe(document, { childList: true, subtree: true });
}
