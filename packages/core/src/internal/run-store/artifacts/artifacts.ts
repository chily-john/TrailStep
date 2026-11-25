// Front door for the run artifacts family: the run directory, the event log,
// durable JSON state, step artifact layout, and the wait answer artifact.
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
export type { RunState } from "./json-store.js";
export {
  atomicWriteJson,
  readBranchRunState,
  readGlobalState,
  readJsonStateArtifact,
  readRunState,
  writeBranchRunState,
  writeDocumentArtifact,
  writeGlobalState,
  writeJsonStateArtifact,
  writeRunState,
} from "./json-store.js";
export {
  branchStatePath,
  defaultRunsRoot,
  globalStatePath,
  runStatePath,
  STALE_RUN_STAGING_MAX_AGE_MS,
  TRAILSTEP_DIR_NAME,
} from "./paths.js";
export type {
  ResolvedWaitArtifactPaths,
  StepArtifactPaths,
  WaitArtifactPaths,
} from "./step-artifacts.js";
export { resolveStepArtifactPaths, resolveWaitArtifactPaths } from "./step-artifacts.js";
export { writeWaitAnswerFile } from "./wait-answer-file.js";
