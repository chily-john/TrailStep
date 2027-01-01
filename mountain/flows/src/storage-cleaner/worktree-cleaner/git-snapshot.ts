import { lstat, realpath } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

import { type GitRunner, runGit } from "./git.js";

export const CELL_BRANCH_PREFIX = "trailstep/cell/";
export const ORCHESTRATOR_BRANCH_PREFIX = "trailstep/orchestrator/";

export interface WorktreeRecord {
  readonly path: string;
  readonly branch?: string;
  readonly head?: string;
  readonly prunable: boolean;
  readonly locked: boolean;
  readonly exists: boolean;
  readonly isPrimary: boolean;
}

export interface GitSnapshot {
  readonly worktrees: readonly WorktreeRecord[];
  readonly managedBranches: readonly string[];
}

export interface GitFailure {
  readonly target: string;
  readonly message: string;
}

export type GitSnapshotResult =
  | { readonly ok: true; readonly snapshot: GitSnapshot }
  | { readonly ok: false; readonly failures: readonly GitFailure[] };

export async function scanGitSnapshot(
  projectRoot: string,
  runner: GitRunner = runGit,
): Promise<GitSnapshotResult> {
  const worktreeList = await runner(["worktree", "list", "--porcelain"], projectRoot);
  if (!worktreeList.ok) {
    return {
      ok: false,
      failures: [
        {
          target: ".trailstep/worktrees",
          message: `git worktree list failed: ${worktreeList.error}`,
        },
      ],
    };
  }
  const rawEntries = parseWorktreePorcelain(worktreeList.stdout);
  const worktrees: WorktreeRecord[] = [];
  for (let index = 0; index < rawEntries.length; index += 1) {
    const raw = rawEntries[index];
    if (raw === undefined) {
      continue;
    }
    worktrees.push({
      path: raw.path,
      ...(raw.branch === undefined ? {} : { branch: raw.branch }),
      ...(raw.head === undefined ? {} : { head: raw.head }),
      prunable: raw.prunable,
      locked: raw.locked,
      exists: await pathExists(raw.path),
      isPrimary: index === 0,
    });
  }

  const branchList = await runner(
    [
      "for-each-ref",
      "--format=%(refname:short)",
      "refs/heads/trailstep/cell",
      "refs/heads/trailstep/orchestrator",
    ],
    projectRoot,
  );
  if (!branchList.ok) {
    return {
      ok: false,
      failures: [
        {
          target: "refs/heads/trailstep",
          message: `git for-each-ref failed: ${branchList.error}`,
        },
      ],
    };
  }
  const managedBranches = branchList.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter(
      (branch) =>
        branch.startsWith(CELL_BRANCH_PREFIX) || branch.startsWith(ORCHESTRATOR_BRANCH_PREFIX),
    )
    .sort((left, right) => left.localeCompare(right));

  return { ok: true, snapshot: { worktrees, managedBranches } };
}

interface RawWorktreeEntry {
  readonly path: string;
  readonly branch?: string;
  readonly head?: string;
  readonly prunable: boolean;
  readonly locked: boolean;
}

function parseWorktreePorcelain(output: string): RawWorktreeEntry[] {
  const entries: RawWorktreeEntry[] = [];
  let path: string | undefined;
  let branch: string | undefined;
  let head: string | undefined;
  let prunable = false;
  let locked = false;

  const flush = (): void => {
    if (path !== undefined) {
      entries.push({
        path,
        ...(branch === undefined ? {} : { branch }),
        ...(head === undefined ? {} : { head }),
        prunable,
        locked,
      });
    }
    path = undefined;
    branch = undefined;
    head = undefined;
    prunable = false;
    locked = false;
  };

  for (const line of output.split("\n")) {
    if (line.trim().length === 0) {
      flush();
      continue;
    }
    if (line.startsWith("worktree ")) {
      path = line.slice("worktree ".length);
      continue;
    }
    if (line.startsWith("HEAD ")) {
      head = line.slice("HEAD ".length);
      continue;
    }
    if (line.startsWith("branch ")) {
      const ref = line.slice("branch ".length);
      branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;
      continue;
    }
    if (line === "prunable" || line.startsWith("prunable ")) {
      prunable = true;
      continue;
    }
    if (line === "locked" || line.startsWith("locked ")) {
      locked = true;
    }
  }
  flush();
  return entries;
}

export interface ManagedPathGuard {
  readonly worktreesRoot: string;
  isManaged(candidatePath: string): Promise<boolean>;
}

export async function createManagedPathGuard(projectRoot: string): Promise<ManagedPathGuard> {
  const lexicalProjectRoot = resolve(projectRoot);
  const realProjectRoot = (await safeRealpath(lexicalProjectRoot)) ?? lexicalProjectRoot;
  const lexicalWorktreesRoot = join(lexicalProjectRoot, ".trailstep", "worktrees");
  const realWorktreesRoot = join(realProjectRoot, ".trailstep", "worktrees");

  return {
    worktreesRoot: lexicalWorktreesRoot,
    async isManaged(candidatePath: string): Promise<boolean> {
      const resolved = resolve(candidatePath);
      if (resolved === lexicalWorktreesRoot || resolved === realWorktreesRoot) {
        return false;
      }
      const lexicallyInside =
        isStrictDescendant(lexicalWorktreesRoot, resolved) ||
        isStrictDescendant(realWorktreesRoot, resolved);
      if (!lexicallyInside) {
        return false;
      }
      const realCandidate = await safeRealpath(resolved);
      if (realCandidate !== undefined) {
        return isStrictDescendant(realWorktreesRoot, realCandidate);
      }
      // Missing paths cannot be realpath'd; walk to the nearest existing
      // ancestor and require it to sit on the path to, or under, the managed
      // worktrees root so a symlinked ancestor cannot escape the scope.
      let ancestor = resolved;
      for (;;) {
        const parent = dirname(ancestor);
        if (parent === ancestor) {
          return false;
        }
        ancestor = parent;
        const realAncestor = await safeRealpath(ancestor);
        if (realAncestor === undefined) {
          continue;
        }
        return (
          realAncestor === realWorktreesRoot ||
          isStrictDescendant(realWorktreesRoot, realAncestor) ||
          isStrictDescendant(realAncestor, realWorktreesRoot)
        );
      }
    },
  };
}

export async function worktreeIsDirty(
  worktreePath: string,
  runner: GitRunner = runGit,
): Promise<
  { readonly ok: true; readonly dirty: boolean } | { readonly ok: false; readonly message: string }
> {
  const status = await runner(["status", "--porcelain"], worktreePath);
  if (!status.ok) {
    return { ok: false, message: `git status failed: ${status.error}` };
  }
  return { ok: true, dirty: status.stdout.trim().length > 0 };
}

export async function countUniqueCommits(
  projectRoot: string,
  ref: string,
  runner: GitRunner = runGit,
): Promise<
  { readonly ok: true; readonly count: number } | { readonly ok: false; readonly message: string }
> {
  const result = await runner(["rev-list", "--count", `HEAD..${ref}`], projectRoot);
  if (!result.ok) {
    return { ok: false, message: `git rev-list failed for ${ref}: ${result.error}` };
  }
  const count = Number(result.stdout.trim());
  if (!Number.isInteger(count) || count < 0) {
    return { ok: false, message: `git rev-list returned an unexpected count for ${ref}` };
  }
  return { ok: true, count };
}

export function isManagedBranchPrefix(branch: string): boolean {
  return branch.startsWith(CELL_BRANCH_PREFIX) || branch.startsWith(ORCHESTRATOR_BRANCH_PREFIX);
}

export function branchRef(branch: string): string {
  return `refs/heads/${branch}`;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    return !isErrno(error, "ENOENT");
  }
}

async function safeRealpath(path: string): Promise<string | undefined> {
  try {
    return await realpath(path);
  } catch {
    return undefined;
  }
}

function isStrictDescendant(root: string, candidate: string): boolean {
  return candidate.startsWith(`${root}${sep}`);
}

function isErrno(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { readonly code?: unknown }).code === code
  );
}
