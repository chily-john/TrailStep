/**
 * Front door for the agent-targeting family: target resolution and the
 * provider-facing spawn retry policy.
 *
 * The configuration shapes this family resolves live at rank 0 in
 * `contracts/agents/agents.types.js`; the nested `parse-trailstep-config`
 * family has its own door.
 */

export { resolveAgentTargets } from "./resolve-agent-targets.js";
export type { ResolveSpawnRetryPolicyOptions, SpawnRetryPolicy } from "./spawn-retry-policy.js";
export {
  BUILT_IN_SPAWN_RETRY_POLICY,
  checkSpawnRetryBaseDelayMsValue,
  checkSpawnRetryFactorValue,
  checkSpawnRetryMaxAttemptsValue,
  checkSpawnRetryMaxDelayMsValue,
  resolveSpawnRetryPolicy,
  sleep,
  spawnRetryDelayMs,
  validateSpawnRetryPolicy,
} from "./spawn-retry-policy.js";
export type {
  DirectWorkflowSourceResolution,
  RegisteredWorkflowLookup,
  RegisteredWorkflowLookupLayers,
  WorkflowRegistry,
} from "./workflow-reference.js";
export {
  isDirectWorkflowFileReference,
  lookupRegisteredWorkflowTarget,
  parseWorkflowRegistryConfig,
  resolveDirectWorkflowSourcePath,
} from "./workflow-reference.js";
