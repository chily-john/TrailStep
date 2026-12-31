// Front door for the saved-flow family: descriptor schema/validation, the
// project-owned `.mountain/flows` store, deterministic boundary mappings, the
// durable composition compiler/runtime and the shared CLI failure wrapper.

export {
  type CompiledSavedFlowComposition,
  type CompileSavedFlowCompositionOptions,
  type CompositionStageResolver,
  compileSavedFlowComposition,
  type ResolvedCompositionStage,
  savedFlowDescriptorDigest,
  validateCompositionRunInput,
} from "./composition.js";
export {
  attributeCompositionFailure,
  type CompositionFailureContext,
  type CompositionResultLike,
  type CompositionStageStatus,
  compositionFailureForResult,
  compositionStageOutputStatus,
  stageOutputStatusFailure,
} from "./composition-failure.js";
export {
  assertNoSavedFlowCycles,
  assertSafeSavedFlowName,
  parseSavedFlowDescriptor,
  type SavedFlowDescriptorContext,
  validateSavedFlowDescriptor,
} from "./descriptor.js";
export {
  cloneMappingValue,
  type MappingPathSegment,
  type MappingReference,
  type MappingResolutionContext,
  type MappingSources,
  type MappingValidationContext,
  parseMappingReference,
  resolveMapping,
  SAVED_FLOW_REFERENCE_PATTERN,
  validateMapping,
} from "./mapping.js";
export type {
  CompiledComposition,
  CompiledCompositionStage,
  SavedFlowDescriptor,
  SavedFlowInvalidDetails,
  SavedFlowMapping,
  SavedFlowStepDescriptor,
} from "./saved-flow-types.js";
export {
  compositionBoundaryFailureDetails,
  SAVED_FLOW_MAX_DESCRIPTION_LENGTH,
  SAVED_FLOW_MAX_STEPS,
  SAVED_FLOW_NAME_PATTERN,
  SAVED_FLOW_STEP_ID_PATTERN,
  savedFlowExistsError,
  savedFlowInvalidError,
} from "./saved-flow-types.js";
export {
  assertSavedFlowSaveCycleFree,
  listSavedFlows,
  loadSavedFlow,
  type SavedFlowStoreEntry,
  type SaveSavedFlowOptions,
  savedFlowsDirectory,
  saveSavedFlow,
} from "./store.js";
