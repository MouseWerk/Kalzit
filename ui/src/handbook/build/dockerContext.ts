import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * What of the repository the container image's UI build sees: a path must pass .dockerignore
 * (`inContext`) and a COPY of the Dockerfile (`inCopy`). The image builds the UI from a narrow
 * context, so a file the build reads that is missing there fails only the docker job, long after
 * the UI build passed everywhere else. For the tests of the build's plugins (handbook, release
 * notes); `repo` is the repository's root.
 */
export function dockerContext(repo: string): {
  inContext: (path: string) => boolean;
  inCopy: (path: string) => boolean;
} {
  const glob = (pattern: string) =>
    new RegExp(
      `^${pattern
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replaceAll("**", "\0")
        .replaceAll("*", "[^/]*")
        .replaceAll("?", "[^/]")
        .replaceAll("\0", ".*")}$`,
    );
  // As Docker reads it: the last pattern that matches the path or one of its folders decides.
  const rules = readFileSync(join(repo, ".dockerignore"), "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const include = line.startsWith("!");
      return { include, pattern: glob((include ? line.slice(1) : line).replace(/\/+$/, "")) };
    });
  const inContext = (path: string) => {
    const parts = path.split("/");
    const prefixes = parts.map((_, index) => parts.slice(0, index + 1).join("/"));
    let included = true;
    for (const rule of rules) {
      if (prefixes.some((prefix) => rule.pattern.test(prefix))) included = rule.include;
    }
    return included;
  };
  const copied = readFileSync(join(repo, "Dockerfile"), "utf8")
    .split(/\r?\n/)
    .filter((line) => line.startsWith("COPY "))
    .flatMap((line) => {
      const args = line.split(/\s+/).slice(1);
      return args.slice(0, -1).filter((arg) => !arg.startsWith("--"));
    })
    .filter((source) => source.startsWith("docs/"));
  const inCopy = (path: string) =>
    copied.some((source) => path === source || path.startsWith(`${source.replace(/\/+$/, "")}/`));
  return { inContext, inCopy };
}
