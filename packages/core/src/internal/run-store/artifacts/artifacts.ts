// Front door for the run artifacts family: the run directory, the event log,
// durable JSON state, step artifact layout, and the wait request/answer seam.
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
export type { JsonStateDocument as RunState } from "./json-store.js";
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
export {
  defaultRunsRoot,
  STALE_RUN_STAGING_MAX_AGE_MS,
  TRAILSTEP_DIR_NAME,
} from "./paths.js";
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
