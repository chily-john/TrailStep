import type { TrailStepStorageConfig } from "../../../../../contracts/agents/agents.types.js";
import {
  parseStorageCleanerRef,
  parseStorageLifecycleDurationDays,
} from "../../../../../contracts/trailstep/trailstep.js";
import { isPlainObject, isRecord } from "../../../../../json/json.js";
import { parseOptionalStringArray } from "../../../manifests/manifests.js";

const VALID_RUN_ON = new Set(["run", "open", "runs"]);
const LIFECYCLE_CLEANER_FIELDS = new Set(["ref", "options", "timeoutMs"]);
const MAX_LIFECYCLE_CLEANER_TIMEOUT_MS = 600_000;

export function parseStorageConfig(
  value: unknown,
  diagnostics: string[],
): TrailStepStorageConfig | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!isRecord(value)) {
    diagnostics.push("storage must be an object when present.");
    return undefined;
  }

  const lifecycle = parseLifecycleConfig(value.lifecycle, diagnostics);
  return lifecycle === undefined ? {} : { lifecycle };
}

function parseLifecycleConfig(
  value: unknown,
  diagnostics: string[],
): NonNullable<TrailStepStorageConfig["lifecycle"]> | undefined {
  if (value === undefined) {
    return undefined;
  }

  if (!isRecord(value)) {
    diagnostics.push("storage.lifecycle must be an object when present.");
    return undefined;
  }

  const runOn = parseOptionalStringArray("storage.lifecycle.runOn", value.runOn, diagnostics);
  if (runOn !== undefined) {
    for (const entry of runOn) {
      if (!VALID_RUN_ON.has(entry)) {
        diagnostics.push("storage.lifecycle.runOn entries must be one of run, open, or runs.");
        break;
      }
    }
  }

  if (value.enabled !== undefined && typeof value.enabled !== "boolean") {
    diagnostics.push("storage.lifecycle.enabled must be a boolean when present.");
  }
  validateThrottle("storage.lifecycle.throttle", value.throttle, diagnostics);

  const retention = parseRetentionConfig("storage.lifecycle", value, diagnostics);
  const tmp = parseRetentionConfig("storage.lifecycle.tmp", value.tmp, diagnostics);
  const workflows = parseWorkflowRetentionConfigs(value.workflows, diagnostics);
  const cleaners = parseLifecycleCleaners(value.cleaners, diagnostics);

  return {
    ...(typeof value.enabled === "boolean" ? { enabled: value.enabled } : {}),
    ...(runOn === undefined ? {} : { runOn: runOn as readonly ("run" | "open" | "runs")[] }),
    ...(typeof value.throttle === "string" &&
    parseStorageLifecycleDurationDays(value.throttle) !== undefined
      ? { throttle: value.throttle }
      : value.throttle === false
        ? { throttle: false }
        : {}),
    ...(retention === undefined ? {} : retention),
    ...(tmp === undefined ? {} : { tmp }),
    ...(workflows === undefined ? {} : { workflows }),
    ...(cleaners === undefined ? {} : { cleaners }),
  };
}

type LifecycleCleanerConfig = NonNullable<
  NonNullable<TrailStepStorageConfig["lifecycle"]>["cleaners"]
>[number];

function parseLifecycleCleaners(
  value: unknown,
  diagnostics: string[],
): NonNullable<NonNullable<TrailStepStorageConfig["lifecycle"]>["cleaners"]> | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!Array.isArray(value)) {
    diagnostics.push("storage.lifecycle.cleaners must be an array when present.");
    return undefined;
  }

  const cleaners: LifecycleCleanerConfig[] = [];
  const firstIndexByRef = new Map<string, number>();
  for (let index = 0; index < value.length; index += 1) {
    const path = `storage.lifecycle.cleaners.${index}`;
    const entry = value[index];
    if (!isPlainObject(entry)) {
      diagnostics.push(`${path} must be a plain object.`);
      continue;
    }

    let valid = true;
    for (const key of Object.keys(entry)) {
      if (!LIFECYCLE_CLEANER_FIELDS.has(key)) {
        diagnostics.push(
          `${path}.${key} is not a supported cleaner field; supported fields are ref, options, timeoutMs.`,
        );
        valid = false;
      }
    }

    let ref: string | undefined;
    if (entry.ref === undefined) {
      diagnostics.push(`${path}.ref is required.`);
      valid = false;
    } else {
      const parsedRef = parseStorageCleanerRef(entry.ref);
      if (!parsedRef.ok) {
        diagnostics.push(`${path}.ref is invalid: ${parsedRef.reason}`);
        valid = false;
      } else {
        const firstIndex = firstIndexByRef.get(parsedRef.ref);
        if (firstIndex !== undefined) {
          diagnostics.push(
            `${path}.ref duplicates ref ${JSON.stringify(parsedRef.ref)} declared at storage.lifecycle.cleaners.${firstIndex}.ref.`,
          );
          valid = false;
        } else {
          firstIndexByRef.set(parsedRef.ref, index);
          ref = parsedRef.ref;
        }
      }
    }

    let options: Readonly<Record<string, unknown>> | undefined;
    if (entry.options !== undefined) {
      options = parseCleanerOptions(`${path}.options`, entry.options, diagnostics);
      if (options === undefined) {
        valid = false;
      }
    }

    if (entry.timeoutMs !== undefined) {
      const timeoutMs = entry.timeoutMs;
      if (
        typeof timeoutMs !== "number" ||
        !Number.isInteger(timeoutMs) ||
        timeoutMs <= 0 ||
        timeoutMs > MAX_LIFECYCLE_CLEANER_TIMEOUT_MS
      ) {
        diagnostics.push(
          `${path}.timeoutMs must be a positive integer at most ${MAX_LIFECYCLE_CLEANER_TIMEOUT_MS}.`,
        );
        valid = false;
      }
    }

    if (valid && ref !== undefined) {
      cleaners.push({
        ref,
        ...(options === undefined ? {} : { options }),
        ...(typeof entry.timeoutMs === "number" ? { timeoutMs: entry.timeoutMs } : {}),
      });
    }
  }
  return cleaners;
}

function parseCleanerOptions(
  path: string,
  value: unknown,
  diagnostics: string[],
): Readonly<Record<string, unknown>> | undefined {
  if (!isPlainObject(value)) {
    diagnostics.push(`${path} must be a plain JSON object when present.`);
    return undefined;
  }
  if (!validateJsonValue(value, path, diagnostics, new Set())) {
    return undefined;
  }
  return value;
}

function validateJsonValue(
  value: unknown,
  path: string,
  diagnostics: string[],
  seen: Set<object>,
): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return true;
  }
  if (typeof value === "number") {
    if (Number.isFinite(value)) {
      return true;
    }
    diagnostics.push(`${path} must be a finite JSON number.`);
    return false;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      diagnostics.push(`${path} must not contain circular references.`);
      return false;
    }
    seen.add(value);
    for (let index = 0; index < value.length; index += 1) {
      if (!validateJsonValue(value[index], `${path}[${index}]`, diagnostics, seen)) {
        seen.delete(value);
        return false;
      }
    }
    seen.delete(value);
    return true;
  }
  if (!isPlainObject(value)) {
    diagnostics.push(`${path} must be a plain JSON value.`);
    return false;
  }
  if (seen.has(value)) {
    diagnostics.push(`${path} must not contain circular references.`);
    return false;
  }
  seen.add(value);
  for (const [key, child] of Object.entries(value)) {
    if (!validateJsonValue(child, `${path}.${key}`, diagnostics, seen)) {
      seen.delete(value);
      return false;
    }
  }
  seen.delete(value);
  return true;
}

function parseWorkflowRetentionConfigs(
  value: unknown,
  diagnostics: string[],
): NonNullable<NonNullable<TrailStepStorageConfig["lifecycle"]>["workflows"]> | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    diagnostics.push("storage.lifecycle.workflows must be an object when present.");
    return undefined;
  }

  const workflows: Record<
    string,
    NonNullable<NonNullable<TrailStepStorageConfig["lifecycle"]>["workflows"]>[string]
  > = {};
  for (const [workflowId, config] of Object.entries(value)) {
    const parsed = parseRetentionConfig(
      `storage.lifecycle.workflows.${workflowId}`,
      config,
      diagnostics,
    );
    if (parsed !== undefined) {
      workflows[workflowId] = parsed;
    }
  }
  return workflows;
}

function parseRetentionConfig(
  path: string,
  value: unknown,
  diagnostics: string[],
): NonNullable<NonNullable<TrailStepStorageConfig["lifecycle"]>["workflows"]>[string] | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isRecord(value)) {
    diagnostics.push(`${path} must be an object when present.`);
    return undefined;
  }

  if (Object.hasOwn(value, "compressAfter")) {
    diagnostics.push(`${path}.compressAfter has been renamed to archiveAfter; use archiveAfter.`);
  }
  validateDurationOrFalse(`${path}.archiveAfter`, value.archiveAfter, diagnostics);
  validateDurationOrFalse(`${path}.deleteAfter`, value.deleteAfter, diagnostics);

  return {
    ...(value.archiveAfter === undefined ||
    (value.archiveAfter !== false && typeof value.archiveAfter !== "string")
      ? {}
      : { archiveAfter: value.archiveAfter }),
    ...(value.deleteAfter === undefined ||
    (value.deleteAfter !== false && typeof value.deleteAfter !== "string")
      ? {}
      : { deleteAfter: value.deleteAfter }),
  };
}

function validateThrottle(path: string, value: unknown, diagnostics: string[]): void {
  if (value === undefined || value === false) {
    return;
  }
  if (typeof value === "string" && parseStorageLifecycleDurationDays(value) !== undefined) {
    return;
  }
  diagnostics.push(
    `${path} must be a duration string (for example 1h, 30m, or 2w) or false when present.`,
  );
}

function validateDurationOrFalse(path: string, value: unknown, diagnostics: string[]): void {
  if (value === undefined || value === false) {
    return;
  }
  if (typeof value === "string" && parseStorageLifecycleDurationDays(value) !== undefined) {
    return;
  }
  diagnostics.push(
    `${path} must be a duration string (for example 7d, 12h, or 2w) or false when present.`,
  );
}
