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
  type CompositionFailureContext,
  type CompositionResultLike,
  compositionFailureForResult,
} from "./composition-failure.js";
export {
  assertNoSavedFlowCycles,
  assertSafeSavedFlowName,
  type SavedFlowDescriptorContext,
  validateSavedFlowDescriptor,
} from "./descriptor.js";
export type { SavedFlowInvalidDetails } from "./saved-flow-types.js";
export {
  SAVED_FLOW_MAX_DESCRIPTION_LENGTH,
  SAVED_FLOW_NAME_PATTERN,
  savedFlowExistsError,
  savedFlowInvalidError,
} from "./saved-flow-types.js";
export {
  assertSavedFlowSaveCycleFree,
  listSavedFlows,
  loadSavedFlow,
  type SavedFlowStoreEntry,
  saveSavedFlow,
} from "./store.js";
