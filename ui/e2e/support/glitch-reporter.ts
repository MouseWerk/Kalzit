import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FullResult, Reporter, TestCase, TestResult } from "@playwright/test/reporter";
import { GATING, KNOWN_GLITCHES } from "./glitch-policy";
import {
  CATEGORIES,
  type Glitch,
  summarize,
  type TestGlitches,
  type UnusedAllowance,
} from "./glitches";

/** The attachment the fixture writes (support/test.ts); the reporter must not import the fixture. */
const ATTACHMENT = "glitches";

/**
 * Collects the sentinels' findings of a run (support/glitches.ts) into `glitches.json` and
 * `glitches.md` in the run's output folder, and prints one summary line. Reports only: what fails
 * a test is decided in the fixture (support/glitch-policy.ts).
 */
export default class GlitchReporter implements Reporter {
  /**
   * By test id: a test counts once, however often it ran (a retry, a repeat); its last result
   * stands. A test in two projects has two ids, as it ran twice.
   */
  private readonly tests = new Map<string, TestGlitches | null>();
  private readonly started = Date.now();

  constructor(private readonly options: { outputDir?: string } = {}) {}

  onTestEnd(test: TestCase, result: TestResult): void {
    const attachment = result.attachments.find((one) => one.name === ATTACHMENT);
    if (attachment?.body === undefined) {
      this.tests.set(test.id, null);
      return;
    }
    const found = JSON.parse(attachment.body.toString("utf8")) as {
      open: Glitch[];
      allowed: (Glitch & { reason: string })[];
      unused?: UnusedAllowance[];
    };
    this.tests.set(test.id, {
      test: test
        .titlePath()
        .filter((part) => part !== "")
        .join(" > "),
      file: test.location.file.split(/[\\/]/).slice(-1)[0] ?? "",
      open: found.open,
      allowed: found.allowed,
      unused: found.unused ?? [],
    });
  }

  onEnd(result: FullResult): void {
    const outputDir = this.options.outputDir ?? join(import.meta.dirname, "..", ".output");
    const withFindings = [...this.tests.values()].filter((one) => one !== null);
    const summary = summarize(withFindings, this.tests.size, KNOWN_GLITCHES, GATING);
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(
      join(outputDir, "glitches.json"),
      `${JSON.stringify({ status: result.status, durationMs: Date.now() - this.started, ...summary.json }, null, 2)}\n`,
    );
    writeFileSync(join(outputDir, "glitches.md"), summary.markdown);
    const counts = CATEGORIES.map((category) => `${category} ${summary.json.counts[category]}`);
    process.stdout.write(
      `\nGlitch sentinels: ${summary.json.findings} findings in ${summary.json.testsWithFindings} of ${this.tests.size} tests (${counts.join(", ")}; not known: ${summary.json.newFindings}); ${join(outputDir, "glitches.md")}\n`,
    );
  }

  printsToStdio(): boolean {
    return false;
  }
}
