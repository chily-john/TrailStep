import type { TrailStepStorageLifecycleCleanerConfig } from "../../../contracts/agents/agents.types.js";
import {
  parseStorageCleanerReport,
  STORAGE_CLEANER_PROTOCOL_VERSION,
  type StorageCleanerBaseRequest,
  type StorageCleanerFailure,
  type StorageCleanerMode,
  type StorageCleanerRunInventory,
} from "../../../contracts/trailstep/trailstep.js";
import { errorMessage, isPlainObject } from "../../../json/json.js";
import {
  type ResolvedStorageCleanerEntry,
  STORAGE_LIFECYCLE_CLEANER_OUTCOMES,
  type StorageLifecycleCleanerInvoker,
  type StorageLifecycleCleanerOutcome,
  type StorageLifecycleCleanerRunResult,
} from "./cleanup/cleanup.js";
import { collectStorageLifecycleRunInventory } from "./inventory.js";

const DEFAULT_STORAGE_CLEANER_TIMEOUT_MS = 60_000;
const MAX_STORAGE_CLEANER_TIMEOUT_MS = 600_000;
const MAX_STORAGE_CLEANER_TEXT_LENGTH = 1000;
const CLEANER_OUTCOMES: ReadonlySet<string> = new Set(STORAGE_LIFECYCLE_CLEANER_OUTCOMES);

export function resolveStorageCleanerEntries(
  raw: readonly TrailStepStorageLifecycleCleanerConfig[] | undefined,
): readonly ResolvedStorageCleanerEntry[] | undefined {
  if (raw === undefined || raw.length === 0) {
    return undefined;
  }
  return raw.map((entry) => ({
    ref: entry.ref,
    options: entry.options ?? {},
    timeoutMs: resolveTimeoutMs(entry.timeoutMs),
  }));
}

function resolveTimeoutMs(timeoutMs: number | undefined): number {
  if (
    timeoutMs === undefined ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > MAX_STORAGE_CLEANER_TIMEOUT_MS
  ) {
    return DEFAULT_STORAGE_CLEANER_TIMEOUT_MS;
  }
  return timeoutMs;
}

/** Results reported for configured cleaners when the lifecycle is disabled. */
export function skippedDisabledCleanerResults(
  cleaners: readonly ResolvedStorageCleanerEntry[],
  mode: StorageCleanerMode,
): readonly StorageLifecycleCleanerRunResult[] {
  return cleaners.map((entry) => baseResult(entry.ref, "skipped-disabled", mode));
}

interface ExecuteStorageLifecycleCleanersOptions {
  readonly cleaners: readonly ResolvedStorageCleanerEntry[];
  readonly mode: StorageCleanerMode;
  readonly projectRoot: string;
  readonly trailstepRoot: string;
  readonly runsRoot: string;
  readonly now: Date;
  readonly cleanerInvoker?: StorageLifecycleCleanerInvoker;
}

/**
 * Collect one run inventory, build one base request and invoke the configured
 * cleaner invoker exactly once. Invoker throws, missing results, duplicates,
 * out-of-order results and malformed results are isolated into per-cleaner
 * results in declaration order so built-ins and later cleaners never abort.
 */
export async function executeStorageLifecycleCleaners(
  options: ExecuteStorageLifecycleCleanersOptions,
): Promise<readonly StorageLifecycleCleanerRunResult[]> {
  const inventory: StorageCleanerRunInventory = await collectStorageLifecycleRunInventory({
    runsRoot: options.runsRoot,
    trailstepRoot: options.trailstepRoot,
    now: options.now,
  });
  const request: StorageCleanerBaseRequest = {
    schemaVersion: STORAGE_CLEANER_PROTOCOL_VERSION,
    mode: options.mode,
    projectRoot: options.projectRoot,
    trailstepRoot: options.trailstepRoot,
    runsRoot: options.runsRoot,
    now: options.now.toISOString(),
    runs: inventory,
  };
  const invoker = options.cleanerInvoker;
  if (invoker === undefined) {
    return options.cleaners.map((entry) =>
      failedResult(
        entry.ref,
        "runtime-error",
        options.mode,
        `Storage cleaner invoker is not configured for ${entry.ref}.`,
      ),
    );
  }
  let rawResults: unknown;
  try {
    rawResults = await invoker({ cleaners: options.cleaners, request });
  } catch (error) {
    const message = `Storage cleaner invoker failed: ${errorMessage(error)}`;
    return options.cleaners.map((entry) =>
      failedResult(entry.ref, "runtime-error", options.mode, message),
    );
  }
  return normalizeCleanerResults(options.cleaners, rawResults, options.mode);
}

function normalizeCleanerResults(
  cleaners: readonly ResolvedStorageCleanerEntry[],
  rawResults: unknown,
  mode: StorageCleanerMode,
): readonly StorageLifecycleCleanerRunResult[] {
  if (!Array.isArray(rawResults)) {
    return cleaners.map((entry) =>
      failedResult(
        entry.ref,
        "runtime-error",
        mode,
        "Storage cleaner invoker returned a malformed result list.",
      ),
    );
  }
  const resultsByRef = new Map<string, unknown[]>();
  for (const raw of rawResults) {
    if (!isPlainObject(raw) || typeof raw.ref !== "string") {
      continue;
    }
    const list = resultsByRef.get(raw.ref) ?? [];
    list.push(raw);
    resultsByRef.set(raw.ref, list);
  }
  return cleaners.map((entry) => {
    const matching = resultsByRef.get(entry.ref) ?? [];
    if (matching.length === 0) {
      return failedResult(
        entry.ref,
        "runtime-error",
        mode,
        `Storage cleaner invoker returned no result for ${entry.ref}.`,
      );
    }
    if (matching.length > 1) {
      return failedResult(
        entry.ref,
        "invalid-report",
        mode,
        `Storage cleaner invoker returned duplicate results for ${entry.ref}.`,
      );
    }
    return normalizeOneResult(entry.ref, matching[0], mode);
  });
}

function normalizeOneResult(
  ref: string,
  raw: unknown,
  mode: StorageCleanerMode,
): StorageLifecycleCleanerRunResult {
  if (!isPlainObject(raw)) {
    return failedResult(
      ref,
      "invalid-report",
      mode,
      "Storage cleaner invoker returned a malformed result.",
    );
  }
  const outcome = raw.outcome;
  if (typeof outcome !== "string" || !CLEANER_OUTCOMES.has(outcome)) {
    return failedResult(
      ref,
      "invalid-report",
      mode,
      "Storage cleaner result has an unsupported outcome.",
    );
  }
  if (raw.mode !== mode) {
    return failedResult(
      ref,
      "invalid-report",
      mode,
      `Storage cleaner result mode must be "${mode}".`,
    );
  }
  const parsed = parseStorageCleanerReport({
    schemaVersion: STORAGE_CLEANER_PROTOCOL_VERSION,
    actions: raw.actions,
    skipped: raw.skipped,
    failures: raw.failures,
    warnings: raw.warnings,
    ...(raw.summary === undefined ? {} : { summary: raw.summary }),
  });
  if (!parsed.ok) {
    return failedResult(ref, "invalid-report", mode, parsed.reason);
  }
  const cleanerOutcome = outcome as StorageLifecycleCleanerOutcome;
  const report = parsed.report;
  const failures =
    cleanerOutcome === "ok" || cleanerOutcome === "skipped-disabled" || report.failures.length > 0
      ? report.failures
      : [synthesizedFailure(ref, outcomeFailureMessage(cleanerOutcome))];
  return {
    ref,
    outcome: cleanerOutcome,
    mode,
    actions: report.actions,
    skipped: report.skipped,
    failures,
    warnings: report.warnings,
    ...(report.summary === undefined ? {} : { summary: report.summary }),
  };
}

function baseResult(
  ref: string,
  outcome: StorageLifecycleCleanerOutcome,
  mode: StorageCleanerMode,
): StorageLifecycleCleanerRunResult {
  return {
    ref,
    outcome,
    mode,
    actions: [],
    skipped: [],
    failures: [],
    warnings: [],
  };
}

function failedResult(
  ref: string,
  outcome: StorageLifecycleCleanerOutcome,
  mode: StorageCleanerMode,
  message: string,
): StorageLifecycleCleanerRunResult {
  return {
    ref,
    outcome,
    mode,
    actions: [],
    skipped: [],
    failures: [synthesizedFailure(ref, message)],
    warnings: [],
  };
}

function synthesizedFailure(target: string, message: string): StorageCleanerFailure {
  return {
    target: boundText(target),
    message: boundText(message),
  };
}

function boundText(value: string): string {
  const text = value.length === 0 ? "storage-cleaner" : value;
  return text.length <= MAX_STORAGE_CLEANER_TEXT_LENGTH
    ? text
    : text.slice(0, MAX_STORAGE_CLEANER_TEXT_LENGTH);
}

function outcomeFailureMessage(outcome: StorageLifecycleCleanerOutcome): string {
  switch (outcome) {
    case "timed-out":
      return "Storage cleaner timed out.";
    case "aborted":
      return "Storage cleaner was aborted.";
    case "runtime-error":
      return "Storage cleaner failed at runtime.";
    case "resolution-error":
      return "Storage cleaner could not be resolved.";
    case "invalid-report":
      return "Storage cleaner returned an invalid report.";
    case "ok":
    case "skipped-disabled":
      return "Storage cleaner did not complete successfully.";
  }
}
