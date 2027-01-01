import type {
  StorageCleaner,
  StorageCleanerAction,
  StorageCleanerFailure,
  StorageCleanerReport,
  StorageCleanerRequest,
  StorageCleanerSkip,
} from "@trailstep/authoring";

import { runGit } from "./git.js";
import {
  branchRef,
  countUniqueCommits,
  createManagedPathGuard,
  isManagedBranchPrefix,
  scanGitSnapshot,
  type WorktreeRecord,
  worktreeIsDirty,
} from "./git-snapshot.js";
import {
  buildOwnershipIndex,
  explicitBranchGate,
  type OwnershipIndex,
  resolveBranchOwner,
  resolveWorktreeOwner,
} from "./ownership.js";

export type { GitResult } from "./git.js";
export { runGit } from "./git.js";

interface ReportCollector {
  readonly actions: StorageCleanerAction[];
  readonly skipped: StorageCleanerSkip[];
  readonly failures: StorageCleanerFailure[];
  readonly warnings: string[];
}

/**
 * TrailStep storage cleaner that reaps only eligible, proven TrailStep-managed
 * worktrees and branches under `.trailstep/worktrees/` and the managed branch
 * prefixes. It never merges, lands, resets, checks out, or force-removes
 * anything; dirty, unmerged, live, unknown, ambiguous and explicitly retained
 * work is kept and reported. Plan mode performs no mutations.
 */
export const worktreesCleaner: StorageCleaner = async (
  request: StorageCleanerRequest,
): Promise<StorageCleanerReport> => {
  const collector = emptyCollector();
  try {
    return await runWorktreesCleaner(request, collector);
  } catch (error) {
    collector.failures.push({
      target: ".trailstep/worktrees",
      message: `worktree cleaner failed: ${errorMessage(error)}`,
    });
    return finishReport(request.mode === "plan" ? "plan" : "apply", collector);
  }
};

async function runWorktreesCleaner(
  request: StorageCleanerRequest,
  collector: ReportCollector,
): Promise<StorageCleanerReport> {
  const mode = request.mode === "plan" ? "plan" : "apply";
  const optionsProblem = validateOptions(request.options);
  if (optionsProblem !== undefined) {
    collector.failures.push({ target: "options", message: optionsProblem });
    return finishReport(mode, collector);
  }

  const projectRoot = request.projectRoot;
  const guard = await createManagedPathGuard(projectRoot);
  const snapshotResult = await scanGitSnapshot(projectRoot);
  if (!snapshotResult.ok) {
    for (const failure of snapshotResult.failures) {
      collector.failures.push({ target: failure.target, message: failure.message });
    }
    return finishReport(mode, collector);
  }
  const snapshot = snapshotResult.snapshot;

  const managedFlags = new Map<string, boolean>();
  for (const worktree of snapshot.worktrees) {
    if (worktree.isPrimary) {
      continue;
    }
    managedFlags.set(worktree.path, await guard.isManaged(worktree.path));
  }

  const managedExisting: WorktreeRecord[] = [];
  const managedStale: WorktreeRecord[] = [];
  const unmanaged: WorktreeRecord[] = [];
  for (const worktree of snapshot.worktrees) {
    if (worktree.isPrimary) {
      continue;
    }
    if (managedFlags.get(worktree.path) !== true) {
      unmanaged.push(worktree);
      continue;
    }
    if (worktree.exists) {
      managedExisting.push(worktree);
    } else {
      managedStale.push(worktree);
    }
  }
  for (const worktree of unmanaged.sort((left, right) => left.path.localeCompare(right.path))) {
    collector.skipped.push({ target: worktree.path, reason: "unmanaged-worktree-path" });
  }

  const branchSet = new Set<string>(snapshot.managedBranches);
  for (const worktree of [...managedExisting, ...managedStale]) {
    if (worktree.branch !== undefined) {
      branchSet.add(worktree.branch);
    }
  }
  const branchCandidates = [...branchSet].sort((left, right) => left.localeCompare(right));

  if (request.runs.complete !== true) {
    for (const worktree of [...managedExisting, ...managedStale].sort((left, right) =>
      left.path.localeCompare(right.path),
    )) {
      collector.skipped.push({ target: worktree.path, reason: "incomplete-inventory" });
    }
    for (const branch of branchCandidates) {
      collector.skipped.push({ target: branch, reason: "incomplete-inventory" });
    }
    return finishReport(mode, collector);
  }

  const indexes = await buildOwnershipIndex(request);
  for (const index of indexes) {
    if (index.unproven) {
      collector.warnings.push(
        `Ownership state for run ${index.entry.runId} could not be proven; matching candidates are skipped.`,
      );
    }
  }

  const prunedPaths = await handleStaleAdminPrune({
    indexes,
    managedStale: managedStale.sort((left, right) => left.path.localeCompare(right.path)),
    managedExisting: managedExisting.sort((left, right) => left.path.localeCompare(right.path)),
    managedFlags,
    snapshotWorktrees: snapshot.worktrees,
    mode,
    projectRoot,
    collector,
  });

  const removedWorktreePaths = await handleWorktrees({
    indexes,
    managedExisting: managedExisting.sort((left, right) => left.path.localeCompare(right.path)),
    snapshotWorktrees: snapshot.worktrees,
    mode,
    projectRoot,
    collector,
  });

  const detachedPaths = new Set<string>([...prunedPaths, ...removedWorktreePaths]);
  await handleBranches({
    indexes,
    branchCandidates,
    snapshotWorktrees: snapshot.worktrees,
    detachedPaths,
    mode,
    projectRoot,
    collector,
  });

  return finishReport(mode, collector);
}

async function handleStaleAdminPrune(options: {
  readonly indexes: readonly OwnershipIndex[];
  readonly managedStale: readonly WorktreeRecord[];
  readonly managedExisting: readonly WorktreeRecord[];
  readonly managedFlags: ReadonlyMap<string, boolean>;
  readonly snapshotWorktrees: readonly WorktreeRecord[];
  readonly mode: "plan" | "apply";
  readonly projectRoot: string;
  readonly collector: ReportCollector;
}): Promise<ReadonlySet<string>> {
  const { indexes, managedStale, managedExisting, managedFlags, projectRoot, collector } = options;
  const safeCandidates: { readonly worktree: WorktreeRecord; readonly ownerRunId: string }[] = [];
  const blockers: string[] = [];

  for (const worktree of managedStale) {
    const resolution = resolveWorktreeOwner(
      indexes,
      {
        path: worktree.path,
        ...(worktree.branch === undefined ? {} : { branch: worktree.branch }),
      },
      projectRoot,
    );
    if (resolution.kind === "skip") {
      blockers.push("unsafe");
      collector.skipped.push({
        target: worktree.path,
        reason: resolution.reason,
        ...(resolution.ownerRunId === undefined ? {} : { ownerRunId: resolution.ownerRunId }),
      });
      continue;
    }
    const index = resolution.index;
    const ownerRunId = index.entry.runId;
    if (index.cleanupNever) {
      blockers.push("unsafe");
      collector.skipped.push({
        target: worktree.path,
        reason: "explicit-cleanup-never",
        ownerRunId,
      });
      continue;
    }
    if (index.entry.eligibility.eligible !== true) {
      blockers.push("unsafe");
      collector.skipped.push({
        target: worktree.path,
        reason: `owner-not-eligible:${index.entry.eligibility.code}`,
        ownerRunId,
      });
      continue;
    }
    safeCandidates.push({ worktree, ownerRunId });
  }

  for (const worktree of managedExisting) {
    if (worktree.prunable) {
      blockers.push("unsafe");
      collector.skipped.push({ target: worktree.path, reason: "prunable-admin-entry" });
    }
  }
  for (const worktree of options.snapshotWorktrees) {
    if (worktree.isPrimary) {
      continue;
    }
    if (managedFlags.get(worktree.path) === true) {
      continue;
    }
    if (worktree.prunable || !worktree.exists) {
      blockers.push("unmanaged");
      collector.skipped.push({ target: worktree.path, reason: "unmanaged-admin-entry" });
    }
  }

  if (safeCandidates.length === 0) {
    return new Set();
  }
  if (blockers.length > 0) {
    const reason = blockers.includes("unmanaged")
      ? "prune-blocked-by-unmanaged-admin-entry"
      : "prune-blocked-by-unsafe-admin-entry";
    for (const candidate of safeCandidates) {
      collector.skipped.push({
        target: candidate.worktree.path,
        reason,
        ownerRunId: candidate.ownerRunId,
      });
    }
    return new Set();
  }

  if (options.mode === "plan") {
    for (const candidate of safeCandidates) {
      collector.actions.push({
        kind: "worktree-admin-prune",
        target: candidate.worktree.path,
        reason: "stale-admin-entry",
        ownerRunId: candidate.ownerRunId,
      });
    }
    return new Set(safeCandidates.map((candidate) => candidate.worktree.path));
  }

  const prune = await runGit(["worktree", "prune"], projectRoot);
  if (!prune.ok) {
    for (const candidate of safeCandidates) {
      collector.failures.push({
        target: candidate.worktree.path,
        message: `git worktree prune failed: ${prune.error}`,
        ownerRunId: candidate.ownerRunId,
      });
    }
    return new Set();
  }
  for (const candidate of safeCandidates) {
    collector.actions.push({
      kind: "worktree-admin-prune",
      target: candidate.worktree.path,
      reason: "stale-admin-entry",
      ownerRunId: candidate.ownerRunId,
    });
  }
  return new Set(safeCandidates.map((candidate) => candidate.worktree.path));
}

async function handleWorktrees(options: {
  readonly indexes: readonly OwnershipIndex[];
  readonly managedExisting: readonly WorktreeRecord[];
  readonly snapshotWorktrees: readonly WorktreeRecord[];
  readonly mode: "plan" | "apply";
  readonly projectRoot: string;
  readonly collector: ReportCollector;
}): Promise<ReadonlySet<string>> {
  const { indexes, managedExisting, snapshotWorktrees, projectRoot, collector } = options;
  const removedPaths = new Set<string>();
  for (const worktree of managedExisting) {
    const resolution = resolveWorktreeOwner(
      indexes,
      {
        path: worktree.path,
        ...(worktree.branch === undefined ? {} : { branch: worktree.branch }),
      },
      projectRoot,
    );
    if (resolution.kind === "skip") {
      collector.skipped.push({
        target: worktree.path,
        reason: resolution.reason,
        ...(resolution.ownerRunId === undefined ? {} : { ownerRunId: resolution.ownerRunId }),
      });
      continue;
    }
    const index = resolution.index;
    const ownerRunId = index.entry.runId;
    if (index.cleanupNever) {
      collector.skipped.push({
        target: worktree.path,
        reason: "explicit-cleanup-never",
        ownerRunId,
      });
      continue;
    }
    if (index.entry.eligibility.eligible !== true) {
      collector.skipped.push({
        target: worktree.path,
        reason: `owner-not-eligible:${index.entry.eligibility.code}`,
        ownerRunId,
      });
      continue;
    }
    if (worktree.locked) {
      collector.skipped.push({ target: worktree.path, reason: "worktree-locked", ownerRunId });
      continue;
    }
    if (worktree.branch !== undefined) {
      const attachedElsewhere = snapshotWorktrees.some(
        (other) =>
          !other.isPrimary && other.path !== worktree.path && other.branch === worktree.branch,
      );
      if (attachedElsewhere) {
        collector.skipped.push({
          target: worktree.path,
          reason: "branch-checked-out",
          ownerRunId,
        });
        continue;
      }
    }
    const dirty = await worktreeIsDirty(worktree.path);
    if (!dirty.ok) {
      collector.failures.push({
        target: worktree.path,
        message: dirty.message,
        ownerRunId,
      });
      continue;
    }
    if (dirty.dirty) {
      collector.skipped.push({ target: worktree.path, reason: "dirty-worktree", ownerRunId });
      continue;
    }
    const ref = worktree.branch !== undefined ? branchRef(worktree.branch) : worktree.head;
    if (ref === undefined) {
      collector.failures.push({
        target: worktree.path,
        message: "worktree has no branch or HEAD commit to verify unique commits",
        ownerRunId,
      });
      continue;
    }
    const unique = await countUniqueCommits(projectRoot, ref);
    if (!unique.ok) {
      collector.failures.push({ target: worktree.path, message: unique.message, ownerRunId });
      continue;
    }
    if (unique.count > 0) {
      collector.skipped.push({
        target: worktree.path,
        reason: "worktree-unique-commits",
        ownerRunId,
      });
      continue;
    }
    if (options.mode === "plan") {
      collector.actions.push({
        kind: "worktree-remove",
        target: worktree.path,
        reason: "clean-worktree-no-unique-commits",
        ownerRunId,
      });
      removedPaths.add(worktree.path);
      continue;
    }
    const removed = await runGit(["worktree", "remove", worktree.path], projectRoot);
    if (!removed.ok) {
      collector.failures.push({
        target: worktree.path,
        message: `git worktree remove failed: ${removed.error}`,
        ownerRunId,
      });
      continue;
    }
    collector.actions.push({
      kind: "worktree-remove",
      target: worktree.path,
      reason: "clean-worktree-no-unique-commits",
      ownerRunId,
    });
    removedPaths.add(worktree.path);
  }
  return removedPaths;
}

async function handleBranches(options: {
  readonly indexes: readonly OwnershipIndex[];
  readonly branchCandidates: readonly string[];
  readonly snapshotWorktrees: readonly WorktreeRecord[];
  readonly detachedPaths: ReadonlySet<string>;
  readonly mode: "plan" | "apply";
  readonly projectRoot: string;
  readonly collector: ReportCollector;
}): Promise<void> {
  const { indexes, branchCandidates, snapshotWorktrees, detachedPaths, projectRoot, collector } =
    options;
  for (const branch of branchCandidates) {
    if (!isManagedBranchPrefix(branch)) {
      collector.skipped.push({ target: branch, reason: "unmanaged-branch-prefix" });
      continue;
    }
    const resolution = resolveBranchOwner(indexes, branch);
    if (resolution.kind === "skip") {
      collector.skipped.push({
        target: branch,
        reason: resolution.reason,
        ...(resolution.ownerRunId === undefined ? {} : { ownerRunId: resolution.ownerRunId }),
      });
      continue;
    }
    const index = resolution.index;
    const ownerRunId = index.entry.runId;
    if (index.cleanupNever) {
      collector.skipped.push({
        target: branch,
        reason: "explicit-cleanup-never",
        ownerRunId,
      });
      continue;
    }
    if (index.entry.eligibility.eligible !== true) {
      collector.skipped.push({
        target: branch,
        reason: `owner-not-eligible:${index.entry.eligibility.code}`,
        ownerRunId,
      });
      continue;
    }
    const attached = snapshotWorktrees.some(
      (worktree) => worktree.branch === branch && !detachedPaths.has(worktree.path),
    );
    if (attached) {
      collector.skipped.push({ target: branch, reason: "branch-checked-out", ownerRunId });
      continue;
    }
    const unique = await countUniqueCommits(projectRoot, branchRef(branch));
    if (!unique.ok) {
      collector.failures.push({ target: branch, message: unique.message, ownerRunId });
      continue;
    }
    if (unique.count > 0) {
      collector.skipped.push({ target: branch, reason: "branch-unmerged", ownerRunId });
      continue;
    }
    const gate = explicitBranchGate(index, branch, projectRoot);
    if (!gate.ok) {
      collector.skipped.push({ target: branch, reason: gate.reason, ownerRunId });
      continue;
    }
    if (options.mode === "plan") {
      collector.actions.push({
        kind: "branch-delete",
        target: branch,
        reason: "merged-into-head",
        ownerRunId,
      });
      continue;
    }
    const deleted = await runGit(["branch", "-d", branch], projectRoot);
    if (!deleted.ok) {
      collector.failures.push({
        target: branch,
        message: `git branch -d failed: ${deleted.error}`,
        ownerRunId,
      });
      continue;
    }
    collector.actions.push({
      kind: "branch-delete",
      target: branch,
      reason: "merged-into-head",
      ownerRunId,
    });
  }
}

function validateOptions(options: unknown): string | undefined {
  if (!isPlainObject(options)) {
    return "cleaner options must be a plain object.";
  }
  const keys = Object.keys(options).sort((left, right) => left.localeCompare(right));
  if (keys.length > 0) {
    return `unsupported cleaner option(s): ${keys.join(", ")}.`;
  }
  return undefined;
}

function emptyCollector(): ReportCollector {
  return { actions: [], skipped: [], failures: [], warnings: [] };
}

function finishReport(mode: "plan" | "apply", collector: ReportCollector): StorageCleanerReport {
  const actions = [...collector.actions].sort(
    (left, right) =>
      left.target.localeCompare(right.target) ||
      left.kind.localeCompare(right.kind) ||
      left.reason.localeCompare(right.reason) ||
      (left.ownerRunId ?? "").localeCompare(right.ownerRunId ?? ""),
  );
  const skipped = [...collector.skipped].sort(
    (left, right) =>
      left.target.localeCompare(right.target) ||
      left.reason.localeCompare(right.reason) ||
      (left.ownerRunId ?? "").localeCompare(right.ownerRunId ?? ""),
  );
  const failures = [...collector.failures].sort(
    (left, right) =>
      left.target.localeCompare(right.target) ||
      left.message.localeCompare(right.message) ||
      (left.ownerRunId ?? "").localeCompare(right.ownerRunId ?? ""),
  );
  const warnings = [...new Set(collector.warnings)].sort((left, right) =>
    left.localeCompare(right),
  );
  const verb = mode === "plan" ? "Planned" : "Applied";
  return {
    schemaVersion: 1,
    actions,
    skipped,
    failures,
    warnings,
    summary: `${verb} ${actions.length} action(s), skipped ${skipped.length}, failed ${failures.length}.`,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
