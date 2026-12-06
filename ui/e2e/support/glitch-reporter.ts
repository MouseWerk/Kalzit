import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FullResult, Reporter, TestCase, TestResult } from "@playwright/test/reporter";
import { GATING, KNOWN_GLITCHES } from "./glitch-policy";
import { CATEGORIES, type Glitch, summarize, type TestGlitches } from "./glitches";

/** The attachment the fixture writes (support/test.ts); the reporter must not import the fixture. */
const ATTACHMENT = "glitches";

/**
 * Collects the sentinels' findings of a run (support/glitches.ts) into `glitches.json` and
 * `glitches.md` in the run's output folder, and prints one summary line. Reports only: what fails
 * a test is decided in the fixture (support/glitch-policy.ts).
 */
export default class GlitchReporter implements Reporter {
  private readonly tests: TestGlitches[] = [];
  private count = 0;
  private readonly started = Date.now();

  constructor(private readonly options: { outputDir?: string } = {}) {}

  onTestEnd(test: TestCase, result: TestResult): void {
    this.count += 1;
    const attachment = result.attachments.find((one) => one.name === ATTACHMENT);
    if (attachment?.body === undefined) {
      return;
    }
    const found = JSON.parse(attachment.body.toString("utf8")) as {
      open: Glitch[];
      allowed: (Glitch & { reason: string })[];
    };
    this.tests.push({
      test: test
        .titlePath()
        .filter((part) => part !== "")
        .join(" > "),
      file: test.location.file.split(/[\\/]/).slice(-1)[0] ?? "",
      open: found.open,
      allowed: found.allowed,
    });
  }

  onEnd(result: FullResult): void {
    const outputDir = this.options.outputDir ?? join(import.meta.dirname, "..", ".output");
    const summary = summarize(this.tests, this.count, KNOWN_GLITCHES, GATING);
    mkdirSync(outputDir, { recursive: true });
    writeFileSync(
      join(outputDir, "glitches.json"),
      `${JSON.stringify({ status: result.status, durationMs: Date.now() - this.started, ...summary.json }, null, 2)}\n`,
    );
    writeFileSync(join(outputDir, "glitches.md"), summary.markdown);
    const counts = CATEGORIES.map((category) => `${category} ${summary.json.counts[category]}`);
    process.stdout.write(
      `\nGlitch sentinels: ${summary.json.findings} findings in ${summary.json.testsWithFindings} of ${this.count} tests (${counts.join(", ")}; not known: ${summary.json.newFindings}); ${join(outputDir, "glitches.md")}\n`,
    );
  }

  printsToStdio(): boolean {
    return false;
  }
}
