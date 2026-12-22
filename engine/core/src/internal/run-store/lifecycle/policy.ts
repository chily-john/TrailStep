import type { TrailStepStorageLifecycleConfig } from "../../../contracts/agents/agents.types.js";
import { parseStorageLifecycleDurationDays } from "../../../contracts/trailstep/trailstep.js";
import {
  archivePayloadPath,
  defaultRunsRoot,
  isStorageArchivePath,
} from "../artifacts/artifacts.js";
import { listRunSummaries } from "../summaries/summaries.js";
import { archiveRun, readArchiveManifests } from "./archive.js";
import { assessStorageEligibility } from "./eligibility.js";
import { deleteArchivedRun, deleteEligibleHotRun } from "./mutations.js";
import { listPinnedRunIds } from "./pin.js";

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
  };
}

export interface StorageLifecycleAction {
  readonly action: "archive" | "delete-hot" | "delete-archive";
  readonly runId: string;
  readonly reason: string;
  readonly path: string;
}

export interface StorageLifecycleStatus {
  readonly runsRoot: string;
  readonly enabled: boolean;
  readonly hotRuns: number;
  readonly archivedRuns: number;
  readonly pinnedRuns: readonly string[];
  /** Warnings for archive manifest entries skipped because they could not be read. */
  readonly warnings?: readonly string[];
}

export async function readStorageLifecycleStatus(options: {
  readonly cwd: string;
  readonly runsRoot?: string;
  readonly policy?: StorageLifecyclePolicy;
}): Promise<StorageLifecycleStatus> {
  const runsRoot = options.runsRoot ?? defaultRunsRoot(options.cwd);
  const [runSummaries, archiveScan, pinnedRuns] = await Promise.all([
    listRunSummaries({ cwd: options.cwd, runsRoot }),
    readArchiveManifests(runsRoot),
    listPinnedRunIds({ cwd: options.cwd, runsRoot }),
  ]);
  const hotRuns = runSummaries.filter(
    (summary) => summary.status !== "archived" && !isStorageArchivePath(runsRoot, summary.runDir),
  );
  const warnings = archiveScan.problems.map(
    (problem) => `Warning: Could not read archived manifest ${problem.entry}: ${problem.message}`,
  );
  const policy = effectivePolicy(options.policy);
  return {
    runsRoot,
    enabled: policy.enabled,
    hotRuns: hotRuns.length,
    archivedRuns: archiveScan.manifests.length,
    pinnedRuns,
    ...(warnings.length === 0 ? {} : { warnings }),
  };
}

export async function planStorageLifecycle(options: {
  readonly cwd: string;
  readonly runsRoot?: string;
  readonly policy?: StorageLifecyclePolicy;
  readonly now?: Date;
}): Promise<StorageLifecycleAction[]> {
  const policy = effectivePolicy(options.policy);
  if (!policy.enabled) {
    return [];
  }

  const runsRoot = options.runsRoot ?? defaultRunsRoot(options.cwd);
  const now = options.now ?? new Date();
  const summaries = await listRunSummaries({ cwd: options.cwd, runsRoot });
  const actions: StorageLifecycleAction[] = [];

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
        path: summary.runDir,
        reason: `${assessment.terminalState ?? "terminal"} run is ${Math.floor(ageDays)}d old (deleteAfterDays=${deleteAfterDays})`,
      });
    } else if (archiveAfterDays !== undefined && ageDays >= archiveAfterDays) {
      actions.push({
        action: "archive",
        runId: summary.runId,
        path: summary.runDir,
        reason: `${assessment.terminalState ?? "terminal"} run is ${Math.floor(ageDays)}d old (archiveAfterDays=${archiveAfterDays})`,
      });
    }
  }

  for (const manifest of (await readArchiveManifests(runsRoot)).manifests) {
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
        path: archivePayloadPath(runsRoot, manifest.runId),
        reason: `archived run is ${Math.floor(ageDays)}d old (deleteAfterDays=${deleteAfterDays})`,
      });
    }
  }

  return actions;
}

export async function applyStorageLifecycle(options: {
  readonly cwd: string;
  readonly runsRoot?: string;
  readonly policy?: StorageLifecyclePolicy;
  readonly now?: Date;
  readonly dryRun?: boolean;
}): Promise<StorageLifecycleAction[]> {
  const actions = await planStorageLifecycle(options);
  if (options.dryRun === true) {
    return actions;
  }
  const runsRoot = options.runsRoot ?? defaultRunsRoot(options.cwd);
  for (const action of actions) {
    if (action.action === "archive") {
      await archiveRun({ runsRoot, runId: action.runId, now: options.now });
    } else if (action.action === "delete-hot") {
      await deleteEligibleHotRun({ runsRoot, runId: action.runId });
    } else {
      await deleteArchivedRun({ runsRoot, runId: action.runId });
    }
  }
  return actions;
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
