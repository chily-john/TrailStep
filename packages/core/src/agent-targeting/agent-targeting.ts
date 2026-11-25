/**
 * Front door for the agent-targeting family: configuration shapes plus target
 * resolution. The nested `parse-trailstep-config` family has its own door.
 */

export { resolveAgentTargets } from "./resolve-agent-targets.js";
export type {
  ResolveSpawnRetryPolicyOptions,
  SpawnRetryPolicy,
  SpawnRetryPolicyInput,
} from "./spawn-retry-policy.js";
export {
  BUILT_IN_SPAWN_RETRY_POLICY,
  resolveSpawnRetryPolicy,
  sleep,
  spawnRetryDelayMs,
  validateSpawnRetryPolicy,
} from "./spawn-retry-policy.js";
export type {
  ResolveAgentTargetsOptions,
  TrailStepAgentMappings,
  TrailStepAgentTarget,
  TrailStepConfig,
  TrailStepCustomProviderConfig,
  TrailStepCustomProviderModelOverrideSupport,
  TrailStepCustomProviderThinkingOverrideSupport,
  TrailStepEvidenceSettings,
  TrailStepMcpConfig,
  TrailStepSettings,
  TrailStepStorageConfig,
  TrailStepStorageLifecycleConfig,
  TrailStepStorageLifecycleRetentionConfig,
  TrailStepWorkflowConfig,
} from "./targeting.types.js";
