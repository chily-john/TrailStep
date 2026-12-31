import type { TrailStepStorageLifecycleConfig } from "../../../contracts/agents/agents.types.js";
import {
  parseStorageLifecycleDurationDays,
  type StorageCleanerMode,
  trailstepRootPath,
} from "../../../contracts/trailstep/trailstep.js";
import { errorMessage } from "../../../json/json.js";
import {
  archivePayloadPath,
  defaultRunsRoot,
  isStorageArchivePath,
} from "../artifacts/artifacts.js";
import { listRunSummaries } from "../summaries/summaries.js";
import {
  executeStorageLifecycleCleaners,
  resolveStorageCleanerEntries,
  skippedDisabledCleanerResults,
} from "./cleaner-envelope.js";
import {
  applyMcpCursorDelete,
  applyMcpToolJsonDelete,
  applyReclaimAction,
  applySessionDeleteAction,
  applyTmpArchiveAction,
  applyTmpDeleteArchiveAction,
  applyTmpDeleteHotAction,
  countTmpInventory,
  planMcpCleanupActions,
  planReclaimActions,
  planSessionDeleteActions,
  planTmpActions,
  type ResolvedStorageCleanerEntry,
  type StorageLifecycleAction,
  type StorageLifecycleActionKind,
  type StorageLifecycleApplyResult,
  type StorageLifecycleCleanerInvoker,
  type StorageLifecycleCleanerRunResult,
  type StorageLifecycleFailure,
  type StorageLifecyclePlanResult,
} from "./cleanup/cleanup.js";
import {
  archiveManifestProblemWarning,
  archiveRun,
  assessStorageEligibility,
  deleteArchivedRun,
  deleteEligibleHotRun,
  listPinnedRunIds,
  readArchiveManifests,
} from "./storage/storage.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_ARCHIVE_AFTER = "7d";
const DEFAULT_DELETE_AFTER = "30d";
const DEFAULT_TMP_ARCHIVE_AFTER = "1d";
const DEFAULT_TMP_DELETE_AFTER = "2d";
const DEFAULT_THROTTLE = "1h";
const DEFAULT_RUN_ON = ["run", "open", "runs"] as const;

/** Built-in storage lifecycle defaults shared by policy resolution and `trailstep init`. */
export const DEFAULT_STORAGE_LIFECYCLE_CONFIG: TrailStepStorageLifecycleConfig = {
  enabled: true,
  archiveAfter: DEFAULT_ARCHIVE_AFTER,
  deleteAfter: DEFAULT_DELETE_AFTER,
  tmp: {
    archiveAfter: DEFAULT_TMP_ARCHIVE_AFTER,
    deleteAfter: DEFAULT_TMP_DELETE_AFTER,
  },
  runOn: DEFAULT_RUN_ON,
  throttle: DEFAULT_THROTTLE,
};

export type StorageLifecycleRunOn = "run" | "open" | "runs";

export interface StorageLifecycleRetentionPolicy {
  readonly archiveAfterDays?: number | false;
  readonly deleteAfterDays?: number | false;
}

export interface StorageLifecyclePolicy extends StorageLifecycleRetentionPolicy {
  readonly enabled?: boolean;
  readonly tmpRetention?: StorageLifecycleRetentionPolicy;
  readonly runOnEntries?: readonly StorageLifecycleRunOn[];
  /** Resolved auto-sweep throttle in milliseconds; false disables throttling. */
  readonly throttleMs?: number | false;
  readonly workflows?: Readonly<Record<string, StorageLifecycleRetentionPolicy>>;
  readonly cleaners?: readonly ResolvedStorageCleanerEntry[];
}

export interface StorageLifecycleStatus {
  readonly runsRoot: string;
  readonly enabled: boolean;
  readonly hotRuns: number;
  readonly archivedRuns: number;
  readonly pinnedRuns: readonly string[];
  readonly tmpHotEntries: number;
  readonly tmpArchivedEntries: number;
  readonly reclaimedEntries: number;
  readonly pendingActions: number;
  readonly pendingActionBreakdown: Readonly<Partial<Record<StorageLifecycleActionKind, number>>>;
  /** Warnings for archive manifest entries skipped because they could not be read. */
  readonly warnings?: readonly string[];
  /** Per-cleaner plan-mode results in declaration order; omitted when no cleaners are configured. */
  readonly cleaners?: readonly StorageLifecycleCleanerRunResult[];
}

export interface StorageLifecycleOperationOptions {
  readonly cwd: string;
  readonly projectRoot?: string;
  readonly trailstepRoot?: string;
  readonly runsRoot?: string;
  readonly policy?: StorageLifecyclePolicy;
  readonly now?: Date;
  readonly cleanerInvoker?: StorageLifecycleCleanerInvoker;
}

/**
 * Resolves merged raw `storage.lifecycle` config into the effective policy.
 *
 * Built-in defaults apply per field: omitted fields take the defaults, while an
 * explicit `false` opts that action out and `enabled: false` disables the whole
 * lifecycle. Workflow overrides retain only the fields the workflow declared so
 * plan-time fallback to the resolved root policy stays intact.
 */
export function resolveStorageLifecyclePolicy(
  raw: TrailStepStorageLifecycleConfig | undefined,
): StorageLifecyclePolicy {
  const tmp = raw?.tmp;
  const workflows = Object.fromEntries(
    Object.entries(raw?.workflows ?? {}).map(([workflowId, retention]) => [
      workflowId,
      {
        ...(retention.archiveAfter === undefined
          ? {}
          : {
              archiveAfterDays: resolveDurationDays(retention.archiveAfter, DEFAULT_ARCHIVE_AFTER),
            }),
        ...(retention.deleteAfter === undefined
          ? {}
          : {
              deleteAfterDays: resolveDurationDays(retention.deleteAfter, DEFAULT_DELETE_AFTER),
            }),
      },
    ]),
  );
  const throttleDays = resolveDurationDays(
    raw?.throttle === undefined ? DEFAULT_THROTTLE : raw.throttle,
    DEFAULT_THROTTLE,
  );
  const cleaners = resolveStorageCleanerEntries(raw?.cleaners);
  return {
    enabled: raw?.enabled ?? true,
    archiveAfterDays: resolveDurationDays(raw?.archiveAfter, DEFAULT_ARCHIVE_AFTER),
    deleteAfterDays: resolveDurationDays(raw?.deleteAfter, DEFAULT_DELETE_AFTER),
    tmpRetention: {
      archiveAfterDays: resolveDurationDays(tmp?.archiveAfter, DEFAULT_TMP_ARCHIVE_AFTER),
      deleteAfterDays: resolveDurationDays(tmp?.deleteAfter, DEFAULT_TMP_DELETE_AFTER),
    },
    runOnEntries: raw?.runOn ?? DEFAULT_RUN_ON,
    throttleMs: throttleDays === false ? false : Math.round(throttleDays * DAY_MS),
    workflows,
    ...(cleaners === undefined ? {} : { cleaners }),
  };
}

function builtInDays(duration: string): number {
  const days = parseStorageLifecycleDurationDays(duration);
  if (days === undefined) {
    throw new Error(`Invalid built-in storage lifecycle duration: ${duration}`);
  }
  return days;
}

const DEFAULT_ARCHIVE_AFTER_DAYS = builtInDays(DEFAULT_ARCHIVE_AFTER);
const DEFAULT_DELETE_AFTER_DAYS = builtInDays(DEFAULT_DELETE_AFTER);
const DEFAULT_TMP_ARCHIVE_AFTER_DAYS = builtInDays(DEFAULT_TMP_ARCHIVE_AFTER);
const DEFAULT_TMP_DELETE_AFTER_DAYS = builtInDays(DEFAULT_TMP_DELETE_AFTER);
const DEFAULT_THROTTLE_MS = Math.round(builtInDays(DEFAULT_THROTTLE) * DAY_MS);

function resolveDurationDays(value: string | false | undefined, fallback: string): number | false {
  if (value === false) {
    return false;
  }
  if (value !== undefined) {
    const days = parseStorageLifecycleDurationDays(value);
    if (days !== undefined) {
      return days;
    }
  }
  return builtInDays(fallback);
}

interface EffectiveStorageLifecyclePolicy {
  readonly enabled: boolean;
  readonly archiveAfterDays: number | false;
  readonly deleteAfterDays: number | false;
  readonly tmpRetention: {
    readonly archiveAfterDays: number | false;
    readonly deleteAfterDays: number | false;
  };
  readonly runOnEntries: readonly StorageLifecycleRunOn[];
  readonly throttleMs: number | false;
  readonly workflows: Readonly<Record<string, StorageLifecycleRetentionPolicy>>;
  readonly cleaners?: readonly ResolvedStorageCleanerEntry[];
}

/**
 * Fills missing policy fields with built-in defaults. A caller that omits a
 * policy (or passes a partial one) gets the default enabled lifecycle; an
 * explicit `enabled: false` or per-field `false` opts out.
 */
function effectivePolicy(
  policy: StorageLifecyclePolicy | undefined,
): EffectiveStorageLifecyclePolicy {
  const tmp = policy?.tmpRetention;
  return {
    enabled: policy?.enabled ?? true,
    archiveAfterDays: policy?.archiveAfterDays ?? DEFAULT_ARCHIVE_AFTER_DAYS,
    deleteAfterDays: policy?.deleteAfterDays ?? DEFAULT_DELETE_AFTER_DAYS,
    tmpRetention: {
      archiveAfterDays: tmp?.archiveAfterDays ?? DEFAULT_TMP_ARCHIVE_AFTER_DAYS,
      deleteAfterDays: tmp?.deleteAfterDays ?? DEFAULT_TMP_DELETE_AFTER_DAYS,
    },
    runOnEntries: policy?.runOnEntries ?? DEFAULT_RUN_ON,
    throttleMs: policy?.throttleMs ?? DEFAULT_THROTTLE_MS,
    workflows: policy?.workflows ?? {},
    ...(policy?.cleaners === undefined ? {} : { cleaners: policy.cleaners }),
  };
}

function resolveStorageContext(options: {
  readonly cwd: string;
  readonly projectRoot?: string;
  readonly trailstepRoot?: string;
  readonly runsRoot?: string;
}): { readonly projectRoot: string; readonly trailstepRoot: string; readonly runsRoot: string } {
  const projectRoot = options.projectRoot ?? options.cwd;
  return {
    projectRoot,
    trailstepRoot: options.trailstepRoot ?? trailstepRootPath(projectRoot),
    runsRoot: options.runsRoot ?? defaultRunsRoot(projectRoot),
  };
}

export async function readStorageLifecycleStatus(
  options: StorageLifecycleOperationOptions,
): Promise<StorageLifecycleStatus> {
  const context = resolveStorageContext(options);
  const policy = effectivePolicy(options.policy);
  const [runSummaries, archiveScan, pinnedRuns, tmpCounts, plan] = await Promise.all([
    listRunSummaries({ cwd: options.cwd, runsRoot: context.runsRoot }),
    readArchiveManifests(context.runsRoot),
    listPinnedRunIds({ cwd: options.cwd, runsRoot: context.runsRoot }),
    countTmpInventory({ trailstepRoot: context.trailstepRoot }),
    planStorageLifecycleDetailed(options, "plan"),
  ]);
  const hotRuns = runSummaries.filter(
    (summary) =>
      summary.status !== "archived" && !isStorageArchivePath(context.runsRoot, summary.runDir),
  );
  const warnings = dedupeWarnings([
    ...archiveScan.problems.map(archiveManifestProblemWarning),
    ...plan.warnings,
  ]);
  // Archive-manifest problems are collected independently of `enabled` so
  // status still reports corrupt manifests when lifecycle actions are off, and
  // duplicate manifest warnings from the scan and tmp owner checks collapse.
  const pendingActionBreakdown: Partial<Record<StorageLifecycleActionKind, number>> = {};
  for (const action of plan.actions) {
    pendingActionBreakdown[action.action] = (pendingActionBreakdown[action.action] ?? 0) + 1;
  }
  return {
    runsRoot: context.runsRoot,
    enabled: policy.enabled,
    hotRuns: hotRuns.length,
    archivedRuns: archiveScan.manifests.length,
    pinnedRuns,
    tmpHotEntries: tmpCounts.tmpHotEntries,
    tmpArchivedEntries: tmpCounts.tmpArchivedEntries,
    reclaimedEntries: tmpCounts.reclaimedEntries,
    pendingActions: plan.actions.length,
    pendingActionBreakdown,
    ...(warnings.length === 0 ? {} : { warnings }),
    ...(plan.cleaners === undefined ? {} : { cleaners: plan.cleaners }),
  };
}

export async function planStorageLifecycle(
  options: StorageLifecycleOperationOptions,
): Promise<StorageLifecycleAction[]> {
  const policy = effectivePolicy(options.policy);
  const context = resolveStorageContext(options);
  const now = options.now ?? new Date();
  const plan = await planBuiltInStorageLifecycle(options, policy, context, now);
  return [...plan.actions];
}

interface StorageLifecyclePlanDetail extends StorageLifecyclePlanResult {
  readonly cleaners?: readonly StorageLifecycleCleanerRunResult[];
}

async function planStorageLifecycleDetailed(
  options: StorageLifecycleOperationOptions,
  mode: StorageCleanerMode,
): Promise<StorageLifecyclePlanDetail> {
  const policy = effectivePolicy(options.policy);
  const context = resolveStorageContext(options);
  const now = options.now ?? new Date();
  const plan = await planBuiltInStorageLifecycle(options, policy, context, now);
  const configured = policy.cleaners;
  if (configured === undefined) {
    return plan;
  }
  const cleaners = policy.enabled
    ? await executeStorageLifecycleCleaners({
        cleaners: configured,
        mode,
        projectRoot: context.projectRoot,
        trailstepRoot: context.trailstepRoot,
        runsRoot: context.runsRoot,
        now,
        ...(options.cleanerInvoker === undefined ? {} : { cleanerInvoker: options.cleanerInvoker }),
      })
    : skippedDisabledCleanerResults(configured, mode);
  return {
    actions: plan.actions,
    warnings: dedupeWarnings([...plan.warnings, ...cleanerWarnings(cleaners)]),
    cleaners,
  };
}

async function planBuiltInStorageLifecycle(
  options: StorageLifecycleOperationOptions,
  policy: EffectiveStorageLifecyclePolicy,
  context: ReturnType<typeof resolveStorageContext>,
  now: Date,
): Promise<StorageLifecyclePlanResult> {
  const runsRoot = context.runsRoot;
  const trailstepRoot = context.trailstepRoot;
  const archiveScan = await readArchiveManifests(runsRoot);
  const archiveWarnings = archiveScan.problems.map(archiveManifestProblemWarning);
  if (!policy.enabled) {
    return { actions: [], warnings: dedupeWarnings(archiveWarnings) };
  }

  const summaries = await listRunSummaries({ cwd: options.cwd, runsRoot });
  const actions: StorageLifecycleAction[] = [];
  const warnings: string[] = [...archiveWarnings];

  for (const summary of summaries) {
    // Archived entries have no hot run directory to assess. A corrupt archive
    // manifest surfaces as an unknown summary whose runDir is still inside the
    // archive directory, so check the location as well as the status.
    if (summary.status === "archived" || isStorageArchivePath(runsRoot, summary.runDir)) {
      continue;
    }

    // The summary only supplies the run location, workflow id and age. Its
    // status is a display projection and must not authorize mutation.
    //
    // Known limitation (TOCTOU): this assessment is not atomic with the later
    // archive/delete mutation. A process can acquire the lock after this check
    // and before `archiveRun`/`deleteRun` renames or removes the directory, so
    // a just-started run may still be archived or deleted. A future fix (D5)
    // would hold an exclusive lifecycle lock across the mutation, or make the
    // mutation a compare-and-swap directory rename.
    //
    // Known limitation (reused pid): liveness is pid-only, so a stale lock
    // whose pid was recycled by an unrelated live process keeps this run out
    // of the plan forever. There is intentionally no stale-lock escape here;
    // see `assertRunOwnershipProvedAbsent` for the same limitation on direct
    // calls.
    const assessment = await assessStorageEligibility({ runDir: summary.runDir });
    if (!assessment.eligible) {
      continue;
    }

    const workflowPolicy = summary.workflowId ? policy.workflows?.[summary.workflowId] : undefined;
    const archiveAfterDays = resolvePolicyDays(workflowPolicy, policy, "archiveAfterDays");
    const deleteAfterDays = resolvePolicyDays(workflowPolicy, policy, "deleteAfterDays");
    const ageDays = ageInDays(summary.lastTimestamp, now);
    if (ageDays === undefined) {
      continue;
    }

    if (deleteAfterDays !== undefined && ageDays >= deleteAfterDays) {
      actions.push({
        action: "delete-hot",
        runId: summary.runId,
        target: summary.runId,
        path: summary.runDir,
        reason: `${assessment.terminalState ?? "terminal"} run is ${Math.floor(ageDays)}d old (deleteAfterDays=${deleteAfterDays})`,
      });
    } else if (archiveAfterDays !== undefined && ageDays >= archiveAfterDays) {
      actions.push({
        action: "archive",
        runId: summary.runId,
        target: summary.runId,
        path: summary.runDir,
        reason: `${assessment.terminalState ?? "terminal"} run is ${Math.floor(ageDays)}d old (archiveAfterDays=${archiveAfterDays})`,
      });
    }
  }

  for (const manifest of archiveScan.manifests) {
    const workflowPolicy = manifest.workflowId
      ? policy.workflows?.[manifest.workflowId]
      : undefined;
    const deleteAfterDays = resolvePolicyDays(workflowPolicy, policy, "deleteAfterDays");
    const ageDays = ageInDays(manifest.lastTimestamp, now);
    if (manifest.pinned === true || deleteAfterDays === undefined || ageDays === undefined) {
      continue;
    }
    if (ageDays >= deleteAfterDays) {
      actions.push({
        action: "delete-archive",
        runId: manifest.runId,
        target: manifest.runId,
        path: archivePayloadPath(runsRoot, manifest.runId),
        reason: `archived run is ${Math.floor(ageDays)}d old (deleteAfterDays=${deleteAfterDays})`,
      });
    }
  }

  const tmpPlan = await planTmpActions({
    trailstepRoot,
    runsRoot,
    archiveAfterDays: policy.tmpRetention.archiveAfterDays,
    deleteAfterDays: policy.tmpRetention.deleteAfterDays,
    now,
  });
  actions.push(...tmpPlan.actions);
  warnings.push(...tmpPlan.warnings);

  const reclaimPlan = await planReclaimActions({ trailstepRoot, now });
  actions.push(...reclaimPlan.actions);
  warnings.push(...reclaimPlan.warnings);

  const mcpPlan = await planMcpCleanupActions({ trailstepRoot, runsRoot });
  actions.push(...mcpPlan.actions);
  warnings.push(...mcpPlan.warnings);

  const sessionPlan = await planSessionDeleteActions({ trailstepRoot, now });
  actions.push(...sessionPlan.actions);
  warnings.push(...sessionPlan.warnings);

  return { actions, warnings: dedupeWarnings(warnings) };
}

export async function applyStorageLifecycle(
  options: StorageLifecycleOperationOptions & { readonly dryRun?: boolean },
): Promise<StorageLifecycleApplyResult> {
  const now = options.now ?? new Date();
  if (options.dryRun === true) {
    const plan = await planStorageLifecycleDetailed({ ...options, now }, "plan");
    return {
      planned: plan.actions,
      applied: [],
      failures: [],
      warnings: plan.warnings,
      ...(plan.cleaners === undefined ? {} : { cleaners: plan.cleaners }),
    };
  }
  const policy = effectivePolicy(options.policy);
  const context = resolveStorageContext(options);
  const plan = await planBuiltInStorageLifecycle(options, policy, context, now);
  const applied: StorageLifecycleAction[] = [];
  const failures: StorageLifecycleFailure[] = [];
  for (const action of plan.actions) {
    try {
      await applyStorageLifecycleAction(action, {
        runsRoot: context.runsRoot,
        trailstepRoot: context.trailstepRoot,
        now,
      });
      applied.push(action);
    } catch (error) {
      failures.push({
        action: action.action,
        target: action.target,
        path: action.path,
        message: errorMessage(error),
      });
    }
  }
  const configured = policy.cleaners;
  const cleaners =
    configured === undefined
      ? undefined
      : policy.enabled
        ? await executeStorageLifecycleCleaners({
            cleaners: configured,
            mode: "apply",
            projectRoot: context.projectRoot,
            trailstepRoot: context.trailstepRoot,
            runsRoot: context.runsRoot,
            now,
            ...(options.cleanerInvoker === undefined
              ? {}
              : { cleanerInvoker: options.cleanerInvoker }),
          })
        : skippedDisabledCleanerResults(configured, "apply");
  return {
    planned: plan.actions,
    applied,
    failures,
    warnings: dedupeWarnings([...plan.warnings, ...cleanerWarnings(cleaners ?? [])]),
    ...(cleaners === undefined ? {} : { cleaners }),
  };
}

async function applyStorageLifecycleAction(
  action: StorageLifecycleAction,
  context: { readonly runsRoot: string; readonly trailstepRoot: string; readonly now?: Date },
): Promise<void> {
  switch (action.action) {
    case "archive":
      await archiveRun({
        runsRoot: context.runsRoot,
        runId: action.runId ?? action.target,
        ...(context.now === undefined ? {} : { now: context.now }),
      });
      return;
    case "delete-hot":
      await deleteEligibleHotRun({
        runsRoot: context.runsRoot,
        runId: action.runId ?? action.target,
      });
      return;
    case "delete-archive":
      await deleteArchivedRun({
        runsRoot: context.runsRoot,
        runId: action.runId ?? action.target,
      });
      return;
    case "tmp-archive":
      await applyTmpArchiveAction(action, {
        trailstepRoot: context.trailstepRoot,
        runsRoot: context.runsRoot,
      });
      return;
    case "tmp-delete-hot":
      await applyTmpDeleteHotAction(action, {
        trailstepRoot: context.trailstepRoot,
        runsRoot: context.runsRoot,
      });
      return;
    case "tmp-delete-archive":
      await applyTmpDeleteArchiveAction(action, { trailstepRoot: context.trailstepRoot });
      return;
    case "reclaim":
      await applyReclaimAction(action, { trailstepRoot: context.trailstepRoot });
      return;
    case "mcp-delete-tool-json":
      await applyMcpToolJsonDelete(action.path, { trailstepRoot: context.trailstepRoot });
      return;
    case "mcp-delete-cursor":
      await applyMcpCursorDelete(action.path, {
        trailstepRoot: context.trailstepRoot,
        runsRoot: context.runsRoot,
      });
      return;
    case "session-delete":
      await applySessionDeleteAction(action, { trailstepRoot: context.trailstepRoot });
      return;
    default: {
      const exhaustive: never = action.action;
      throw new Error(`Unsupported storage lifecycle action: ${String(exhaustive)}`);
    }
  }
}

function resolvePolicyDays(
  workflowPolicy: StorageLifecycleRetentionPolicy | undefined,
  defaultPolicy: StorageLifecyclePolicy,
  key: "archiveAfterDays" | "deleteAfterDays",
): number | undefined {
  if (workflowPolicy !== undefined && Object.hasOwn(workflowPolicy, key)) {
    const value = workflowPolicy[key];
    return value === false ? undefined : value;
  }
  const value = defaultPolicy[key];
  return value === false ? undefined : value;
}

function ageInDays(timestamp: string | undefined, now: Date): number | undefined {
  if (timestamp === undefined) {
    return undefined;
  }
  const time = Date.parse(timestamp);
  return Number.isFinite(time) ? (now.getTime() - time) / (24 * 60 * 60 * 1000) : undefined;
}

function cleanerWarnings(results: readonly StorageLifecycleCleanerRunResult[]): string[] {
  return results.flatMap((result) => [...result.warnings]);
}

function dedupeWarnings(warnings: readonly string[]): string[] {
  return [...new Set(warnings)];
}
