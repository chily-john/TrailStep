import {
  type authoring,
  parseStorageCleanerReport,
  type ResolvedStorageCleanerEntry,
  type StorageLifecycleCleanerInvoker,
  type StorageLifecycleCleanerOutcome,
  type StorageLifecycleCleanerRunResult,
} from "@trailstep/core";
import { runCleanerProcess } from "./cleaner-process.js";
import { CleanerResolutionError, resolveStorageCleanerReference } from "./cleaner-resolution.js";

const MAX_CLEANER_TEXT_LENGTH = 1000;

/**
 * Create the CLI cleaner invoker passed to the core sweep envelope.
 *
 * Cleaners resolve and run sequentially in declaration order; every failure
 * (resolution, process crash, timeout, invalid JSON/report) is isolated to its
 * own result and never aborts later cleaners or built-in actions.
 */
export function createCliStorageLifecycleCleanerInvoker(): StorageLifecycleCleanerInvoker {
  return async (invocation) => {
    const results: StorageLifecycleCleanerRunResult[] = [];
    for (const entry of invocation.cleaners) {
      results.push(await runOneCleaner(entry, invocation.request));
    }
    return results;
  };
}

async function runOneCleaner(
  entry: ResolvedStorageCleanerEntry,
  baseRequest: authoring.StorageCleanerBaseRequest,
): Promise<StorageLifecycleCleanerRunResult> {
  const mode = baseRequest.mode;
  let resolved: Awaited<ReturnType<typeof resolveStorageCleanerReference>>;
  try {
    resolved = await resolveStorageCleanerReference(entry.ref, {
      projectRoot: baseRequest.projectRoot,
    });
  } catch (error) {
    const message =
      error instanceof CleanerResolutionError || error instanceof Error
        ? error.message
        : String(error);
    return failureResult(entry.ref, "resolution-error", mode, message);
  }

  const request: authoring.StorageCleanerRequest = {
    schemaVersion: baseRequest.schemaVersion,
    mode: baseRequest.mode,
    projectRoot: baseRequest.projectRoot,
    trailstepRoot: baseRequest.trailstepRoot,
    runsRoot: baseRequest.runsRoot,
    now: baseRequest.now,
    runs: baseRequest.runs,
    options: entry.options,
  };
  const processResult = await runCleanerProcess({
    modulePath: resolved.modulePath,
    exportName: resolved.exportName,
    request,
    timeoutMs: entry.timeoutMs,
  });
  if (processResult.outcome !== "ok") {
    return failureResult(
      entry.ref,
      processResult.outcome,
      mode,
      processResult.message ?? "Storage cleaner failed.",
    );
  }

  const parsed = parseStorageCleanerReport(processResult.result);
  if (!parsed.ok) {
    return failureResult(entry.ref, "invalid-report", mode, parsed.reason);
  }
  const report = parsed.report;
  return {
    ref: entry.ref,
    outcome: "ok",
    mode,
    actions: report.actions,
    skipped: report.skipped,
    failures: report.failures,
    warnings: report.warnings,
    ...(report.summary === undefined ? {} : { summary: report.summary }),
  };
}

function failureResult(
  ref: string,
  outcome: StorageLifecycleCleanerOutcome,
  mode: "plan" | "apply",
  message: string,
): StorageLifecycleCleanerRunResult {
  return {
    ref,
    outcome,
    mode,
    actions: [],
    skipped: [],
    failures: [{ target: boundText(ref), message: boundText(message) }],
    warnings: [],
  };
}

function boundText(value: string): string {
  const text = value.length === 0 ? "storage-cleaner" : value;
  return text.length <= MAX_CLEANER_TEXT_LENGTH ? text : text.slice(0, MAX_CLEANER_TEXT_LENGTH);
}
