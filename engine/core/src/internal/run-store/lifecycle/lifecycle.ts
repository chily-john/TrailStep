// Front door for the storage lifecycle family: archive/restore, pin/unpin,
// deletion, policy planning, and the strict eligibility gate.

export type {
  PruneGeneratedMcpToolJsonFailure,
  PruneGeneratedMcpToolJsonOptions,
  PruneGeneratedMcpToolJsonResult,
  ResolvedStorageCleanerEntry,
  StorageLifecycleAction,
  StorageLifecycleActionKind,
  StorageLifecycleApplyResult,
  StorageLifecycleCleanerInvocation,
  StorageLifecycleCleanerInvoker,
  StorageLifecycleCleanerOutcome,
  StorageLifecycleCleanerRunResult,
  StorageLifecycleFailure,
  StorageLifecyclePlanResult,
} from "./cleanup/cleanup.js";
export {
  pruneGeneratedMcpToolJsons,
  pruneGeneratedMcpToolJsonsOnStartup,
} from "./cleanup/cleanup.js";
export type {
  StorageLifecycleOperationOptions,
  StorageLifecyclePolicy,
  StorageLifecycleRetentionPolicy,
  StorageLifecycleRunOn,
  StorageLifecycleStatus,
} from "./policy.js";
export {
  applyStorageLifecycle,
  DEFAULT_STORAGE_LIFECYCLE_CONFIG,
  planStorageLifecycle,
  readStorageLifecycleStatus,
  resolveStorageLifecyclePolicy,
} from "./policy.js";
export type {
  AcquireStorageLifecycleLockOptions,
  StorageLifecycleCleanerSummary,
  StorageLifecycleEntry,
  StorageLifecycleLockHandle,
  StorageLifecycleLockOwner,
  StorageLifecycleState,
} from "./state.js";
export {
  acquireStorageLifecycleLock,
  readStorageLifecycleLock,
  readStorageLifecycleState,
  releaseStorageLifecycleLock,
  STORAGE_LIFECYCLE_LOCK_MALFORMED_GRACE_MS,
  STORAGE_LIFECYCLE_LOCK_MAX_AGE_MS,
  storageLifecycleLockPath,
  storageLifecycleStatePath,
  writeStorageLifecycleLock,
  writeStorageLifecycleState,
} from "./state.js";
export type {
  StorageEligibilityAssessment,
  StorageEligibilityCode,
  StorageEventReadStatus,
  StorageLockObservation,
  StorageTrackObservation,
} from "./storage/storage.js";
export {
  archiveRun,
  assessStorageEligibility,
  deleteArchivedRun,
  deleteRun,
  pinRun,
  restoreArchivedRun,
  unpinRun,
} from "./storage/storage.js";
