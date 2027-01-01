// Shared TrailStep project-layout constants, storage-lifecycle duration
// parsing, watch-cursor record and agent-session record contracts.
// These are rank-0 primitives: config parsing, the run store and the runtime
// all need them, but none of those layers may import each other for them.

export type {
  AgentSessionArtifacts,
  AgentSessionParseResult,
  AgentSessionRecord,
  AgentSessionStatus,
} from "./session-record.js";
export {
  parseAgentSessionRecord,
  parseAgentSessionRecordText,
  serializeAgentSessionRecord,
} from "./session-record.js";
export type {
  RunLockOwnerState,
  StorageCleaner,
  StorageCleanerAction,
  StorageCleanerBaseRequest,
  StorageCleanerEligibilityCode,
  StorageCleanerFailure,
  StorageCleanerMode,
  StorageCleanerReport,
  StorageCleanerRequest,
  StorageCleanerRunEligibility,
  StorageCleanerRunEntry,
  StorageCleanerRunInventory,
  StorageCleanerSkip,
  StorageEligibilityCode,
  StorageEventReadStatus,
  StorageLockObservation,
  StorageTrackObservation,
} from "./storage/storage.js";
export {
  AGENT_SESSION_LAUNCH_PROMPT_FILE_NAME,
  AGENT_SESSION_RECORD_FILE_NAME,
  isTrailstepRegisteredTopLevelEntry,
  parseStorageCleanerRef,
  parseStorageCleanerReport,
  RUNS_ARCHIVE_DIR_NAME,
  STORAGE_CLEANER_PROTOCOL_VERSION,
  TRAILSTEP_CONFIG_FILE_NAME,
  TRAILSTEP_DIR_NAME,
  TRAILSTEP_GITIGNORE_FILE_NAME,
  TRAILSTEP_LOCAL_CONFIG_FILE_NAME,
  TRAILSTEP_MCP_CURSOR_DIR_NAME,
  TRAILSTEP_MCP_DIR_NAME,
  TRAILSTEP_REGISTERED_TOP_LEVEL_ENTRIES,
  TRAILSTEP_RUNS_DIR_NAME,
  TRAILSTEP_SESSIONS_DIR_NAME,
  TRAILSTEP_STORAGE_LIFECYCLE_LOCK_FILE_NAME,
  TRAILSTEP_STORAGE_LIFECYCLE_STATE_FILE_NAME,
  TRAILSTEP_TMP_ARCHIVE_DIR_NAME,
  TRAILSTEP_TMP_DIR_ENV,
  TRAILSTEP_TMP_DIR_NAME,
  TRAILSTEP_TMP_RECLAIMED_DIR_NAME,
  TRAILSTEP_WORKTREES_DIR_NAME,
  trailstepMcpCursorDir,
  trailstepMcpDir,
  trailstepRootPath,
  trailstepRunsRootPath,
  trailstepRunTmpDir,
  trailstepScratchInstruction,
  trailstepSessionDir,
  trailstepSessionLaunchPromptPath,
  trailstepSessionRecordPath,
  trailstepSessionsDir,
  trailstepStorageLifecycleLockPath,
  trailstepStorageLifecycleStatePath,
  trailstepTmpArchiveDir,
  trailstepTmpDir,
  trailstepTmpReclaimedDir,
  withTrailstepScratchInstruction,
  withTrailstepTmpDirEnv,
} from "./storage/storage.js";
export type { WatchCursorParseResult, WatchCursorRecord } from "./watch-cursor.js";
export {
  parseWatchCursorRecord,
  parseWatchCursorRecordText,
  serializeWatchCursorRecord,
  watchCursorFileName,
  watchCursorPath,
} from "./watch-cursor.js";

export function parseStorageLifecycleDurationDays(value: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d|w)$/u.exec(value.trim());
  if (match === null) {
    return undefined;
  }
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount < 0) {
    return undefined;
  }
  const unit = match[2] as "ms" | "s" | "m" | "h" | "d" | "w";
  const daysByUnit: Record<typeof unit, number> = {
    ms: 1 / 86_400_000,
    s: 1 / 86_400,
    m: 1 / 1_440,
    h: 1 / 24,
    d: 1,
    w: 7,
  };
  return amount * daysByUnit[unit];
}
