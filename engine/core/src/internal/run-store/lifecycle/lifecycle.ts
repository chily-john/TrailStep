// Front door for the storage lifecycle family: archive/restore, pin/unpin,
// deletion, policy planning, and the strict eligibility gate.

export { archiveRun, restoreArchivedRun } from "./archive.js";
export type {
  StorageEligibilityAssessment,
  StorageEligibilityCode,
  StorageEventReadStatus,
  StorageLockObservation,
  StorageTrackObservation,
} from "./eligibility.js";
export { assessStorageEligibility } from "./eligibility.js";
export { deleteArchivedRun, deleteRun } from "./mutations.js";
export { storageArchiveDir, storagePinPath } from "./paths.js";
export { pinRun, unpinRun } from "./pin.js";
export type {
  StorageLifecycleAction,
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
  StorageLifecycleEntry,
  StorageLifecycleLockOwner,
  StorageLifecycleState,
} from "./state.js";
export {
  readStorageLifecycleLock,
  readStorageLifecycleState,
  releaseStorageLifecycleLock,
  storageLifecycleLockPath,
  storageLifecycleStatePath,
  writeStorageLifecycleLock,
  writeStorageLifecycleState,
} from "./state.js";
