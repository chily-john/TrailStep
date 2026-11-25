/**
 * Public surface for the providers owner.
 *
 * Re-exports only: the providers public names live with their owner under
 * `internal/` (or a rank-0 family), and this module is the package seam that
 * `index.ts` names. No state, no logic (S-3).
 */

export type {
  ManagedSessionPromptInjectionMode,
  ProviderAdapter,
  ProviderInteractiveInvocationSpec,
  ProviderInteractiveRequest,
  ProviderManagedSessionPromptDelivery,
  ProviderModelDiscoveryOutputParser,
  ProviderModelDiscoverySpec,
  ProviderModelOverrideSupport,
  ProviderOutputParsingMetadata,
  ProviderOutputSpec,
  ProviderOutputStyle,
  ProviderPromptFileReferenceStyle,
  ProviderPromptInputSpec,
  ProviderSpec,
  ProviderThinkingOverrideSupport,
  ProviderWorkingInvocationSpec,
  ProviderWorkingProcessRequest,
  ProviderWorkingProcessResult,
  ProviderWorkingRepairInvocationSpec,
  ProviderWorkingRequest,
  ProviderWorkingRunner,
} from "../internal/providers/cli-runtime/catalog/catalog.js";
export type {
  CliCommandSpawnRequest,
  ResolveCliCommandForSpawnOptions,
  ResolvedCliCommandSpawnRequest,
} from "../internal/providers/cli-runtime/process/process.js";
export { resolveCliCommandForSpawn } from "../internal/providers/cli-runtime/process/process.js";
export {
  buildProviderHygieneArgs,
  parseTrailStepProviderManifest,
} from "../internal/providers/manifests/manifests.js";
export {
  layeredMcpToolDirs,
  layeredMcpToolDirs as layeredDirs,
  loadLayeredMcpToolDefinitions,
  loadLayeredMcpToolDefinitions as load,
  serializeOrdered,
  TRST_KEY_ORDER,
  validateStructural,
} from "../internal/providers/mcp-config/mcp-config.js";
export {
  parseMcpConfig,
  parseTrailStepConfig,
} from "../internal/providers/targeting/parse-trailstep-config/parse-trailstep-config.js";
export type {
  ResolveSpawnRetryPolicyOptions,
  SpawnRetryPolicy,
} from "../internal/providers/targeting/targeting.js";
export {
  BUILT_IN_SPAWN_RETRY_POLICY,
  resolveAgentTargets,
  resolveSpawnRetryPolicy,
  spawnRetryDelayMs,
  validateSpawnRetryPolicy,
} from "../internal/providers/targeting/targeting.js";
