// Front door for the storage lifecycle primitives: run archive/restore and
// manifest reads, strict eligibility, pin markers and run mutation primitives.
export {
  archiveManifestProblemWarning,
  archiveRun,
  readArchiveManifest,
  readArchiveManifests,
  restoreArchivedRun,
} from "./archive.js";
export type { DirectoryChainInspection, DirectoryChainState } from "./directory-guard.js";
export {
  assertSafeDirectoryChain,
  ensureRealDirectoryChain,
  inspectDirectoryChain,
  unsafeContainerWarning,
} from "./directory-guard.js";
export type {
  StorageEligibilityAssessment,
  StorageEligibilityCode,
  StorageEventReadStatus,
  StorageLockObservation,
  StorageTrackObservation,
} from "./eligibility.js";
export { assessStorageEligibility } from "./eligibility.js";
export { deleteArchivedRun, deleteEligibleHotRun, deleteRun } from "./mutations.js";
export { listPinnedRunIds, pinRun, unpinRun } from "./pin.js";
