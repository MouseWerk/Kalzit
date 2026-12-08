import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { vi } from "vitest";

/**
 * The release notes' files in tests: the address the bundle gives a file (`/@fs/E:/...` or a
 * path below the UI folder) read from disk, and a fetch that answers them as the server would.
 */

const UI = resolve(import.meta.dirname, "../../../../..");

/** The file on disk behind an address of the bundle. */
export function notesFile(address: string): string {
  const path = address.split("?")[0] ?? "";
  // "/@fs/home/x" is "/home/x" on Linux, "/@fs/E:/x" is "E:/x" on Windows.
  return path.startsWith("/@fs/")
    ? decodeURIComponent(path.slice("/@fs".length)).replace(/^\/(?=[A-Za-z]:)/, "")
    : resolve(UI, `.${decodeURIComponent(path)}`);
}

/** Answers the fetches of the release notes' files from disk; every other fetch goes on. */
export function serveReleaseNotes(): void {
  const inner = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const address = String(input);
    if (/kalzit-release-notes-[\d.]+\.json/.test(address)) {
      const response = new Response(readFileSync(notesFile(address), "utf8"), { status: 200 });
      // The answer comes from this origin, as the app's own files do.
      Object.defineProperty(response, "url", { value: new URL(address, location.href).href });
      return response;
    }
    return inner(input, init);
  });
}
