// Front door for the run artifacts family: the run directory, the event log,
// durable JSON state, step artifact layout, the wait request/answer seam, and
// project-scoped watch-cursor/session-record persistence.
export type { Event } from "../../../contracts/events/events.types.js";
export {
  isReservedRunsRootEntry,
  RUNS_ROOT_STAGING_DIR_NAME,
} from "../run-identifier.js";
export { createRunDirectory, TRAILSTEP_GITIGNORE_BODY } from "./create-run-directory.js";
export type { RunEventLineEntry, RunEventsReadState } from "./event-log.js";
export {
  appendEvent,
  readRunEvents,
  readRunEventsSince,
} from "./event-log.js";
export type { JsonStateDocument } from "./json-store.js";
export {
  atomicWriteJson,
  readBranchRunState,
  readGlobalState,
  readRunState,
  writeBranchRunState,
  writeDocumentArtifact,
  writeGlobalState,
  writeRunState,
} from "./json-store.js";
export type {
  ArchiveManifest,
  ArchiveManifestProblem,
  ArchiveManifestProblemCode,
  ArchiveManifestReadResult,
  ArchiveManifestScan,
} from "./paths.js";
export {
  ARCHIVE_MANIFEST_SCHEMA_VERSION,
  ARCHIVE_PAYLOAD_FORMAT,
  archiveManifestEntryName,
  archiveManifestPath,
  archiveManifestRunIdFromEntry,
  archivePayloadPath,
  branchStatePath,
  branchStatesDirPath,
  defaultRunsRoot,
  isArchiveManifestEntry,
  isStorageArchivePath,
  parseArchiveManifest,
  pathExists,
  RUNS_ARCHIVE_DIR_NAME,
  runStatePath,
  STALE_RUN_STAGING_MAX_AGE_MS,
  storageArchiveDir,
  storagePinPath,
  TRAILSTEP_DIR_NAME,
  validateStorageRunId,
} from "./paths.js";
export {
  persistWatchCursor,
  readPersistedWatchCursor,
  writeAgentSessionRecordArtifact,
} from "./project-state-store.js";
export type {
  StepArtifactPaths,
  WaitArtifactPaths,
} from "./step-artifacts.js";
export {
  resolveStepArtifactPaths,
  resolveWaitArtifactPaths,
  writePromptRecord,
  writeStepOutput,
} from "./step-artifacts.js";
export type {
  WaitAnswerPersistence,
  WaitAnswerReadResult,
  WaitAnswerRejectionReason,
  WaitContract,
  WaitKind,
  WaitRequestArtifact,
  WaitRequestReadResult,
} from "./wait-artifacts.js";
export {
  createWaitRequest,
  isWaitAnswerArtifactPath,
  isWaitIdSegment,
  persistWaitAnswer,
  readWaitAnswer,
  readWaitRequest,
  writeWaitRequest,
} from "./wait-artifacts.js";
