/**
 * Storage lifecycle action and result contracts shared by the core planner,
 * apply path, status projection and CLI renderer.
 */

export const STORAGE_LIFECYCLE_ACTION_KINDS = [
  "archive",
  "delete-hot",
  "delete-archive",
  "tmp-archive",
  "tmp-delete-hot",
  "tmp-delete-archive",
  "reclaim",
  "mcp-delete-tool-json",
  "mcp-delete-cursor",
  "session-delete",
] as const;

export type StorageLifecycleActionKind = (typeof STORAGE_LIFECYCLE_ACTION_KINDS)[number];

export interface StorageLifecycleAction {
  readonly action: StorageLifecycleActionKind;
  /** Run id for run actions; entry/session/file identifier for other actions. */
  readonly target: string;
  readonly path: string;
  readonly reason: string;
  /** Run actions keep their run id; cleanups also set `target` to the run id. */
  readonly runId?: string;
  /** Reclaim moves record their unique destination path. */
  readonly destinationPath?: string;
}

export interface StorageLifecycleFailure {
  readonly action: StorageLifecycleActionKind;
  readonly target: string;
  readonly path: string;
  readonly message: string;
}

export interface StorageLifecyclePlanResult {
  readonly actions: readonly StorageLifecycleAction[];
  readonly warnings: readonly string[];
}

export interface StorageLifecycleApplyResult {
  /** Actions planned by the shared planner (identical to dry-run output). */
  readonly planned: readonly StorageLifecycleAction[];
  /** Actions that completed successfully. */
  readonly applied: readonly StorageLifecycleAction[];
  /** Per-action failures; application continued past each one. */
  readonly failures: readonly StorageLifecycleFailure[];
  /** Non-fatal scan/planning warnings. */
  readonly warnings: readonly string[];
}
