// Front door for the storage-lifecycle cleanup family: shared run mutation
// primitives plus planning and per-action application for tmp entries, stray
// reclaim, MCP legacy tool/cursor cleanup and terminal session deletion.
export type {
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
} from "./action.js";
export { STORAGE_LIFECYCLE_CLEANER_OUTCOMES } from "./action.js";
export type {
  PruneGeneratedMcpToolJsonFailure,
  PruneGeneratedMcpToolJsonOptions,
  PruneGeneratedMcpToolJsonResult,
} from "./mcp.js";
export {
  applyMcpCursorDelete,
  applyMcpToolJsonDelete,
  planMcpCleanupActions,
  pruneGeneratedMcpToolJsons,
  pruneGeneratedMcpToolJsonsOnStartup,
} from "./mcp.js";
export { applyReclaimAction, planReclaimActions } from "./reclaim.js";
export { applySessionDeleteAction, planSessionDeleteActions } from "./sessions.js";
export {
  applyTmpArchiveAction,
  applyTmpDeleteArchiveAction,
  applyTmpDeleteHotAction,
  countTmpInventory,
  planTmpActions,
} from "./tmp.js";
