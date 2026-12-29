import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";

import { notify, state } from "@trailstep/authoring";
import {
  AGENT_CELL_STATE_KEYS,
  type AgentCellOutput,
  type AgentCellWorktreeCleanupDetails,
  type NormalizedAgentCellInput,
} from "./schema.js";

const execFileAsync = promisify(execFile);

/**
 * Creates the managed worktree for one cell invocation.
 *
 * Identity is unique per invocation: the default path and branch carry a
 * short invocation token so two cells in one orchestrator run never collide
 * on `<runName>`. A caller that needs deterministic placement (for example an
 * orchestrator dispatching several cells) may supply explicit `worktree.path`
 * and `worktree.branch`; explicit values are used verbatim.
 */
export async function createManagedWorktree(
  input: NormalizedAgentCellInput,
): Promise<{ path: string; branch: string }> {
  const base = state.projectCwd ?? state.executionCwd ?? state.cwd ?? process.cwd();
  const safeRunName = sanitizeRefSegment(state.name);
  const token = invocationToken();
  const worktreePath = resolve(
    base,
    input.worktree.path ?? `.trailstep/worktrees/${safeRunName}-${token}`,
  );
  const branch = input.worktree.branch ?? `trailstep/cell/${safeRunName}-${token}`;
  const baseRef = input.worktree.baseRef ?? input.worktree.baseBranch ?? "HEAD";

  await mkdir(dirname(worktreePath), { recursive: true });
  await git(base, ["worktree", "add", "-b", branch, worktreePath, baseRef]);
  await notify.progress("Created agent-cell worktree", { path: worktreePath, branch, baseRef });
  return { path: worktreePath, branch };
}

export async function cleanupManagedWorktree(
  finalStatus: AgentCellOutput["status"],
): Promise<AgentCellWorktreeCleanupDetails | undefined> {
  const input = await state.get<NormalizedAgentCellInput>(AGENT_CELL_STATE_KEYS.input);
  const worktreePath = await state.get<string | null>(AGENT_CELL_STATE_KEYS.worktreePath);
  const worktreeBranch = await state.get<string | null>(AGENT_CELL_STATE_KEYS.worktreeBranch);
  if (input?.worktree.enabled !== true || worktreePath === undefined || worktreePath === null) {
    return undefined;
  }

  const requested = input.worktree.cleanup;
  const keep = async (status: AgentCellWorktreeCleanupDetails["status"], reason: string) => {
    const details = { requested, status, reason } satisfies AgentCellWorktreeCleanupDetails;
    await state.set(AGENT_CELL_STATE_KEYS.worktreeCleanup, details);
    await notify.progress("Kept agent-cell worktree", { path: worktreePath, reason });
    return details;
  };

  if (requested === "never") {
    return keep("kept", "cleanup=never");
  }
  if (requested === "auto" && finalStatus !== "completed") {
    return keep("kept", "auto cleanup keeps worktree because agent cell did not complete");
  }

  let clean = false;
  try {
    clean = (await git(worktreePath, ["status", "--porcelain"])).trim().length === 0;
  } catch (error) {
    return keep("failed", `could not prove worktree cleanliness: ${errorMessage(error)}`);
  }

  if (!clean && !input.worktree.forceCleanup) {
    return keep("kept-dirty", "worktree has changes and forceCleanup is false");
  }

  const repoCwd = state.projectCwd ?? state.executionCwd ?? state.cwd ?? process.cwd();
  try {
    const args = [
      "worktree",
      "remove",
      ...(input.worktree.forceCleanup ? ["--force"] : []),
      worktreePath,
    ];
    await git(repoCwd, args);
  } catch (error) {
    return keep("failed", `git worktree remove failed: ${errorMessage(error)}`);
  }

  const branchCleanup = await cleanupManagedWorktreeBranch({
    repoCwd,
    branch: worktreeBranch,
    createdByRun: input.worktree.branch === undefined,
  });
  const details = {
    requested,
    status: branchCleanup.status === "failed" ? "failed" : "removed",
    ...(branchCleanup.reason === undefined ? {} : { reason: branchCleanup.reason }),
  } satisfies AgentCellWorktreeCleanupDetails;
  await state.set(AGENT_CELL_STATE_KEYS.worktreeCleanup, details);
  await notify.progress("Removed agent-cell worktree", {
    path: worktreePath,
    reason: branchCleanup.reason,
  });
  return details;
}

interface ManagedBranchCleanup {
  readonly status: "removed" | "retained" | "failed";
  readonly reason?: string;
}

async function cleanupManagedWorktreeBranch({
  repoCwd,
  branch,
  createdByRun,
}: {
  readonly repoCwd: string;
  readonly branch: string | null | undefined;
  readonly createdByRun: boolean;
}): Promise<ManagedBranchCleanup> {
  if (branch === undefined || branch === null) {
    return { status: "removed" };
  }
  if (!createdByRun) {
    return { status: "retained", reason: "user-supplied branch retained" };
  }

  let currentBranch: string;
  try {
    currentBranch = (await git(repoCwd, ["branch", "--show-current"])).trim();
  } catch (error) {
    return {
      status: "failed",
      reason: `managed branch cleanup failed after worktree removal: could not determine current branch: ${errorMessage(error)}`,
    };
  }
  if (currentBranch === branch) {
    return {
      status: "retained",
      reason: "managed branch retained because it is currently checked out",
    };
  }

  try {
    await git(repoCwd, ["branch", "-d", branch]);
    return { status: "removed" };
  } catch (error) {
    // `git branch -d` refuses to delete a branch with commits not merged into
    // HEAD. That is retention by git policy, not a cleanup failure: the
    // worktree was already removed, so report the retained commits instead of
    // failing the cleanup.
    const unmergedCommits = await countUnmergedCommits(repoCwd, branch);
    if (unmergedCommits !== undefined && unmergedCommits > 0) {
      return {
        status: "retained",
        reason: `managed branch ${branch} retained with ${unmergedCommits} unmerged commit${
          unmergedCommits === 1 ? "" : "s"
        } after worktree removal`,
      };
    }
    return {
      status: "failed",
      reason: `managed branch cleanup failed after worktree removal: ${errorMessage(error)}`,
    };
  }
}

async function countUnmergedCommits(repoCwd: string, branch: string): Promise<number | undefined> {
  try {
    const output = (await git(repoCwd, ["rev-list", "--count", `HEAD..${branch}`])).trim();
    const count = Number(output);
    return Number.isInteger(count) && count >= 0 ? count : undefined;
  } catch {
    return undefined;
  }
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd });
  return stdout;
}

export function resolveCellCwd(cwd: string | undefined): string {
  const base = state.projectCwd ?? state.executionCwd ?? state.cwd ?? process.cwd();
  return cwd === undefined ? base : resolve(base, cwd);
}

function invocationToken(): string {
  return randomUUID().replaceAll("-", "").slice(0, 8);
}

function sanitizeRefSegment(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "run";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
