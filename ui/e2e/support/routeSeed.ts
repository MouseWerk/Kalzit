import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Extras, seedExtras } from "../sweep/pages";
import { Api } from "./api";
import { createWorld, type World } from "./test";

/**
 * What the route check (i18n-routes.spec.ts) opens: a world and the sweep's records beside it,
 * made once by the setup project (first-run.setup.ts) before every other test. Made there, none
 * of it changes a server-wide value while tests run, and none of its sources is the newest one a
 * test made for itself.
 */
export interface RouteSeed {
  world: World;
  extras: Extras;
}

function seedFile(): string {
  const run = process.env.KALZIT_E2E_RUN;
  if (run === undefined || run === "") {
    throw new Error("KALZIT_E2E_RUN is not set; run the suite through playwright.config.ts");
  }
  return join(run, "route-seed.json");
}

/**
 * Turns public sharing on (the public pages need it; no test needs it off, and those that use it
 * turn it on themselves) and makes the records, for the setup project only.
 */
export async function seedRoutes(): Promise<void> {
  const owner = await Api.owner();
  try {
    const settings = (await (await owner.context.get("/api/admin/settings")).json()) as {
      items: { key: string; value?: unknown; version: number }[];
    };
    const sharing = settings.items.find((item) => item.key === "sharing.public_enabled");
    if (sharing?.value !== true) {
      const answer = await owner.context.patch("/api/admin/settings/sharing.public_enabled", {
        data: { value: true, version: sharing?.version ?? 0 },
      });
      if (answer.status() !== 200) {
        throw new Error(`public sharing: HTTP ${answer.status()} ${await answer.text()}`);
      }
    }
  } finally {
    await owner.dispose();
  }
  const world = await createWorld();
  // Last of all a SQLite source, so the newest source at the start is one the server can ask.
  const extras = await seedExtras(world);
  const seed: RouteSeed = { world, extras };
  writeFileSync(seedFile(), JSON.stringify(seed));
}

/** The records the setup project made. */
export function readRouteSeed(): RouteSeed {
  return JSON.parse(readFileSync(seedFile(), "utf8")) as RouteSeed;
}
