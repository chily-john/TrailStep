import { describe, expect, it } from "vitest";
import type { Reporter, TestCase } from "vitest/node";

import { withEnv } from "./sandbox.js";
import {
  DEFAULT_SLOW_TEST_THRESHOLD_MS,
  SLOW_TEST_THRESHOLD_ENV,
  SlowTestReporter,
} from "./vitest-slow-reporter.js";

function syntheticTestCase(options: {
  readonly name: string;
  readonly durationMs: number;
  readonly file?: string;
}): Parameters<SlowTestReporter["onTestCaseResult"]>[0] {
  return {
    fullName: options.name,
    module: { relativeModuleId: options.file ?? "src/synthetic.test.ts" },
    diagnostic: () => ({ duration: options.durationMs }),
  };
}

function captureReporter(options: { readonly thresholdMs?: number } = {}) {
  const lines: string[] = [];
  const reporter = new SlowTestReporter({
    ...options,
    write: (line) => lines.push(line),
  });
  return { reporter, lines };
}

describe("SlowTestReporter", () => {
  it("reports only tests slower than the threshold, sorted by duration", () => {
    const { reporter, lines } = captureReporter({ thresholdMs: 2_000 });

    reporter.onTestCaseResult(
      syntheticTestCase({ name: "at threshold", durationMs: 2_000, file: "src/edge.test.ts" }),
    );
    reporter.onTestCaseResult(
      syntheticTestCase({ name: "slower", durationMs: 2_500, file: "src/slow.test.ts" }),
    );
    reporter.onTestCaseResult(
      syntheticTestCase({ name: "fast", durationMs: 100, file: "src/fast.test.ts" }),
    );
    reporter.onTestCaseResult(
      syntheticTestCase({ name: "slowest", durationMs: 4_100, file: "src/slowest.test.ts" }),
    );
    expect(lines).toEqual([]);

    reporter.onTestRunEnd();

    expect(lines).toEqual([
      "Vitest slow tests (>2000ms): 2",
      "  4100ms  src/slowest.test.ts > slowest",
      "  2500ms  src/slow.test.ts > slower",
    ]);
  });

  it("reads the threshold from the environment and falls back on invalid values", () => {
    const envLines: string[] = [];
    withEnv({ [SLOW_TEST_THRESHOLD_ENV]: "1500" }, () => {
      const reporter = new SlowTestReporter({ write: (line) => envLines.push(line) });
      reporter.onTestCaseResult(syntheticTestCase({ name: "not slow", durationMs: 1_500 }));
      reporter.onTestCaseResult(syntheticTestCase({ name: "slow", durationMs: 1_501 }));
      reporter.onTestRunEnd();
    });
    expect(envLines).toEqual([
      "Vitest slow tests (>1500ms): 1",
      "  1501ms  src/synthetic.test.ts > slow",
    ]);

    const fallbackLines: string[] = [];
    withEnv({ [SLOW_TEST_THRESHOLD_ENV]: "not-a-number" }, () => {
      const reporter = new SlowTestReporter({ write: (line) => fallbackLines.push(line) });
      reporter.onTestCaseResult(
        syntheticTestCase({ name: "below default", durationMs: DEFAULT_SLOW_TEST_THRESHOLD_MS }),
      );
      reporter.onTestCaseResult(
        syntheticTestCase({
          name: "above default",
          durationMs: DEFAULT_SLOW_TEST_THRESHOLD_MS + 1,
        }),
      );
      reporter.onTestRunEnd();
    });
    expect(fallbackLines).toEqual([
      `Vitest slow tests (>${DEFAULT_SLOW_TEST_THRESHOLD_MS}ms): 1`,
      `  ${DEFAULT_SLOW_TEST_THRESHOLD_MS + 1}ms  src/synthetic.test.ts > above default`,
    ]);
  });

  it("stays structurally compatible with Vitest's Reporter and TestCase contracts", () => {
    const reporter: Reporter = new SlowTestReporter({ write: () => undefined });
    const acceptsVitestTestCase = (testCase: TestCase): void => {
      new SlowTestReporter({ write: () => undefined }).onTestCaseResult(testCase);
    };
    expect(reporter).toBeInstanceOf(SlowTestReporter);
    expect(typeof acceptsVitestTestCase).toBe("function");
  });

  it("prints nothing when no test exceeds the threshold", () => {
    const { reporter, lines } = captureReporter({ thresholdMs: 2_000 });
    reporter.onTestCaseResult(syntheticTestCase({ name: "fast", durationMs: 500 }));
    reporter.onTestRunEnd();
    expect(lines).toEqual([]);
  });
});
