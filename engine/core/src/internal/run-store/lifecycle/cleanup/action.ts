import type { TrailStepStorageLifecycleCleanerConfig } from "../../../../contracts/agents/agents.types.js";
import type {
  StorageCleanerAction,
  StorageCleanerBaseRequest,
  StorageCleanerFailure,
  StorageCleanerMode,
  StorageCleanerSkip,
} from "../../../../contracts/trailstep/trailstep.js";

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
  /** Configured cleaner results in declaration order; omitted when none are configured. */
  readonly cleaners?: readonly StorageLifecycleCleanerRunResult[];
}

export const STORAGE_LIFECYCLE_CLEANER_OUTCOMES = [
  "ok",
  "timed-out",
  "aborted",
  "runtime-error",
  "resolution-error",
  "invalid-report",
  "skipped-disabled",
] as const;

export type StorageLifecycleCleanerOutcome = (typeof STORAGE_LIFECYCLE_CLEANER_OUTCOMES)[number];

/** One configured cleaner resolved from policy, with its effective options and timeout. */
export type ResolvedStorageCleanerEntry = Required<TrailStepStorageLifecycleCleanerConfig>;

/**
 * One sweep's cleaner invocation: the resolved cleaners in declaration order
 * plus the base request (inventory and sweep paths) built once by core.
 */
export interface StorageLifecycleCleanerInvocation {
  readonly cleaners: readonly ResolvedStorageCleanerEntry[];
  readonly request: StorageCleanerBaseRequest;
}

export interface StorageLifecycleCleanerRunResult {
  readonly ref: string;
  readonly outcome: StorageLifecycleCleanerOutcome;
  readonly mode: StorageCleanerMode;
  readonly actions: readonly StorageCleanerAction[];
  readonly skipped: readonly StorageCleanerSkip[];
  readonly failures: readonly StorageCleanerFailure[];
  readonly warnings: readonly string[];
  readonly summary?: string;
}

export type StorageLifecycleCleanerInvoker = (
  invocation: StorageLifecycleCleanerInvocation,
) =>
  | Promise<readonly StorageLifecycleCleanerRunResult[]>
  | readonly StorageLifecycleCleanerRunResult[];
