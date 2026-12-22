import type { TrailStepStorageConfig } from "../../../../../contracts/agents/agents.types.js";
import { parseStorageLifecycleDurationDays } from "../../../../../contracts/trailstep/trailstep.js";
import { isRecord } from "../../../../../json/json.js";
import { parseOptionalStringArray } from "../../../manifests/manifests.js";

const VALID_RUN_ON = new Set(["run", "open", "runs"]);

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
  };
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
