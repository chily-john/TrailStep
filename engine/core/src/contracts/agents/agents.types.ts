/**
 * Front door for the `agents` contract family.
 *
 * This family is type-only: the execution-policy runtime values that used to
 * live in `agent-execution.types.ts` moved to `runtime/execution/`. Outside
 * importers use this door; private siblings inside `agents/` may import each
 * other directly.
 */
export type {
  AgentAdapter,
  AgentAdapterObject,
  AgentAdapterRequest,
  AgentAdapterSelection,
  AgentStepRequestConfig,
} from "./agent-adapter.types.js";
export type {
  AgentExecutionConfig,
  ResolvedAgentExecutionConfig,
} from "./agent-execution.types.js";
export type {
  AgentMessage,
  AgentPrompt,
  AgentTool,
} from "./agent-message.types.js";
export type {
  AgentModelTarget,
  WorkflowAgentRole,
  WorkflowAgentSize,
  WorkflowAgentThinking,
} from "./agent-role.types.js";
export type {
  ProviderHygieneArgs,
  ProviderHygieneDimension,
  ProviderHygieneDimensionDescriptor,
  ProviderHygienePlaceholder,
  TrailStepProviderEnvironmentDeclarations,
  TrailStepProviderEnvironmentManifest,
  TrailStepProviderFollowUpManifest,
  TrailStepProviderHookCapability,
  TrailStepProviderHooksManifest,
  TrailStepProviderHygieneCapability,
  TrailStepProviderHygieneManifest,
  TrailStepProviderInteractiveManifest,
  TrailStepProviderManifest,
  TrailStepProviderModelDiscoveryManifest,
  TrailStepProviderModelManifest,
  TrailStepProviderOutputManifest,
  TrailStepProviderOutputParsingManifest,
  TrailStepProviderOutputStyle,
  TrailStepProviderPackageDefinition,
  TrailStepProviderPromptFileReferenceStyle,
  TrailStepProviderPromptManifest,
  TrailStepProviderRegistration,
  TrailStepProviderSource,
  TrailStepProviderThinkingManifest,
  TrailStepProviderWorkingManifest,
} from "./provider-manifest.types.js";
export type {
  PolicyTierBag,
  ResolveAgentTargetsOptions,
  RetryPolicyInput,
  SpawnRetryPolicyInput,
  TimeoutPolicyInput,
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
  TrailStepStorageLifecycleCleanerConfig,
  TrailStepStorageLifecycleConfig,
  TrailStepStorageLifecycleRetentionConfig,
  TrailStepStorageLifecycleTmpConfig,
  TrailStepWorkflowConfig,
} from "./trailstep-config.types.js";
