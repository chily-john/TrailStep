import type {
  StorageCleanerAction,
  StorageCleanerFailure,
  StorageCleanerReport,
  StorageCleanerSkip,
} from "@trailstep/authoring";

// Mirrors the caps enforced by parseStorageCleanerReport in
// engine/core/src/contracts/trailstep/storage/storage-cleaner.ts.
const MAX_REPORT_ACTIONS = 500;
const MAX_REPORT_SKIPS = 500;
const MAX_REPORT_FAILURES = 100;
const MAX_REPORT_WARNINGS = 100;
const MAX_REPORT_TEXT_LENGTH = 1000;

export interface ReportCollector {
  readonly actions: StorageCleanerAction[];
  readonly skipped: StorageCleanerSkip[];
  readonly failures: StorageCleanerFailure[];
  readonly warnings: string[];
}

export function emptyCollector(): ReportCollector {
  return { actions: [], skipped: [], failures: [], warnings: [] };
}

export function finishReport(
  mode: "plan" | "apply",
  collector: ReportCollector,
): StorageCleanerReport {
  const actions = [...collector.actions]
    .map((action) => ({ ...action, reason: boundedText(action.reason) }))
    .sort(
      (left, right) =>
        left.target.localeCompare(right.target) ||
        left.kind.localeCompare(right.kind) ||
        left.reason.localeCompare(right.reason) ||
        (left.ownerRunId ?? "").localeCompare(right.ownerRunId ?? ""),
    )
    .slice(0, MAX_REPORT_ACTIONS);
  const skipped = [...collector.skipped]
    .map((skip) => ({ ...skip, reason: boundedText(skip.reason) }))
    .sort(
      (left, right) =>
        left.target.localeCompare(right.target) ||
        left.reason.localeCompare(right.reason) ||
        (left.ownerRunId ?? "").localeCompare(right.ownerRunId ?? ""),
    )
    .slice(0, MAX_REPORT_SKIPS);
  const failures = [...collector.failures]
    .map((failure) => ({ ...failure, message: boundedText(failure.message) }))
    .sort(
      (left, right) =>
        left.target.localeCompare(right.target) ||
        left.message.localeCompare(right.message) ||
        (left.ownerRunId ?? "").localeCompare(right.ownerRunId ?? ""),
    )
    .slice(0, MAX_REPORT_FAILURES);
  const warnings = [...new Set(collector.warnings.map(boundedText))]
    .sort((left, right) => left.localeCompare(right))
    .slice(0, MAX_REPORT_WARNINGS);
  const verb = mode === "plan" ? "Planned" : "Applied";
  return {
    schemaVersion: 1,
    actions,
    skipped,
    failures,
    warnings,
    summary: boundedText(
      `${verb} ${actions.length} action(s), skipped ${skipped.length}, failed ${failures.length}.`,
    ),
  };
}

function boundedText(value: string): string {
  return value.length <= MAX_REPORT_TEXT_LENGTH ? value : value.slice(0, MAX_REPORT_TEXT_LENGTH);
}
