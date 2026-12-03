import type { Locator, Page } from "@playwright/test";
import { markPng, type Rgba } from "./support/png";
import { expect, signInOwner, test } from "./support/test";

/**
 * An uploaded logo on every tile it stands on (the workspace card of the sidebar, the sign-in
 * page): it stays inside its tile whatever its size and aspect ratio, and a mark that would vanish
 * on the tile (near-black in dark, near-white in light) gets a plate of the other scheme.
 *
 * The logo is the server's, shared by every test; these tests serve it to their own page only
 * (the branding answer and the image are routed), so no other test sees it change.
 */

const BLUE: Rgba = [30, 90, 200, 255];
const WHITE: Rgba = [255, 255, 255, 255];

interface Logo {
  name: string;
  image: () => Buffer;
}

const SHAPES: readonly Logo[] = [
  { name: "a tall logo", image: () => markPng(40, 240, BLUE) },
  { name: "a slightly tall logo on its own ground", image: () => markPng(100, 130, BLUE, WHITE) },
  { name: "a wide logo", image: () => markPng(480, 40, BLUE) },
  { name: "a 16 px logo", image: () => markPng(16, 16, BLUE) },
  { name: "a 2000 px logo", image: () => markPng(2000, 2000, BLUE) },
];

let served = 0;

/** Serves `image` as the server's logo to this page, under a hash of its own. */
async function serveLogo(page: Page, image: Buffer): Promise<void> {
  served += 1;
  const sha256 = `${served.toString(16).padStart(8, "0")}${"ab".repeat(28)}`;
  await page.route(/\/api\/branding(\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const branding = (await response.json()) as Record<string, unknown>;
    await route.fulfill({
      response,
      json: { ...branding, logo: { contentType: "image/png", sha256 } },
    });
  });
  await page.route(/\/api\/branding\/logo\?/, (route) =>
    route.fulfill({ status: 200, contentType: "image/png", body: image }),
  );
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function box(locator: Locator): Promise<Box> {
  const found = await locator.boundingBox();
  if (found === null) {
    throw new Error("no box");
  }
  return found;
}

/** The logo has loaded and stands inside its tile, which keeps its own size. */
async function expectInsideTile(tile: Locator, size: number): Promise<void> {
  const image = tile.locator("img.brand-mark__img");
  await expect(image).toBeVisible();
  await expect
    .poll(() =>
      image.evaluate((element: HTMLImageElement) => element.complete && element.naturalWidth > 0),
    )
    .toBe(true);
  const outer = await box(tile);
  expect(outer.width).toBeCloseTo(size, 0);
  expect(outer.height).toBeCloseTo(size, 0);
  const inner = await box(image);
  expect(inner.x).toBeGreaterThanOrEqual(outer.x - 0.5);
  expect(inner.y).toBeGreaterThanOrEqual(outer.y - 0.5);
  expect(inner.x + inner.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
  expect(inner.y + inner.height).toBeLessThanOrEqual(outer.y + outer.height + 0.5);
}

/** A CSS length token in pixels, as the page computes it. */
function tokenPx(page: Page, name: string): Promise<number> {
  return page.evaluate((token) => {
    const probe = document.createElement("div");
    probe.style.width = `var(${token})`;
    document.body.append(probe);
    const width = probe.getBoundingClientRect().width;
    probe.remove();
    return width;
  }, name);
}

/** The WCAG luminance of an element's background, whatever color syntax it computes to. */
function backgroundLuminance(locator: Locator): Promise<number> {
  return locator.evaluate((element) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d");
    if (context === null) {
      throw new Error("no canvas");
    }
    context.fillStyle = getComputedStyle(element).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0] = context.getImageData(0, 0, 1, 1).data;
    const linear = (v: number) => {
      const c = v / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  });
}

for (const width of [1280, 2560]) {
  test.describe(`the sidebar at ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } });

    for (const logo of SHAPES) {
      test(`keeps ${logo.name} inside the workspace card's tile`, async ({ page }) => {
        await serveLogo(page, logo.image());
        await signInOwner(page);
        const card = page.locator(".org-switcher").first();
        const before = await box(card);
        await expectInsideTile(
          page.locator(".org-switcher__mark"),
          await tokenPx(page, "--size-switcher-mark"),
        );
        // The card keeps its height: the logo does not push it open.
        expect((await box(card)).height).toBeCloseTo(before.height, 0);
        expect(before.height).toBeLessThanOrEqual((await tokenPx(page, "--size-switcher")) + 0.5);
      });
    }
  });
}

for (const width of [360, 1280, 2560]) {
  test.describe(`the sign-in page at ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } });

    for (const logo of SHAPES) {
      test(`keeps ${logo.name} inside the tile`, async ({ page }) => {
        await serveLogo(page, logo.image());
        await page.goto("/login");
        await expectInsideTile(
          page.locator(".access__mark"),
          await tokenPx(page, "--size-switcher-mark"),
        );
      });
    }
  });
}

test.describe("a logo that would vanish on its tile", () => {
  const CASES = [
    {
      scheme: "dark",
      name: "a near-black mark",
      image: () => markPng(256, 256, [12, 12, 14, 255]),
      tone: "dark",
    },
    {
      scheme: "light",
      name: "a near-white mark",
      image: () => markPng(256, 256, [250, 250, 250, 255]),
      tone: "light",
    },
  ] as const;

  for (const item of CASES) {
    test(`gets a plate in ${item.scheme}: ${item.name}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: item.scheme });
      await serveLogo(page, item.image());
      await page.goto("/login");
      const tile = page.locator(".access__mark");
      await expect(tile.locator("img")).toHaveAttribute("data-tone", item.tone);
      const plate = await backgroundLuminance(tile);
      // The plate is the other scheme's surface: light behind a dark mark, dark behind a light one.
      if (item.scheme === "dark") {
        expect(plate).toBeGreaterThan(0.5);
      } else {
        expect(plate).toBeLessThan(0.1);
      }
    });
  }

  const KEPT = [
    { name: "a coloured mark", tone: "mixed", image: () => markPng(256, 256, BLUE) },
    {
      name: "a logo on its own ground",
      tone: "opaque",
      image: () => markPng(256, 256, BLUE, WHITE),
    },
  ] as const;

  for (const scheme of ["light", "dark"] as const) {
    for (const item of KEPT) {
      test(`${item.name} keeps the tile's own surface in ${scheme}`, async ({ page }) => {
        await page.emulateMedia({ colorScheme: scheme });
        await serveLogo(page, item.image());
        await page.goto("/login");
        const tile = page.locator(".access__mark");
        await expect(tile.locator("img")).toHaveAttribute("data-tone", item.tone);
        const surface = await tile.evaluate((element) => {
          const probe = document.createElement("span");
          probe.style.background = "var(--bg-raised)";
          element.parentElement?.append(probe);
          const color = getComputedStyle(probe).backgroundColor;
          probe.remove();
          return color;
        });
        expect(await tile.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(
          surface,
        );
      });
    }
  }
});

test("a logo that cannot be loaded leaves the Kalzit mark, not a broken image", async ({
  page,
  consoleGuard,
}) => {
  consoleGuard.allow(/status of 404 .*\/api\/branding\/logo/);
  await page.route(/\/api\/branding(\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const branding = (await response.json()) as Record<string, unknown>;
    await route.fulfill({
      response,
      json: { ...branding, logo: { contentType: "image/png", sha256: "f".repeat(64) } },
    });
  });
  await page.route(/\/api\/branding\/logo\?/, (route) =>
    route.fulfill({ status: 404, contentType: "application/json", body: "{}" }),
  );
  await page.goto("/login");
  const tile = page.locator(".access__mark");
  await expect(tile.locator("svg")).toBeVisible();
  await expect(tile.locator("img")).toHaveCount(0);
});

test("a wide logo becomes a square tab icon instead of a stretched one", async ({ page }) => {
  await serveLogo(page, markPng(480, 40, BLUE));
  await page.goto("/login");
  // index.html has two tab icons (ICO and SVG); a browser picks one, so both carry the logo.
  const icons = page.locator('link[rel="icon"]');
  await expect(icons).toHaveCount(2);
  await expect(icons.nth(0)).toHaveAttribute("href", /^data:image\/png/);
  await expect(icons.nth(1)).toHaveAttribute("href", /^data:image\/png/);
  const size = await icons.first().evaluate(async (link: HTMLLinkElement) => {
    const image = new Image();
    image.src = link.href;
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  });
  expect(size[0]).toBe(size[1]);
});
