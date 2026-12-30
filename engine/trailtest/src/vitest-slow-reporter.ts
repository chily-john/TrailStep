/**
 * Minimal structural subset of Vitest's `TestCase` consumed by the reporter.
 * Keeping it local means the published `@trailstep/trailtest` public types do
 * not require `vitest` to be installed as a dependency; the unit test asserts
 * assignability against the real Vitest types.
 */
interface SlowTestDiagnostic {
  readonly duration: number;
}

interface SlowTestModule {
  readonly relativeModuleId: string;
}

interface SlowTestReporterTestCase {
  readonly fullName: string;
  readonly module: SlowTestModule;
  diagnostic(): SlowTestDiagnostic | undefined;
}

/** Environment variable that overrides the slow-test reporting threshold (ms). */
export const SLOW_TEST_THRESHOLD_ENV = "TRAILSTEP_SLOW_TEST_THRESHOLD_MS";

/** Tests slower than this default are reported at the end of a Vitest run. */
export const DEFAULT_SLOW_TEST_THRESHOLD_MS = 2_000;

export interface SlowTestReporterOptions {
  /** Threshold in milliseconds; defaults to the env override or the default. */
  readonly thresholdMs?: number;
  /** Sink for one output line (no trailing newline); defaults to stderr. */
  readonly write?: (line: string) => void;
}

interface SlowTestRecord {
  readonly durationMs: number;
  readonly name: string;
  readonly file: string;
}

function resolveThreshold(override: number | undefined): number {
  if (override !== undefined && Number.isFinite(override) && override >= 0) {
    return override;
  }
  const raw = process.env[SLOW_TEST_THRESHOLD_ENV];
  if (raw !== undefined) {
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return DEFAULT_SLOW_TEST_THRESHOLD_MS;
}

/**
 * Compact Vitest reporter for tests slower than a configurable threshold
 * (default 2000 ms, override with `TRAILSTEP_SLOW_TEST_THRESHOLD_MS`). It
 * writes to stderr and never fails a run, so stdout machine reporters stay
 * intact.
 */
export class SlowTestReporter {
  private readonly thresholdMs: number;
  private readonly write: (line: string) => void;
  private readonly slowTests: SlowTestRecord[] = [];

  constructor(options: SlowTestReporterOptions = {}) {
    this.thresholdMs = resolveThreshold(options.thresholdMs);
    this.write =
      options.write ??
      ((line: string) => {
        process.stderr.write(`${line}\n`);
      });
  }

  onTestCaseResult(testCase: SlowTestReporterTestCase): void {
    const diagnostic = testCase.diagnostic();
    if (diagnostic === undefined || diagnostic.duration <= this.thresholdMs) {
      return;
    }
    this.slowTests.push({
      durationMs: diagnostic.duration,
      name: testCase.fullName,
      file: testCase.module.relativeModuleId,
    });
  }

  onTestRunEnd(): void {
    if (this.slowTests.length === 0) {
      return;
    }
    const sorted = [...this.slowTests].sort(
      (left, right) => right.durationMs - left.durationMs || left.name.localeCompare(right.name),
    );
    this.slowTests.length = 0;
    this.write(`Vitest slow tests (>${this.thresholdMs}ms): ${sorted.length}`);
    for (const record of sorted) {
      this.write(`  ${Math.round(record.durationMs)}ms  ${record.file} > ${record.name}`);
    }
  }
}

export default SlowTestReporter;
