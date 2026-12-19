/**
 * Public surface for the providers owner.
 *
 * Re-exports only: the providers public names live with their owner under
 * `internal/` (or a rank-0 family), and this module is the package seam that
 * `index.ts` names. No state, no logic (S-3).
 */

export type {
  ManagedSessionPromptInjectionMode,
  ProviderWorkingProcessRequest,
  ProviderWorkingProcessResult,
  ProviderWorkingRunner,
} from "../contracts/process/process.types.js";
export type {
  CliCommandSpawnRequest,
  ResolveCliCommandForSpawnOptions,
  ResolvedCliCommandSpawnRequest,
} from "../internal/providers/cli-runtime/process/process.js";
export { resolveCliCommandForSpawn } from "../internal/providers/cli-runtime/process/process.js";
export type {
  ProviderModelDiscoveryOutputParser,
  ProviderModelDiscoverySpec,
} from "../internal/providers/manifests/manifests.js";
export {
  buildProviderHygieneArgs,
  parseTrailStepProviderManifest,
  parseTrailStepProviderRegistration,
} from "../internal/providers/manifests/manifests.js";
export {
  layeredMcpToolDirs,
  layeredMcpToolDirs as layeredDirs,
  loadLayeredMcpToolDefinitions,
  loadLayeredMcpToolDefinitions as load,
  MCP_TOOL_JSON_SUPPORTED_SCHEMA_VERSION,
  serializeOrdered,
  TRST_KEY_ORDER,
  validateStructural,
} from "../internal/providers/mcp-config/mcp-config.js";
export {
  parseMcpConfig,
  parseTrailStepConfig,
} from "../internal/providers/targeting/parse-trailstep-config/parse-trailstep-config.js";
export type {
  DirectWorkflowSourceResolution,
  RegisteredWorkflowLookup,
  RegisteredWorkflowLookupLayers,
  ResolveSpawnRetryPolicyOptions,
  SpawnRetryPolicy,
  WorkflowRegistry,
} from "../internal/providers/targeting/targeting.js";
export {
  BUILT_IN_SPAWN_RETRY_POLICY,
  isDirectWorkflowFileReference,
  lookupRegisteredWorkflowTarget,
  parseWorkflowRegistryConfig,
  resolveAgentTargets,
  resolveDirectWorkflowSourcePath,
  resolveSpawnRetryPolicy,
  spawnRetryDelayMs,
  validateSpawnRetryPolicy,
} from "../internal/providers/targeting/targeting.js";
