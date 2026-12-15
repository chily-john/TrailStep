import { defaultRunsRoot } from "../artifacts/artifacts.js";
import { listRunSummaries } from "../summaries/summaries.js";
import { archiveRun, readArchiveManifests } from "./archive.js";
import { assessStorageEligibility } from "./eligibility.js";
import { deleteArchivedRun, deleteEligibleHotRun } from "./mutations.js";
import { archivePayloadPath, isStorageArchivePath } from "./paths.js";
import { listPinnedRunIds } from "./pin.js";

export interface StorageLifecyclePolicy {
  readonly enabled?: boolean;
  readonly archiveAfterDays?: number | false;
  readonly deleteAfterDays?: number | false;
  readonly workflows?: Readonly<
    Record<
      string,
      { readonly archiveAfterDays?: number | false; readonly deleteAfterDays?: number | false }
    >
  >;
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
  return {
    runsRoot,
    enabled: options.policy?.enabled === true,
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
  const policy = options.policy;
  if (policy?.enabled !== true) {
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
  workflowPolicy: NonNullable<StorageLifecyclePolicy["workflows"]>[string] | undefined,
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
