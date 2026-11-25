/**
 * Public surface for the runs owner.
 *
 * Re-exports only: the runs public names live with their owner under
 * `internal/` (or a rank-0 family), and this module is the package seam that
 * `index.ts` names. No state, no logic (S-3).
 */
export type {
  RunEventLineEntry,
  RunEventsReadState,
} from "../internal/run-store/artifacts/artifacts.js";
export {
  appendEvent,
  atomicWriteJson,
  defaultRunsRoot,
  isReservedRunsRootEntry,
  RUNS_ROOT_STAGING_DIR_NAME,
  readGlobalState,
  readRunEvents,
  readRunEventsSince,
  readRunState,
  STALE_RUN_STAGING_MAX_AGE_MS,
  TRAILSTEP_GITIGNORE_BODY,
  writeGlobalState,
  writeRunState,
  writeWaitAnswerFile,
} from "../internal/run-store/artifacts/artifacts.js";
export type {
  ResolvedRunDirectory,
  ResolveRunDirectoryOptions,
  RunDirectoryContext,
  RunNotFoundContext,
} from "../internal/run-store/directory/directory.js";
export {
  hasEventsFile,
  isPathLike,
  readEventsForRun,
  resolveConfiguredRunsRoot,
  resolveRunDirectory,
  resolveRunsRoot,
  TRAILSTEP_RUNS_ROOT_ENV,
} from "../internal/run-store/directory/directory.js";
export type {
  BoundedTextFileRead,
  LifecycleReopenEventType,
  LifecycleTerminal,
  LifecycleTerminalState,
  RunEventsScanOptions,
  RunEventsScanResult,
  WaitCancellationAmbiguity,
} from "../internal/run-store/events/events.js";
export {
  createEvent,
  findLatestPendingWait,
  findLifecycleCycleStartIndex,
  findLifecycleTerminalEvent,
  findPendingWaitsById,
  isLifecycleReopenEvent,
  listPendingWaits,
  listWaitCancellationAmbiguities,
  readBoundedTextFile,
  readEventBranchId,
  readPlainPayload,
  readRunEventsBounded,
  readWaitAnswerFile,
  readWaitQuestion,
  scanRunEventsBounded,
  selectCurrentLifecycleCycle,
  waitEventBranchId,
  waitEventKey,
} from "../internal/run-store/events/events.js";
export type {
  StorageEligibilityAssessment,
  StorageEligibilityCode,
  StorageEventReadStatus,
  StorageLifecycleAction,
  StorageLifecyclePolicy,
  StorageLifecycleStatus,
  StorageLockObservation,
  StorageTrackObservation,
} from "../internal/run-store/lifecycle/lifecycle.js";
export {
  applyStorageLifecycle,
  archiveRun,
  assessStorageEligibility,
  deleteArchivedRun,
  deleteRun,
  pinRun,
  planStorageLifecycle,
  readStorageLifecycleStatus,
  restoreArchivedRun,
  storageArchiveDir,
  storagePinPath,
  unpinRun,
} from "../internal/run-store/lifecycle/lifecycle.js";
export type {
  AcquireRunLockOptions,
  AcquireRunLockResult,
  ObserveRunLockOptions,
  RunLock,
  RunLockObservation,
  RunLockOwnerState,
} from "../internal/run-store/run-lock/run-lock.js";
export {
  acquireRunLock,
  isPidAlive,
  isRunLockLive,
  observeRunLock,
  RUN_LOCK_FILE_NAME,
  readRunLock,
  releaseRunLock,
  runLockPath,
} from "../internal/run-store/run-lock/run-lock.js";
export type {
  GenerateRunNameOptions,
  RunIdentifierAccess,
  RunIdentifierCanonicalization,
  RunIdentifierForm,
  ValidatedRunIdentifier,
  ValidateRunIdentifierOptions,
} from "../internal/run-store/run-store.js";
export {
  deriveWorkflowExportName,
  generateRunName,
  slugifyRunNamePart,
  validateRunIdentifier,
} from "../internal/run-store/run-store.js";
export type {
  BranchSummary,
  ClassifyRunStateOptions,
  PublicWatchRunState,
  RunStateClassification,
  RunSummary,
  RunSummaryStatus,
  TrackStateSignal,
  TrackSummary,
  WatchRunState,
} from "../internal/run-store/summaries/summaries.js";
export {
  classifyRunState,
  listRunSummaries,
  newestFirst,
  readTrackStateSignal,
  selectRecentFailedRunSummaries,
  toPublicWatchRunState,
  toWatchRunState,
} from "../internal/run-store/summaries/summaries.js";
