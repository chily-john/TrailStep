import { isPlainObject } from "../../../json/json.js";
import type { LifecycleTerminalState } from "../../events/events.types.js";
import type {
  StorageEligibilityCode,
  StorageEventReadStatus,
  StorageLockObservation,
} from "./storage-eligibility.js";

/** Wire protocol version for the storage-cleaner request/report envelope. */
export const STORAGE_CLEANER_PROTOCOL_VERSION = 1 as const;

export type StorageCleanerMode = "plan" | "apply";

export type StorageCleanerEligibilityCode =
  | StorageEligibilityCode
  | "archive-invalid"
  | "archive-pinned"
  | "inventory-unreadable";

interface StorageCleanerEligibilityProjection {
  readonly eligible: boolean;
  readonly code: StorageCleanerEligibilityCode;
  readonly message: string;
  readonly eventRead?: StorageEventReadStatus;
  readonly lock?: StorageLockObservation;
  readonly terminalState?: LifecycleTerminalState;
  readonly workflowId?: string;
}

/**
 * Eligibility projection for one inventory entry. `eligible` is true only
 * when core proved eligibility; a cleaner must treat this as the sole
 * authority and never infer a bare `status` from a run summary. The
 * projection differs from the core mutation-gate assessment (which also
 * carries track/terminal-event observation) by naming its inventory
 * `source`.
 */
export interface StorageCleanerRunEligibility extends StorageCleanerEligibilityProjection {
  readonly source: "hot-run" | "archive";
}

export interface StorageCleanerRunEntry {
  readonly runId: string;
  /** Hot runs only; never derived from an archive or directory suffix. */
  readonly runName?: string;
  readonly archived: boolean;
  readonly runDir?: string;
  readonly statePath?: string;
  readonly branchStatePaths?: readonly string[];
  readonly eligibility: StorageCleanerRunEligibility;
}

/**
 * Inventory snapshot composed once per sweep and shared by plan/apply request
 * modes.
 *
 * Hot-run state reads are the cleaner's bounded obligation (bounded per
 * document and total bytes, plus path containment under `runsRoot`); the
 * inventory itself never reads state documents or interprets cell state. The
 * archive manifest scanner is unchanged and keeps its existing per-file scan
 * bounds, so archive diagnostics are reported honestly through `warnings`
 * rather than claimed as byte-capped hot-state reads.
 */
export interface StorageCleanerRunInventory {
  readonly schemaVersion: typeof STORAGE_CLEANER_PROTOCOL_VERSION;
  readonly complete: boolean;
  readonly entries: readonly StorageCleanerRunEntry[];
  readonly warnings?: readonly string[];
}

export interface StorageCleanerBaseRequest {
  readonly schemaVersion: typeof STORAGE_CLEANER_PROTOCOL_VERSION;
  readonly mode: StorageCleanerMode;
  readonly projectRoot: string;
  readonly trailstepRoot: string;
  readonly runsRoot: string;
  readonly now: string;
  readonly runs: StorageCleanerRunInventory;
}

export interface StorageCleanerRequest extends StorageCleanerBaseRequest {
  readonly options: Readonly<Record<string, unknown>>;
}

export interface StorageCleanerAction {
  readonly kind: string;
  readonly target: string;
  readonly reason: string;
  readonly ownerRunId?: string;
}

export interface StorageCleanerSkip {
  readonly target: string;
  readonly reason: string;
  readonly ownerRunId?: string;
}

export interface StorageCleanerFailure {
  readonly target: string;
  readonly message: string;
  readonly ownerRunId?: string;
}

export interface StorageCleanerReport {
  readonly schemaVersion: typeof STORAGE_CLEANER_PROTOCOL_VERSION;
  readonly actions: readonly StorageCleanerAction[];
  readonly skipped: readonly StorageCleanerSkip[];
  readonly failures: readonly StorageCleanerFailure[];
  readonly warnings: readonly string[];
  readonly summary?: string;
}

export type StorageCleaner = (
  request: StorageCleanerRequest,
) => StorageCleanerReport | Promise<StorageCleanerReport>;

const MAX_CLEANER_ACTIONS = 500;
const MAX_CLEANER_SKIPS = 500;
const MAX_CLEANER_FAILURES = 100;
const MAX_CLEANER_WARNINGS = 100;
const MAX_CLEANER_TEXT_LENGTH = 1000;

const REPORT_FIELDS = new Set([
  "schemaVersion",
  "actions",
  "skipped",
  "failures",
  "warnings",
  "summary",
]);
const ACTION_FIELDS = new Set(["kind", "target", "reason", "ownerRunId"]);
const SKIP_FIELDS = new Set(["target", "reason", "ownerRunId"]);
const FAILURE_FIELDS = new Set(["target", "message", "ownerRunId"]);

type StorageCleanerRefParseResult =
  | { readonly ok: true; readonly ref: string }
  | { readonly ok: false; readonly reason: string };

type StorageCleanerReportParseResult =
  | { readonly ok: true; readonly report: StorageCleanerReport }
  | { readonly ok: false; readonly reason: string };

/**
 * Parse and reject invalid cleaner references of the form
 * `<module-or-package>#<exportName>`.
 *
 * Whitespace and control characters, missing or multiple/empty `#` halves,
 * absolute paths, `node_modules` segments and URL schemes are rejected. The
 * parsed ref is returned unchanged; callers must not normalize invalid input
 * into a valid reference.
 */
export function parseStorageCleanerRef(raw: unknown): StorageCleanerRefParseResult {
  if (typeof raw !== "string" || raw.length === 0) {
    return { ok: false, reason: "cleaner ref must be a non-empty string." };
  }
  // biome-ignore lint/suspicious/noControlCharactersInRegex: explicit NUL/control rejection
  if (/\s/u.test(raw) || /[\u0000-\u001F\u007F]/u.test(raw)) {
    return { ok: false, reason: "cleaner ref must not contain whitespace or control characters." };
  }
  const separator = raw.indexOf("#");
  if (separator === -1) {
    return { ok: false, reason: "cleaner ref must include a # separating module and export." };
  }
  if (raw.indexOf("#", separator + 1) !== -1) {
    return { ok: false, reason: "cleaner ref must contain exactly one # separator." };
  }
  const modulePart = raw.slice(0, separator);
  const exportName = raw.slice(separator + 1);
  if (modulePart.length === 0) {
    return { ok: false, reason: "cleaner ref module part before # must be non-empty." };
  }
  if (exportName.length === 0) {
    return { ok: false, reason: "cleaner ref export name after # must be non-empty." };
  }
  if (modulePart.startsWith("/") || modulePart.startsWith("\\") || /^[A-Za-z]:/u.test(modulePart)) {
    return { ok: false, reason: "cleaner ref must not use an absolute path." };
  }
  if (modulePart.includes("\\")) {
    return { ok: false, reason: "cleaner ref module path must use forward slashes." };
  }
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/u.test(modulePart)) {
    return { ok: false, reason: "cleaner ref must not use a URL scheme." };
  }
  if (modulePart.split("/").includes("node_modules")) {
    return { ok: false, reason: "cleaner ref must not contain a node_modules segment." };
  }
  return { ok: true, ref: raw };
}

/**
 * Validate one cleaner report envelope fail-closed.
 *
 * Version, required arrays/strings, bounded collection sizes (actions/skips
 * 500, failures/warnings 100), bounded reason/message text (1000 characters)
 * and unknown object fields are checked; any violation returns
 * `{ ok: false }` so callers record `invalid-report` without executing partial
 * report contents.
 */
export function parseStorageCleanerReport(value: unknown): StorageCleanerReportParseResult {
  if (!isPlainObject(value)) {
    return { ok: false, reason: "cleaner report must be a plain object." };
  }
  const unknownReportField = firstUnknownField(value, REPORT_FIELDS);
  if (unknownReportField !== undefined) {
    return { ok: false, reason: `cleaner report has unsupported field "${unknownReportField}".` };
  }
  if (value.schemaVersion !== STORAGE_CLEANER_PROTOCOL_VERSION) {
    return {
      ok: false,
      reason: `cleaner report schemaVersion must be ${STORAGE_CLEANER_PROTOCOL_VERSION}.`,
    };
  }
  const actionsInput = value.actions;
  if (!Array.isArray(actionsInput)) {
    return { ok: false, reason: "cleaner report actions must be an array." };
  }
  if (actionsInput.length > MAX_CLEANER_ACTIONS) {
    return {
      ok: false,
      reason: `cleaner report actions must contain at most ${MAX_CLEANER_ACTIONS} entries.`,
    };
  }
  const skippedInput = value.skipped;
  if (!Array.isArray(skippedInput)) {
    return { ok: false, reason: "cleaner report skipped must be an array." };
  }
  if (skippedInput.length > MAX_CLEANER_SKIPS) {
    return {
      ok: false,
      reason: `cleaner report skipped must contain at most ${MAX_CLEANER_SKIPS} entries.`,
    };
  }
  const failuresInput = value.failures;
  if (!Array.isArray(failuresInput)) {
    return { ok: false, reason: "cleaner report failures must be an array." };
  }
  if (failuresInput.length > MAX_CLEANER_FAILURES) {
    return {
      ok: false,
      reason: `cleaner report failures must contain at most ${MAX_CLEANER_FAILURES} entries.`,
    };
  }
  const warningsInput = value.warnings;
  if (!Array.isArray(warningsInput)) {
    return { ok: false, reason: "cleaner report warnings must be an array." };
  }
  if (warningsInput.length > MAX_CLEANER_WARNINGS) {
    return {
      ok: false,
      reason: `cleaner report warnings must contain at most ${MAX_CLEANER_WARNINGS} entries.`,
    };
  }

  const actions: StorageCleanerAction[] = [];
  for (let index = 0; index < actionsInput.length; index += 1) {
    const parsed = parseAction(actionsInput[index], index);
    if (!parsed.ok) {
      return { ok: false, reason: parsed.reason };
    }
    actions.push(parsed.value);
  }
  const skipped: StorageCleanerSkip[] = [];
  for (let index = 0; index < skippedInput.length; index += 1) {
    const parsed = parseSkip(skippedInput[index], index);
    if (!parsed.ok) {
      return { ok: false, reason: parsed.reason };
    }
    skipped.push(parsed.value);
  }
  const failures: StorageCleanerFailure[] = [];
  for (let index = 0; index < failuresInput.length; index += 1) {
    const parsed = parseFailure(failuresInput[index], index);
    if (!parsed.ok) {
      return { ok: false, reason: parsed.reason };
    }
    failures.push(parsed.value);
  }
  const warnings: string[] = [];
  for (let index = 0; index < warningsInput.length; index += 1) {
    const warning = warningsInput[index];
    if (typeof warning !== "string" || warning.length === 0) {
      return { ok: false, reason: `cleaner report warnings[${index}] must be a non-empty string.` };
    }
    if (warning.length > MAX_CLEANER_TEXT_LENGTH) {
      return {
        ok: false,
        reason: `cleaner report warnings[${index}] must be at most ${MAX_CLEANER_TEXT_LENGTH} characters.`,
      };
    }
    warnings.push(warning);
  }

  const summary = value.summary;
  if (summary !== undefined) {
    if (typeof summary !== "string" || summary.length === 0) {
      return {
        ok: false,
        reason: "cleaner report summary must be a non-empty string when present.",
      };
    }
    if (summary.length > MAX_CLEANER_TEXT_LENGTH) {
      return {
        ok: false,
        reason: `cleaner report summary must be at most ${MAX_CLEANER_TEXT_LENGTH} characters.`,
      };
    }
  }

  return {
    ok: true,
    report: {
      schemaVersion: STORAGE_CLEANER_PROTOCOL_VERSION,
      actions,
      skipped,
      failures,
      warnings,
      ...(summary === undefined ? {} : { summary }),
    },
  };
}

type FieldParseResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string };

function firstUnknownField(
  value: Readonly<Record<string, unknown>>,
  allowed: ReadonlySet<string>,
): string | undefined {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      return key;
    }
  }
  return undefined;
}

function parseAction(value: unknown, index: number): FieldParseResult<StorageCleanerAction> {
  if (!isPlainObject(value)) {
    return { ok: false, reason: `cleaner report actions[${index}] must be a plain object.` };
  }
  const unknown = firstUnknownField(value, ACTION_FIELDS);
  if (unknown !== undefined) {
    return {
      ok: false,
      reason: `cleaner report actions[${index}] has unsupported field "${unknown}".`,
    };
  }
  const kind = readNonEmptyString(value.kind, `actions[${index}].kind`);
  if (!kind.ok) {
    return kind;
  }
  const target = readNonEmptyString(value.target, `actions[${index}].target`);
  if (!target.ok) {
    return target;
  }
  const reason = readBoundedString(value.reason, `actions[${index}].reason`);
  if (!reason.ok) {
    return reason;
  }
  const ownerRunId = readOptionalNonEmptyString(value.ownerRunId, `actions[${index}].ownerRunId`);
  if (!ownerRunId.ok) {
    return ownerRunId;
  }
  return {
    ok: true,
    value: {
      kind: kind.value,
      target: target.value,
      reason: reason.value,
      ...(ownerRunId.value === undefined ? {} : { ownerRunId: ownerRunId.value }),
    },
  };
}

function parseSkip(value: unknown, index: number): FieldParseResult<StorageCleanerSkip> {
  if (!isPlainObject(value)) {
    return { ok: false, reason: `cleaner report skipped[${index}] must be a plain object.` };
  }
  const unknown = firstUnknownField(value, SKIP_FIELDS);
  if (unknown !== undefined) {
    return {
      ok: false,
      reason: `cleaner report skipped[${index}] has unsupported field "${unknown}".`,
    };
  }
  const target = readNonEmptyString(value.target, `skipped[${index}].target`);
  if (!target.ok) {
    return target;
  }
  const reason = readBoundedString(value.reason, `skipped[${index}].reason`);
  if (!reason.ok) {
    return reason;
  }
  const ownerRunId = readOptionalNonEmptyString(value.ownerRunId, `skipped[${index}].ownerRunId`);
  if (!ownerRunId.ok) {
    return ownerRunId;
  }
  return {
    ok: true,
    value: {
      target: target.value,
      reason: reason.value,
      ...(ownerRunId.value === undefined ? {} : { ownerRunId: ownerRunId.value }),
    },
  };
}

function parseFailure(value: unknown, index: number): FieldParseResult<StorageCleanerFailure> {
  if (!isPlainObject(value)) {
    return { ok: false, reason: `cleaner report failures[${index}] must be a plain object.` };
  }
  const unknown = firstUnknownField(value, FAILURE_FIELDS);
  if (unknown !== undefined) {
    return {
      ok: false,
      reason: `cleaner report failures[${index}] has unsupported field "${unknown}".`,
    };
  }
  const target = readNonEmptyString(value.target, `failures[${index}].target`);
  if (!target.ok) {
    return target;
  }
  const message = readBoundedString(value.message, `failures[${index}].message`);
  if (!message.ok) {
    return message;
  }
  const ownerRunId = readOptionalNonEmptyString(value.ownerRunId, `failures[${index}].ownerRunId`);
  if (!ownerRunId.ok) {
    return ownerRunId;
  }
  return {
    ok: true,
    value: {
      target: target.value,
      message: message.value,
      ...(ownerRunId.value === undefined ? {} : { ownerRunId: ownerRunId.value }),
    },
  };
}

function readNonEmptyString(value: unknown, path: string): FieldParseResult<string> {
  if (typeof value !== "string" || value.length === 0) {
    return { ok: false, reason: `cleaner report ${path} must be a non-empty string.` };
  }
  return { ok: true, value };
}

function readOptionalNonEmptyString(
  value: unknown,
  path: string,
): FieldParseResult<string | undefined> {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }
  return readNonEmptyString(value, path);
}

function readBoundedString(value: unknown, path: string): FieldParseResult<string> {
  if (typeof value !== "string" || value.length === 0) {
    return { ok: false, reason: `cleaner report ${path} must be a non-empty string.` };
  }
  if (value.length > MAX_CLEANER_TEXT_LENGTH) {
    return {
      ok: false,
      reason: `cleaner report ${path} must be at most ${MAX_CLEANER_TEXT_LENGTH} characters.`,
    };
  }
  return { ok: true, value };
}
