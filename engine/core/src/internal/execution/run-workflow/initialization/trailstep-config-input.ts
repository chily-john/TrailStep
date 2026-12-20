import type { TrailStepConfig } from "../../../../contracts/agents/agents.types.js";
import {
  checkRetryMaxAttemptsValue,
  checkRetryOnValue,
  checkStallTimeoutPolicyValue,
  checkTimeoutPolicyValue,
} from "../../../authoring/policies/policies.js";
import {
  isParsedTrailStepConfig,
  parseTrailStepConfig,
} from "../../../providers/targeting/parse-trailstep-config/parse-trailstep-config.js";
import {
  checkSpawnRetryBaseDelayMsValue,
  checkSpawnRetryFactorValue,
  checkSpawnRetryMaxAttemptsValue,
  checkSpawnRetryMaxDelayMsValue,
} from "../../../providers/targeting/targeting.js";
export type TrailStepConfigInput = TrailStepConfig | Readonly<Record<string, unknown>>;

export function parseTrailStepConfigInput(value: TrailStepConfigInput): TrailStepConfig {
  if (isParsedTrailStepConfig(value) || isFlattenedTrailStepConfig(value)) {
    return value;
  }

  return parseTrailStepConfig(value);
}

function isFlattenedTrailStepConfig(value: TrailStepConfigInput): value is TrailStepConfig {
  if (!isPlainRecord(value) || value.version !== 1) {
    return false;
  }

  if (!isPlainRecord(value.customProviders) || !isFlattenedAgentMappings(value.agents)) {
    return false;
  }

  if (value.settings !== undefined && !isFlattenedSettings(value.settings)) {
    return false;
  }

  if (value.workflows === undefined) {
    return true;
  }

  if (!isPlainRecord(value.workflows)) {
    return false;
  }

  return Object.values(value.workflows).every(
    (workflow) =>
      isPlainRecord(workflow) &&
      (workflow.agents === undefined || isFlattenedAgentMappings(workflow.agents)) &&
      (workflow.settings === undefined || isFlattenedSettings(workflow.settings)),
  );
}

function isFlattenedSettings(value: unknown): value is NonNullable<TrailStepConfig["settings"]> {
  if (!isPlainRecord(value)) {
    return false;
  }
  if (value.retry !== undefined) {
    if (!isPlainRecord(value.retry)) {
      return false;
    }
    if (
      value.retry.maxAttempts !== undefined &&
      !checkRetryMaxAttemptsValue(value.retry.maxAttempts).ok
    ) {
      return false;
    }
    if (value.retry.retryOn !== undefined && !checkRetryOnValue(value.retry.retryOn).ok) {
      return false;
    }
  }
  if (value.timeout !== undefined && !checkTimeoutPolicyValue(value.timeout).ok) {
    return false;
  }
  if (value.stallTimeout !== undefined && !checkStallTimeoutPolicyValue(value.stallTimeout).ok) {
    return false;
  }
  if (value.spawnRetry !== undefined) {
    if (!isPlainRecord(value.spawnRetry)) {
      return false;
    }
    if (
      value.spawnRetry.maxAttempts !== undefined &&
      !checkSpawnRetryMaxAttemptsValue(value.spawnRetry.maxAttempts).ok
    ) {
      return false;
    }
    if (
      value.spawnRetry.baseDelayMs !== undefined &&
      !checkSpawnRetryBaseDelayMsValue(value.spawnRetry.baseDelayMs).ok
    ) {
      return false;
    }
    if (
      value.spawnRetry.factor !== undefined &&
      !checkSpawnRetryFactorValue(value.spawnRetry.factor).ok
    ) {
      return false;
    }
    if (
      value.spawnRetry.maxDelayMs !== undefined &&
      !checkSpawnRetryMaxDelayMsValue(value.spawnRetry.maxDelayMs).ok
    ) {
      return false;
    }
  }
  return true;
}

function isFlattenedAgentMappings(value: unknown): value is TrailStepConfig["agents"] {
  return (
    isPlainRecord(value) &&
    Object.values(value).every(
      (targets) => Array.isArray(targets) && targets.every(isFlattenedAgentTarget),
    )
  );
}

function isFlattenedAgentTarget(
  value: unknown,
): value is TrailStepConfig["agents"][string][number] {
  if (!isPlainRecord(value) || typeof value.provider !== "string") {
    return false;
  }

  if (value.model !== undefined) {
    return typeof value.model === "string" && value.model.trim().length > 0;
  }

  return true;
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
