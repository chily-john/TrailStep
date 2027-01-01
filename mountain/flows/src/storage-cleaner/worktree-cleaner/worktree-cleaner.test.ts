import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type {
  StorageCleanerReport,
  StorageCleanerRequest,
  StorageCleanerRunEntry,
} from "@trailstep/authoring";
import { initGitRepoInto, tmpDir, tmpProject } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";
import { type GitResult, type GitRunner, runGit } from "./git.js";
import { createWorktreesCleaner, worktreesCleaner } from "./worktree-cleaner.js";

interface HotRunOptions {
  readonly runId: string;
  readonly runName?: string;
  readonly state?: Record<string, unknown>;
  readonly writeRootState?: boolean;
  readonly rawRootState?: string;
  readonly branchStates?: Record<string, Record<string, unknown>>;
  readonly rawBranchStates?: Record<string, string>;
  readonly eligibility?: StorageCleanerRunEntry["eligibility"];
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd();
}

function createRepo(): string {
  return initGitRepoInto(tmpProject("trailstep-wt-repo-"), { initialBranch: "main" });
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function addWorktree(
  repo: string,
  options: {
    readonly relativePath: string;
    readonly branch?: string;
    readonly commitFile?: string;
    readonly dirtyFile?: string;
  },
): string {
  const absolute = join(repo, options.relativePath);
  mkdirSync(dirname(absolute), { recursive: true });
  const args = ["worktree", "add"];
  if (options.branch !== undefined) {
    args.push("-b", options.branch);
  } else {
    args.push("--detach");
  }
  args.push(absolute, "HEAD");
  git(repo, args);
  if (options.commitFile !== undefined) {
    writeFileSync(join(absolute, options.commitFile), "branch change\n", "utf8");
    git(absolute, ["add", "-A"]);
    git(absolute, ["commit", "-m", "branch commit"]);
  }
  if (options.dirtyFile !== undefined) {
    writeFileSync(join(absolute, options.dirtyFile), "uncommitted change\n", "utf8");
  }
  return absolute;
}

function createStaleWorktree(
  repo: string,
  options: { readonly relativePath: string; readonly branch: string },
): string {
  const absolute = addWorktree(repo, options);
  rmSync(absolute, { recursive: true, force: true });
  return absolute;
}

function mergeBranchIntoHead(repo: string, branch: string): void {
  git(repo, ["merge", "--ff-only", branch]);
}

function branchExists(repo: string, branch: string): boolean {
  try {
    git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    return true;
  } catch {
    return false;
  }
}

function createUnmergedBranch(repo: string, branch: string): void {
  const tree = git(repo, ["rev-parse", "HEAD^{tree}"]);
  const commit = git(repo, ["commit-tree", tree, "-p", "HEAD", "-m", `commit for ${branch}`]);
  git(repo, ["branch", branch, commit]);
}

function worktreeListed(repo: string, absolutePath: string): boolean {
  return git(repo, ["worktree", "list", "--porcelain"])
    .split("\n")
    .includes(`worktree ${absolutePath}`);
}

function createRunner(
  intercept: (args: readonly string[], cwd: string) => GitResult | undefined,
): GitRunner {
  return async (args, cwd) => intercept(args, cwd) ?? runGit(args, cwd);
}

interface ReportParseResult {
  readonly ok: boolean;
  readonly reason?: string;
}

async function parseWithCoreContract(report: StorageCleanerReport): Promise<ReportParseResult> {
  const modulePath = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../../engine/core/src/contracts/trailstep/storage/storage-cleaner.ts",
  );
  const loaded = (await import(modulePath)) as {
    readonly parseStorageCleanerReport: (value: unknown) => ReportParseResult;
  };
  return loaded.parseStorageCleanerReport(report);
}

function cellStateDoc(options: {
  readonly worktreePath?: string;
  readonly branch?: string;
  readonly inputPath?: string;
  readonly inputBranch?: string;
  readonly cleanup?: "auto" | "never" | "always";
  readonly cleanupRequested?: "auto" | "never" | "always";
  readonly includeInput?: boolean;
}): Record<string, unknown> {
  const worktree: Record<string, unknown> = {
    enabled: true,
    cleanup: options.cleanup ?? "auto",
  };
  if (options.inputPath !== undefined) {
    worktree.path = options.inputPath;
  }
  if (options.inputBranch !== undefined) {
    worktree.branch = options.inputBranch;
  }
  const includeInput =
    options.includeInput === true ||
    options.worktreePath !== undefined ||
    options.branch !== undefined ||
    options.inputPath !== undefined ||
    options.inputBranch !== undefined;
  return {
    ...(options.worktreePath === undefined ? {} : { "cell.worktreePath": options.worktreePath }),
    ...(options.branch === undefined ? {} : { "cell.worktreeBranch": options.branch }),
    ...(includeInput ? { "cell.input": { worktree } } : {}),
    ...(options.cleanupRequested === undefined
      ? {}
      : {
          "cell.worktreeCleanup": {
            requested: options.cleanupRequested,
            status: "kept",
          },
        }),
  };
}

function createHotRun(repo: string, options: HotRunOptions): StorageCleanerRunEntry {
  const runDir = join(repo, ".trailstep", "runs", options.runId);
  const statePath = join(runDir, "state.json");
  if (options.rawRootState !== undefined) {
    mkdirSync(dirname(statePath), { recursive: true });
    writeFileSync(statePath, options.rawRootState, "utf8");
  } else if (options.writeRootState !== false) {
    writeJson(statePath, options.state ?? {});
  }
  const branchStatePaths: string[] = [];
  for (const [branchId, doc] of Object.entries(options.branchStates ?? {})) {
    const path = join(runDir, "branches", `${branchId}.state.json`);
    writeJson(path, doc);
    branchStatePaths.push(path);
  }
  for (const [branchId, raw] of Object.entries(options.rawBranchStates ?? {})) {
    const path = join(runDir, "branches", `${branchId}.state.json`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, raw, "utf8");
    branchStatePaths.push(path);
  }
  const eligibility: StorageCleanerRunEntry["eligibility"] = options.eligibility ?? {
    eligible: true,
    source: "hot-run",
    code: "eligible",
    message: "fixture eligible",
  };
  return {
    runId: options.runId,
    ...(options.runName === undefined ? {} : { runName: options.runName }),
    archived: false,
    runDir,
    statePath,
    branchStatePaths,
    eligibility,
  };
}

function createArchiveEntry(options: {
  readonly runId: string;
  readonly runName?: string;
  readonly pinned?: boolean;
}): StorageCleanerRunEntry {
  const pinned = options.pinned === true;
  return {
    runId: options.runId,
    ...(options.runName === undefined ? {} : { runName: options.runName }),
    archived: true,
    eligibility: {
      eligible: !pinned,
      source: "archive",
      code: pinned ? "archive-pinned" : "eligible",
      message: pinned ? "fixture archive pinned" : "fixture archive eligible",
    },
  };
}

function makeRequest(
  repo: string,
  entries: readonly StorageCleanerRunEntry[],
  overrides: {
    readonly mode?: "plan" | "apply";
    readonly complete?: boolean;
    readonly options?: Record<string, unknown>;
  } = {},
): StorageCleanerRequest {
  const trailstepRoot = join(repo, ".trailstep");
  return {
    schemaVersion: 1,
    mode: overrides.mode ?? "apply",
    projectRoot: repo,
    trailstepRoot,
    runsRoot: join(trailstepRoot, "runs"),
    now: "2026-01-01T00:00:00.000Z",
    runs: {
      schemaVersion: 1,
      complete: overrides.complete ?? true,
      entries,
    },
    options: overrides.options ?? {},
  };
}

function actionSummaries(
  report: StorageCleanerReport,
): readonly { kind: string; target: string }[] {
  return report.actions.map((action) => ({ kind: action.kind, target: action.target }));
}

function hasSkip(report: StorageCleanerReport, target: string, reason: string): boolean {
  return report.skipped.some((skip) => skip.target === target && skip.reason === reason);
}

describe("worktrees cleaner", () => {
  it("removes a clean merged managed worktree and deletes its default managed branch", async () => {
    const repo = createRepo();
    const branch = "trailstep/cell/clean-run-1234abcd";
    const absolute = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/clean-run-1234abcd",
      branch,
    });
    const entry = createHotRun(repo, {
      runId: "clean-run",
      runName: "clean-run",
      state: cellStateDoc({ worktreePath: absolute, branch }),
    });
    expect(entry.branchStatePaths).toEqual([]);

    const report = await worktreesCleaner(makeRequest(repo, [entry]));

    expect(report.schemaVersion).toBe(1);
    expect(report.failures).toEqual([]);
    expect(report.actions).toEqual(
      expect.arrayContaining([
        {
          kind: "worktree-remove",
          target: absolute,
          reason: "clean-worktree-no-unique-commits",
          ownerRunId: "clean-run",
        },
        {
          kind: "branch-delete",
          target: branch,
          reason: "merged-into-head",
          ownerRunId: "clean-run",
        },
      ]),
    );
    expect(report.actions).toHaveLength(2);
    expect(existsSync(absolute)).toBe(false);
    expect(branchExists(repo, branch)).toBe(false);
    expect(report.skipped.some((skip) => skip.target === repo)).toBe(false);
    expect(git(repo, ["branch", "--show-current"])).toBe("main");
    expect(readFileSync(join(repo, "README.md"), "utf8")).toContain("# test repo");
  });

  it("removes a clean worktree whose branch was merged into HEAD", async () => {
    const repo = createRepo();
    const branch = "trailstep/cell/merged-run-1234abcd";
    const absolute = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/merged-run-1234abcd",
      branch,
      commitFile: "merged.txt",
    });
    mergeBranchIntoHead(repo, branch);
    const entry = createHotRun(repo, {
      runId: "merged-run",
      state: cellStateDoc({ worktreePath: absolute, branch }),
    });

    const report = await worktreesCleaner(makeRequest(repo, [entry]));

    expect(report.failures).toEqual([]);
    expect(actionSummaries(report)).toEqual(
      expect.arrayContaining([
        { kind: "worktree-remove", target: absolute },
        { kind: "branch-delete", target: branch },
      ]),
    );
    expect(existsSync(absolute)).toBe(false);
    expect(branchExists(repo, branch)).toBe(false);
  });

  it("keeps a dirty worktree and its branch", async () => {
    const repo = createRepo();
    const branch = "trailstep/cell/dirty-run-1234abcd";
    const absolute = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/dirty-run-1234abcd",
      branch,
      dirtyFile: "dirty.txt",
    });
    const entry = createHotRun(repo, {
      runId: "dirty-run",
      state: cellStateDoc({ worktreePath: absolute, branch }),
    });

    const report = await worktreesCleaner(makeRequest(repo, [entry]));

    expect(report.actions).toEqual([]);
    expect(hasSkip(report, absolute, "dirty-worktree")).toBe(true);
    expect(hasSkip(report, branch, "branch-checked-out")).toBe(true);
    expect(existsSync(absolute)).toBe(true);
    expect(branchExists(repo, branch)).toBe(true);
  });

  it("keeps an unmerged worktree with unique commits and reports it", async () => {
    const repo = createRepo();
    const branch = "trailstep/cell/unmerged-wt-1234abcd";
    const absolute = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/unmerged-wt-1234abcd",
      branch,
      commitFile: "unique.txt",
    });
    const entry = createHotRun(repo, {
      runId: "unmerged-wt",
      state: cellStateDoc({ worktreePath: absolute, branch }),
    });

    const report = await worktreesCleaner(makeRequest(repo, [entry]));

    expect(report.actions).toEqual([]);
    expect(hasSkip(report, absolute, "worktree-unique-commits")).toBe(true);
    expect(existsSync(absolute)).toBe(true);
    expect(branchExists(repo, branch)).toBe(true);
  });

  it("skips live and non-terminal run-owned worktrees", async () => {
    const repo = createRepo();
    const liveBranch = "trailstep/cell/live-run-1234abcd";
    const livePath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/live-run-1234abcd",
      branch: liveBranch,
    });
    const liveEntry = createHotRun(repo, {
      runId: "live-run",
      state: cellStateDoc({ worktreePath: livePath, branch: liveBranch }),
      eligibility: {
        eligible: false,
        source: "hot-run",
        code: "lock-live",
        message: "live lock",
      },
    });
    const openBranch = "trailstep/cell/open-run-1234abcd";
    const openPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/open-run-1234abcd",
      branch: openBranch,
    });
    const openEntry = createHotRun(repo, {
      runId: "open-run",
      state: cellStateDoc({ worktreePath: openPath, branch: openBranch }),
      eligibility: {
        eligible: false,
        source: "hot-run",
        code: "terminal-missing",
        message: "no terminal event",
      },
    });

    const report = await worktreesCleaner(makeRequest(repo, [liveEntry, openEntry]));

    expect(report.actions).toEqual([]);
    expect(hasSkip(report, livePath, "owner-not-eligible:lock-live")).toBe(true);
    expect(hasSkip(report, liveBranch, "owner-not-eligible:lock-live")).toBe(true);
    expect(hasSkip(report, openPath, "owner-not-eligible:terminal-missing")).toBe(true);
    expect(hasSkip(report, openBranch, "owner-not-eligible:terminal-missing")).toBe(true);
    expect(existsSync(livePath)).toBe(true);
    expect(existsSync(openPath)).toBe(true);
    expect(branchExists(repo, liveBranch)).toBe(true);
    expect(branchExists(repo, openBranch)).toBe(true);
  });

  it("retains a managed worktree with no proven owner", async () => {
    const repo = createRepo();
    const path = ".trailstep/worktrees/ghost-1234abcd";
    const branch = "trailstep/cell/ghost-1234abcd";
    const absolute = addWorktree(repo, { relativePath: path, branch });

    const report = await worktreesCleaner(makeRequest(repo, []));

    expect(report.actions).toEqual([]);
    expect(hasSkip(report, absolute, "unknown-owner")).toBe(true);
    expect(hasSkip(report, branch, "unknown-owner")).toBe(true);
    expect(existsSync(absolute)).toBe(true);
    expect(branchExists(repo, branch)).toBe(true);
  });

  it("skips explicit input worktree ownership when the durable record is missing", async () => {
    const repo = createRepo();
    const branch = "trailstep/cell/dangling-1234abcd";
    const absolute = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/dangling-1234abcd",
      branch,
    });
    const entry = createHotRun(repo, {
      runId: "dangling",
      state: cellStateDoc({
        inputPath: ".trailstep/worktrees/dangling-1234abcd",
        inputBranch: branch,
        includeInput: true,
      }),
    });

    const report = await worktreesCleaner(makeRequest(repo, [entry]));

    expect(report.actions).toEqual([]);
    expect(hasSkip(report, absolute, "unknown-owner")).toBe(true);
    expect(hasSkip(report, branch, "unknown-owner")).toBe(true);
    expect(existsSync(absolute)).toBe(true);
    expect(branchExists(repo, branch)).toBe(true);
  });

  it("skips ambiguous convention matches for duplicate runNames", async () => {
    const repo = createRepo();
    const branch = "trailstep/cell/dup-1234abcd";
    const absolute = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/dup-1234abcd",
      branch,
    });
    const first = createHotRun(repo, { runId: "dup-a", runName: "dup" });
    const second = createHotRun(repo, { runId: "dup-b", runName: "dup" });

    const report = await worktreesCleaner(makeRequest(repo, [first, second]));

    expect(report.actions).toEqual([]);
    expect(hasSkip(report, absolute, "ambiguous-owner")).toBe(true);
    expect(hasSkip(report, branch, "ambiguous-owner")).toBe(true);
    expect(existsSync(absolute)).toBe(true);
    expect(branchExists(repo, branch)).toBe(true);
  });

  it("prefers a unique durable record over duplicate runName convention matches", async () => {
    const repo = createRepo();
    const branch = "trailstep/cell/dup-1234abcd";
    const absolute = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/dup-1234abcd",
      branch,
    });
    const durable = createHotRun(repo, {
      runId: "dup-a",
      runName: "dup",
      state: cellStateDoc({ worktreePath: absolute, branch }),
    });
    const duplicate = createHotRun(repo, { runId: "dup-b", runName: "dup" });

    const report = await worktreesCleaner(makeRequest(repo, [durable, duplicate]));

    expect(report.failures).toEqual([]);
    expect(actionSummaries(report)).toEqual(
      expect.arrayContaining([
        { kind: "worktree-remove", target: absolute },
        { kind: "branch-delete", target: branch },
      ]),
    );
    expect(existsSync(absolute)).toBe(false);
    expect(branchExists(repo, branch)).toBe(false);
    expect(report.actions.every((action) => action.ownerRunId === "dup-a")).toBe(true);
  });

  it("skips a candidate claimed by multiple durable owners", async () => {
    const repo = createRepo();
    const branch = "trailstep/cell/multi-1234abcd";
    const absolute = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/multi-1234abcd",
      branch,
    });
    const first = createHotRun(repo, {
      runId: "multi-a",
      state: cellStateDoc({ worktreePath: absolute, branch }),
    });
    const second = createHotRun(repo, {
      runId: "multi-b",
      state: cellStateDoc({ worktreePath: absolute, branch }),
    });

    const report = await worktreesCleaner(makeRequest(repo, [first, second]));

    expect(report.actions).toEqual([]);
    expect(hasSkip(report, absolute, "ambiguous-owner")).toBe(true);
    expect(hasSkip(report, branch, "ambiguous-owner")).toBe(true);
    expect(existsSync(absolute)).toBe(true);
    expect(branchExists(repo, branch)).toBe(true);
  });

  it("deletes a first-party orchestrator convention branch when safe and owns it from branch state", async () => {
    const repo = createRepo();
    const branch = "trailstep/orchestrator/orch-run-1/dispatch-1/1-task";
    const relativePath = ".trailstep/worktrees/orch-run-1/dispatch-1/1-task";
    const absolute = addWorktree(repo, { relativePath, branch });
    const entry = createHotRun(repo, {
      runId: "orch-run-1",
      writeRootState: false,
      branchStates: {
        "branch-1": cellStateDoc({
          worktreePath: absolute,
          branch,
          inputPath: relativePath,
          inputBranch: branch,
        }),
      },
    });

    const report = await worktreesCleaner(makeRequest(repo, [entry]));

    expect(report.failures).toEqual([]);
    expect(actionSummaries(report)).toEqual(
      expect.arrayContaining([
        { kind: "worktree-remove", target: absolute },
        { kind: "branch-delete", target: branch },
      ]),
    );
    expect(existsSync(absolute)).toBe(false);
    expect(branchExists(repo, branch)).toBe(false);
  });

  it("retains orchestrator-looking branches when explicit path or runId does not match the convention", async () => {
    const repo = createRepo();
    const branchPathMismatch = "trailstep/orchestrator/orch-run-1/dispatch-1/2-task";
    const absolutePathMismatch = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/orch-run-1/dispatch-1/2-task",
      branch: branchPathMismatch,
    });
    const entryPathMismatch = createHotRun(repo, {
      runId: "orch-run-1",
      state: cellStateDoc({
        worktreePath: absolutePathMismatch,
        branch: branchPathMismatch,
        inputPath: ".trailstep/worktrees/orch-run-1/dispatch-1/9-other",
        inputBranch: branchPathMismatch,
      }),
    });
    const branchRunMismatch = "trailstep/orchestrator/other-run/dispatch-1/1-task";
    const absoluteRunMismatch = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/other-run/dispatch-1/1-task",
      branch: branchRunMismatch,
    });
    const entryRunMismatch = createHotRun(repo, {
      runId: "orch-run-mismatch",
      state: cellStateDoc({
        worktreePath: absoluteRunMismatch,
        branch: branchRunMismatch,
        inputPath: ".trailstep/worktrees/other-run/dispatch-1/1-task",
        inputBranch: branchRunMismatch,
      }),
    });

    const report = await worktreesCleaner(makeRequest(repo, [entryPathMismatch, entryRunMismatch]));

    expect(report.failures).toEqual([]);
    expect(hasSkip(report, branchPathMismatch, "explicit-branch-retained")).toBe(true);
    expect(hasSkip(report, branchRunMismatch, "explicit-branch-retained")).toBe(true);
    expect(existsSync(absolutePathMismatch)).toBe(false);
    expect(existsSync(absoluteRunMismatch)).toBe(false);
    expect(branchExists(repo, branchPathMismatch)).toBe(true);
    expect(branchExists(repo, branchRunMismatch)).toBe(true);
  });

  it("retains a convention-resolved branch when the owning entry records a different explicit input branch", async () => {
    const repo = createRepo();
    const branch = "trailstep/cell/mismatch-run-1234abcd";
    git(repo, ["branch", branch]);
    const explicitBranch = "trailstep/cell/custom-1234abcd";
    const explicitPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/custom-1234abcd",
      branch: explicitBranch,
    });
    const entry = createHotRun(repo, {
      runId: "mismatch-run",
      state: cellStateDoc({
        worktreePath: explicitPath,
        branch: explicitBranch,
        inputPath: ".trailstep/worktrees/custom-1234abcd",
        inputBranch: explicitBranch,
      }),
    });

    const report = await worktreesCleaner(makeRequest(repo, [entry]));

    expect(report.failures).toEqual([]);
    expect(hasSkip(report, branch, "explicit-branch-retained")).toBe(true);
    expect(hasSkip(report, explicitBranch, "explicit-branch-retained")).toBe(true);
    expect(existsSync(explicitPath)).toBe(false);
    expect(branchExists(repo, branch)).toBe(true);
    expect(branchExists(repo, explicitBranch)).toBe(true);
  });

  it("removes a clean worktree but retains an explicit managed-prefix branch and an unmanaged-prefix branch", async () => {
    const repo = createRepo();
    const explicitBranch = "trailstep/cell/custom-1234abcd";
    const explicitPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/custom-1234abcd",
      branch: explicitBranch,
    });
    const explicitEntry = createHotRun(repo, {
      runId: "custom-run",
      state: cellStateDoc({
        worktreePath: explicitPath,
        branch: explicitBranch,
        inputPath: ".trailstep/worktrees/custom-1234abcd",
        inputBranch: explicitBranch,
      }),
    });
    const userBranch = "feature/user-work";
    const userPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/user-1234abcd",
      branch: userBranch,
    });
    const userEntry = createHotRun(repo, {
      runId: "user-run",
      state: cellStateDoc({
        worktreePath: userPath,
        branch: userBranch,
        inputPath: ".trailstep/worktrees/user-1234abcd",
        inputBranch: userBranch,
      }),
    });

    const report = await worktreesCleaner(makeRequest(repo, [explicitEntry, userEntry]));

    expect(report.failures).toEqual([]);
    expect(existsSync(explicitPath)).toBe(false);
    expect(existsSync(userPath)).toBe(false);
    expect(hasSkip(report, explicitBranch, "explicit-branch-retained")).toBe(true);
    expect(hasSkip(report, userBranch, "unmanaged-branch-prefix")).toBe(true);
    expect(branchExists(repo, explicitBranch)).toBe(true);
    expect(branchExists(repo, userBranch)).toBe(true);
    expect(report.actions.every((action) => action.kind === "worktree-remove")).toBe(true);
  });

  it("retains worktree, branch and stale admin entries for explicit cleanup never", async () => {
    const repo = createRepo();
    const autoBranch = "trailstep/cell/never-auto-1234abcd";
    const autoPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/never-auto-1234abcd",
      branch: autoBranch,
    });
    const autoEntry = createHotRun(repo, {
      runId: "never-auto",
      state: cellStateDoc({
        worktreePath: autoPath,
        branch: autoBranch,
        cleanup: "never",
      }),
    });
    const orchBranch = "trailstep/orchestrator/never-orch/dispatch-1/1-task";
    const orchRelative = ".trailstep/worktrees/never-orch/dispatch-1/1-task";
    const orchPath = addWorktree(repo, { relativePath: orchRelative, branch: orchBranch });
    const orchEntry = createHotRun(repo, {
      runId: "never-orch",
      state: cellStateDoc({
        worktreePath: orchPath,
        branch: orchBranch,
        inputPath: orchRelative,
        inputBranch: orchBranch,
        cleanupRequested: "never",
      }),
    });
    const pruneBranch = "trailstep/cell/never-prune-1234abcd";
    const prunePath = createStaleWorktree(repo, {
      relativePath: ".trailstep/worktrees/never-prune-1234abcd",
      branch: pruneBranch,
    });
    const pruneEntry = createHotRun(repo, {
      runId: "never-prune",
      state: cellStateDoc({
        worktreePath: prunePath,
        branch: pruneBranch,
        cleanup: "never",
      }),
    });

    const report = await worktreesCleaner(makeRequest(repo, [autoEntry, orchEntry, pruneEntry]));

    expect(report.actions).toEqual([]);
    expect(hasSkip(report, autoPath, "explicit-cleanup-never")).toBe(true);
    expect(hasSkip(report, autoBranch, "explicit-cleanup-never")).toBe(true);
    expect(hasSkip(report, orchPath, "explicit-cleanup-never")).toBe(true);
    expect(hasSkip(report, orchBranch, "explicit-cleanup-never")).toBe(true);
    expect(hasSkip(report, prunePath, "explicit-cleanup-never")).toBe(true);
    expect(existsSync(autoPath)).toBe(true);
    expect(existsSync(orchPath)).toBe(true);
    expect(branchExists(repo, autoBranch)).toBe(true);
    expect(branchExists(repo, orchBranch)).toBe(true);
    expect(worktreeListed(repo, prunePath)).toBe(true);
  });

  it("merges ownership records from root and branch state documents", async () => {
    const repo = createRepo();
    const rootBranch = "trailstep/cell/merge-run-1234abcd";
    const rootPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/merge-run-1234abcd",
      branch: rootBranch,
    });
    const branch = "trailstep/orchestrator/merge-run/dispatch-2/1-task";
    const relativePath = ".trailstep/worktrees/merge-run/dispatch-2/1-task";
    const branchPath = addWorktree(repo, { relativePath, branch });
    const entry = createHotRun(repo, {
      runId: "merge-run",
      state: cellStateDoc({ worktreePath: rootPath, branch: rootBranch }),
      branchStates: {
        "branch-2": cellStateDoc({
          worktreePath: branchPath,
          branch,
          inputPath: relativePath,
          inputBranch: branch,
        }),
      },
    });

    const report = await worktreesCleaner(makeRequest(repo, [entry]));

    expect(report.failures).toEqual([]);
    expect(actionSummaries(report)).toEqual(
      expect.arrayContaining([
        { kind: "worktree-remove", target: rootPath },
        { kind: "branch-delete", target: rootBranch },
        { kind: "worktree-remove", target: branchPath },
        { kind: "branch-delete", target: branch },
      ]),
    );
    expect(existsSync(rootPath)).toBe(false);
    expect(existsSync(branchPath)).toBe(false);
    expect(branchExists(repo, rootBranch)).toBe(false);
    expect(branchExists(repo, branch)).toBe(false);
  });

  it("skips candidates for runs whose branch state is malformed or oversized while cleaning healthy runs", async () => {
    const repo = createRepo();
    const malformedBranch = "trailstep/orchestrator/bad-json/dispatch-1/1-task";
    const malformedPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/bad-json/dispatch-1/1-task",
      branch: malformedBranch,
    });
    const malformedEntry = createHotRun(repo, {
      runId: "bad-json",
      rawBranchStates: { "branch-1": "{not valid json" },
    });
    const oversizeBranch = "trailstep/orchestrator/bad-oversize/dispatch-1/1-task";
    const oversizePath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/bad-oversize/dispatch-1/1-task",
      branch: oversizeBranch,
    });
    const oversizeEntry = createHotRun(repo, {
      runId: "bad-oversize",
      rawBranchStates: {
        "branch-1": `{"padding":"${"x".repeat(1024 * 1024)}"}`,
      },
    });
    const goodBranch = "trailstep/cell/good-run-1234abcd";
    const goodPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/good-run-1234abcd",
      branch: goodBranch,
    });
    const goodEntry = createHotRun(repo, {
      runId: "good-run",
      state: cellStateDoc({ worktreePath: goodPath, branch: goodBranch }),
    });

    const report = await worktreesCleaner(
      makeRequest(repo, [malformedEntry, oversizeEntry, goodEntry]),
    );

    expect(report.failures).toEqual([]);
    expect(hasSkip(report, malformedPath, "unproven-ownership")).toBe(true);
    expect(hasSkip(report, malformedBranch, "unproven-ownership")).toBe(true);
    expect(hasSkip(report, oversizePath, "unproven-ownership")).toBe(true);
    expect(hasSkip(report, oversizeBranch, "unproven-ownership")).toBe(true);
    expect(existsSync(malformedPath)).toBe(true);
    expect(existsSync(oversizePath)).toBe(true);
    expect(branchExists(repo, malformedBranch)).toBe(true);
    expect(branchExists(repo, oversizeBranch)).toBe(true);
    expect(existsSync(goodPath)).toBe(false);
    expect(branchExists(repo, goodBranch)).toBe(false);
    expect(report.warnings.some((warning) => warning.includes("bad-json"))).toBe(true);
    expect(report.warnings.some((warning) => warning.includes("bad-oversize"))).toBe(true);
  });

  it("matches archives by runId or legacy stem, respects pinned, and never matches by runName", async () => {
    const repo = createRepo();
    const exactBranch = "trailstep/cell/archived-run-1234abcd";
    const exactPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/archived-run-1234abcd",
      branch: exactBranch,
    });
    const stemBranch = "trailstep/cell/base-name-1234abcd";
    const stemPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/base-name-1234abcd",
      branch: stemBranch,
    });
    const pinnedBranch = "trailstep/cell/pinned-run-1234abcd";
    const pinnedPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/pinned-run-1234abcd",
      branch: pinnedBranch,
    });
    const namedBranch = "trailstep/cell/named-run-1234abcd";
    const namedPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/named-run-1234abcd",
      branch: namedBranch,
    });
    const entries = [
      createArchiveEntry({ runId: "archived-run" }),
      createArchiveEntry({ runId: "base-name-2" }),
      createArchiveEntry({ runId: "pinned-run", pinned: true }),
      createArchiveEntry({ runId: "other-run", runName: "named-run" }),
    ];

    const report = await worktreesCleaner(makeRequest(repo, entries));

    expect(report.failures).toEqual([]);
    expect(existsSync(exactPath)).toBe(false);
    expect(existsSync(stemPath)).toBe(false);
    expect(branchExists(repo, exactBranch)).toBe(false);
    expect(branchExists(repo, stemBranch)).toBe(false);
    expect(hasSkip(report, pinnedPath, "owner-not-eligible:archive-pinned")).toBe(true);
    expect(hasSkip(report, pinnedBranch, "owner-not-eligible:archive-pinned")).toBe(true);
    expect(hasSkip(report, namedPath, "unknown-owner")).toBe(true);
    expect(hasSkip(report, namedBranch, "unknown-owner")).toBe(true);
    expect(existsSync(pinnedPath)).toBe(true);
    expect(existsSync(namedPath)).toBe(true);
    expect(branchExists(repo, pinnedBranch)).toBe(true);
    expect(branchExists(repo, namedBranch)).toBe(true);
  });

  it("matches a legacy hot run without runName by its collision-suffix stem", async () => {
    const repo = createRepo();
    const branch = "trailstep/cell/legacy-1234abcd";
    const absolute = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/legacy-1234abcd",
      branch,
    });
    const entry = createHotRun(repo, { runId: "legacy-2", state: {} });

    const report = await worktreesCleaner(makeRequest(repo, [entry]));

    expect(report.failures).toEqual([]);
    expect(existsSync(absolute)).toBe(false);
    expect(branchExists(repo, branch)).toBe(false);
  });

  it("reaps only safe orphan managed branches and retains checked-out, unmerged, ambiguous, unknown and cleanup-never ones", async () => {
    const repo = createRepo();
    const cleanBranch = "trailstep/cell/orphan-1234abcd";
    git(repo, ["branch", cleanBranch]);
    const cleanEntry = createHotRun(repo, { runId: "orphan", state: {} });

    const checkedBranch = "trailstep/cell/checked-1234abcd";
    const outsidePath = join(tmpDir("trailstep-wt-outside-"), "checked-wt");
    mkdirSync(dirname(outsidePath), { recursive: true });
    git(repo, ["worktree", "add", "-b", checkedBranch, outsidePath, "HEAD"]);
    const checkedEntry = createHotRun(repo, { runId: "checked", state: {} });

    const unmergedBranch = "trailstep/cell/unmerged-1234abcd";
    createUnmergedBranch(repo, unmergedBranch);
    const unmergedEntry = createHotRun(repo, { runId: "unmerged", state: {} });

    const ambiguousBranch = "trailstep/orchestrator/ambig/dispatch-1/1-task";
    git(repo, ["branch", ambiguousBranch]);
    const ambiguousFirst = createHotRun(repo, { runId: "ambig-a", runName: "ambig", state: {} });
    const ambiguousSecond = createHotRun(repo, { runId: "ambig-b", runName: "ambig", state: {} });

    const unknownBranch = "trailstep/cell/never-known-1234abcd";
    git(repo, ["branch", unknownBranch]);

    const keepBranch = "trailstep/cell/keep-1234abcd";
    git(repo, ["branch", keepBranch]);
    const keepEntry = createHotRun(repo, {
      runId: "keep",
      state: cellStateDoc({ cleanup: "never", includeInput: true }),
    });

    const report = await worktreesCleaner(
      makeRequest(repo, [
        cleanEntry,
        checkedEntry,
        unmergedEntry,
        ambiguousFirst,
        ambiguousSecond,
        keepEntry,
      ]),
    );

    expect(report.failures).toEqual([]);
    expect(actionSummaries(report)).toEqual([{ kind: "branch-delete", target: cleanBranch }]);
    expect(branchExists(repo, cleanBranch)).toBe(false);
    expect(hasSkip(report, checkedBranch, "branch-checked-out")).toBe(true);
    expect(hasSkip(report, unmergedBranch, "branch-unmerged")).toBe(true);
    expect(hasSkip(report, ambiguousBranch, "ambiguous-owner")).toBe(true);
    expect(hasSkip(report, unknownBranch, "unknown-owner")).toBe(true);
    expect(hasSkip(report, keepBranch, "explicit-cleanup-never")).toBe(true);
    expect(branchExists(repo, checkedBranch)).toBe(true);
    expect(branchExists(repo, unmergedBranch)).toBe(true);
    expect(branchExists(repo, ambiguousBranch)).toBe(true);
    expect(branchExists(repo, unknownBranch)).toBe(true);
    expect(branchExists(repo, keepBranch)).toBe(true);
  });

  it("prunes stale admin entries for proven missing managed directories", async () => {
    const repo = createRepo();
    const branch = "trailstep/cell/stale-run-1234abcd";
    const stalePath = createStaleWorktree(repo, {
      relativePath: ".trailstep/worktrees/stale-run-1234abcd",
      branch,
    });
    const entry = createHotRun(repo, {
      runId: "stale-run",
      state: cellStateDoc({ worktreePath: stalePath, branch }),
    });

    const report = await worktreesCleaner(makeRequest(repo, [entry]));

    expect(report.failures).toEqual([]);
    expect(report.actions).toEqual(
      expect.arrayContaining([
        {
          kind: "worktree-admin-prune",
          target: stalePath,
          reason: "stale-admin-entry",
          ownerRunId: "stale-run",
        },
      ]),
    );
    expect(worktreeListed(repo, stalePath)).toBe(false);
  });

  it("refuses global admin prune when an unmanaged prunable entry exists", async () => {
    const repo = createRepo();
    const branch = "trailstep/cell/safe-run-1234abcd";
    const stalePath = createStaleWorktree(repo, {
      relativePath: ".trailstep/worktrees/safe-run-1234abcd",
      branch,
    });
    const entry = createHotRun(repo, {
      runId: "safe-run",
      state: cellStateDoc({ worktreePath: stalePath, branch }),
    });
    const outsideRoot = tmpDir("trailstep-wt-unmanaged-stale-");
    const outsidePath = join(outsideRoot, "outside-wt");
    mkdirSync(outsideRoot, { recursive: true });
    git(repo, ["worktree", "add", "--detach", outsidePath, "HEAD"]);
    rmSync(outsidePath, { recursive: true, force: true });

    const report = await worktreesCleaner(makeRequest(repo, [entry]));

    expect(report.actions).toEqual([]);
    expect(hasSkip(report, stalePath, "prune-blocked-by-unmanaged-admin-entry")).toBe(true);
    expect(hasSkip(report, outsidePath, "unmanaged-admin-entry")).toBe(true);
    expect(worktreeListed(repo, stalePath)).toBe(true);
    expect(worktreeListed(repo, outsidePath)).toBe(true);
  });

  it("refuses global admin prune when a managed prunable entry has no proven owner", async () => {
    const repo = createRepo();
    const branch = "trailstep/cell/safe-run-1234abcd";
    const safePath = createStaleWorktree(repo, {
      relativePath: ".trailstep/worktrees/safe-run-1234abcd",
      branch,
    });
    const entry = createHotRun(repo, {
      runId: "safe-run",
      state: cellStateDoc({ worktreePath: safePath, branch }),
    });
    const unknownPath = createStaleWorktree(repo, {
      relativePath: ".trailstep/worktrees/unknown-1234abcd",
      branch: "trailstep/cell/unknown-1234abcd",
    });

    const report = await worktreesCleaner(makeRequest(repo, [entry]));

    expect(report.actions).toEqual([]);
    expect(hasSkip(report, safePath, "prune-blocked-by-unsafe-admin-entry")).toBe(true);
    expect(hasSkip(report, unknownPath, "unknown-owner")).toBe(true);
    expect(worktreeListed(repo, safePath)).toBe(true);
    expect(worktreeListed(repo, unknownPath)).toBe(true);
  });

  it("disables deletion and pruning when the inventory is incomplete", async () => {
    const repo = createRepo();
    const branch = "trailstep/cell/incomplete-1234abcd";
    const path = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/incomplete-1234abcd",
      branch,
    });
    const stalePath = createStaleWorktree(repo, {
      relativePath: ".trailstep/worktrees/incomplete-stale-1234abcd",
      branch: "trailstep/cell/incomplete-stale-1234abcd",
    });
    const entry = createHotRun(repo, {
      runId: "incomplete",
      state: cellStateDoc({ worktreePath: path, branch }),
    });

    const report = await worktreesCleaner(makeRequest(repo, [entry], { complete: false }));

    expect(report.actions).toEqual([]);
    expect(hasSkip(report, path, "incomplete-inventory")).toBe(true);
    expect(hasSkip(report, branch, "incomplete-inventory")).toBe(true);
    expect(hasSkip(report, stalePath, "incomplete-inventory")).toBe(true);
    expect(existsSync(path)).toBe(true);
    expect(branchExists(repo, branch)).toBe(true);
    expect(worktreeListed(repo, stalePath)).toBe(true);
  });

  it("plans without mutating, matches the apply action set deterministically, and is idempotent", async () => {
    const repo = createRepo();
    const branchA = "trailstep/cell/plan-a-1234abcd";
    const pathA = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/plan-a-1234abcd",
      branch: branchA,
    });
    const entryA = createHotRun(repo, {
      runId: "plan-a",
      state: cellStateDoc({ worktreePath: pathA, branch: branchA }),
    });
    const branchB = "trailstep/cell/plan-b-1234abcd";
    const pathB = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/plan-b-1234abcd",
      branch: branchB,
    });
    const entryB = createHotRun(repo, {
      runId: "plan-b",
      state: cellStateDoc({ worktreePath: pathB, branch: branchB }),
    });
    const worktreesBefore = git(repo, ["worktree", "list", "--porcelain"]);

    const planOne = await worktreesCleaner(makeRequest(repo, [entryA, entryB], { mode: "plan" }));
    const planTwo = await worktreesCleaner(makeRequest(repo, [entryA, entryB], { mode: "plan" }));

    expect(planOne).toEqual(planTwo);
    expect(planOne.actions).toHaveLength(4);
    expect(planOne.actions.map((action) => action.target)).toEqual(
      planOne.actions
        .map((action) => action.target)
        .slice()
        .sort((left, right) => left.localeCompare(right)),
    );
    expect(git(repo, ["worktree", "list", "--porcelain"])).toBe(worktreesBefore);
    expect(existsSync(pathA)).toBe(true);
    expect(existsSync(pathB)).toBe(true);
    expect(branchExists(repo, branchA)).toBe(true);
    expect(branchExists(repo, branchB)).toBe(true);

    const applied = await worktreesCleaner(makeRequest(repo, [entryA, entryB], { mode: "apply" }));

    expect(applied.failures).toEqual([]);
    expect(applied.actions).toEqual(planOne.actions);
    expect(existsSync(pathA)).toBe(false);
    expect(existsSync(pathB)).toBe(false);
    expect(branchExists(repo, branchA)).toBe(false);
    expect(branchExists(repo, branchB)).toBe(false);

    const repeated = await worktreesCleaner(makeRequest(repo, [entryA, entryB], { mode: "apply" }));
    expect(repeated.actions).toEqual([]);
    expect(repeated.skipped).toEqual([]);
    expect(repeated.failures).toEqual([]);
  });

  it("keeps locked stale admin entries, blocks global prune, and is idempotent in plan and apply", async () => {
    const repo = createRepo();
    const lockedBranch = "trailstep/cell/locked-run-1234abcd";
    const lockedPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/locked-run-1234abcd",
      branch: lockedBranch,
    });
    git(repo, ["worktree", "lock", "--reason", "fixture lock", lockedPath]);
    rmSync(lockedPath, { recursive: true, force: true });
    const lockedEntry = createHotRun(repo, {
      runId: "locked-run",
      state: cellStateDoc({ worktreePath: lockedPath, branch: lockedBranch }),
    });
    const staleBranch = "trailstep/cell/locked-neighbor-1234abcd";
    const stalePath = createStaleWorktree(repo, {
      relativePath: ".trailstep/worktrees/locked-neighbor-1234abcd",
      branch: staleBranch,
    });
    const staleEntry = createHotRun(repo, {
      runId: "locked-neighbor",
      state: cellStateDoc({ worktreePath: stalePath, branch: staleBranch }),
    });
    const entries = [lockedEntry, staleEntry];

    const planOne = await worktreesCleaner(makeRequest(repo, entries, { mode: "plan" }));
    const planTwo = await worktreesCleaner(makeRequest(repo, entries, { mode: "plan" }));

    expect(planOne).toEqual(planTwo);
    expect(planOne.actions).toEqual([]);
    expect(planOne.actions.some((action) => action.kind === "worktree-admin-prune")).toBe(false);
    expect(hasSkip(planOne, lockedPath, "worktree-locked")).toBe(true);
    expect(hasSkip(planOne, stalePath, "prune-blocked-by-locked-admin-entry")).toBe(true);
    expect(hasSkip(planOne, lockedBranch, "branch-checked-out")).toBe(true);
    expect(hasSkip(planOne, staleBranch, "branch-checked-out")).toBe(true);
    expect(worktreeListed(repo, lockedPath)).toBe(true);
    expect(worktreeListed(repo, stalePath)).toBe(true);

    const applyOne = await worktreesCleaner(makeRequest(repo, entries, { mode: "apply" }));
    const applyTwo = await worktreesCleaner(makeRequest(repo, entries, { mode: "apply" }));

    expect(applyOne).toEqual(applyTwo);
    expect(applyOne.actions).toEqual([]);
    expect(applyOne.failures).toEqual([]);
    expect(hasSkip(applyOne, lockedPath, "worktree-locked")).toBe(true);
    expect(hasSkip(applyOne, stalePath, "prune-blocked-by-locked-admin-entry")).toBe(true);
    expect(hasSkip(applyOne, lockedBranch, "branch-checked-out")).toBe(true);
    expect(worktreeListed(repo, lockedPath)).toBe(true);
    expect(worktreeListed(repo, stalePath)).toBe(true);
    expect(branchExists(repo, lockedBranch)).toBe(true);
    expect(branchExists(repo, staleBranch)).toBe(true);
  });

  it("isolates git status failures per worktree and still cleans healthy targets", async () => {
    const repo = createRepo();
    const badBranch = "trailstep/cell/bad-status-1234abcd";
    const badPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/bad-status-1234abcd",
      branch: badBranch,
    });
    const goodBranch = "trailstep/cell/good-status-1234abcd";
    const goodPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/good-status-1234abcd",
      branch: goodBranch,
    });
    const entries = [
      createHotRun(repo, {
        runId: "bad-status",
        state: cellStateDoc({ worktreePath: badPath, branch: badBranch }),
      }),
      createHotRun(repo, {
        runId: "good-status",
        state: cellStateDoc({ worktreePath: goodPath, branch: goodBranch }),
      }),
    ];
    const cleaner = createWorktreesCleaner(
      createRunner((args, cwd) =>
        args[0] === "status" && cwd === badPath
          ? { ok: false, error: "simulated status failure" }
          : undefined,
      ),
    );

    const report = await cleaner(makeRequest(repo, entries));

    expect(report.failures).toEqual([
      {
        target: badPath,
        message: "git status failed: simulated status failure",
        ownerRunId: "bad-status",
      },
    ]);
    expect(actionSummaries(report)).toEqual(
      expect.arrayContaining([
        { kind: "worktree-remove", target: goodPath },
        { kind: "branch-delete", target: goodBranch },
      ]),
    );
    expect(existsSync(badPath)).toBe(true);
    expect(branchExists(repo, badBranch)).toBe(true);
    expect(existsSync(goodPath)).toBe(false);
    expect(branchExists(repo, goodBranch)).toBe(false);
  });

  it("isolates git rev-list failures per worktree and branch target while cleaning healthy targets", async () => {
    const repo = createRepo();
    const badBranch = "trailstep/cell/bad-rev-1234abcd";
    const badPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/bad-rev-1234abcd",
      branch: badBranch,
    });
    const goodBranch = "trailstep/cell/good-rev-1234abcd";
    const goodPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/good-rev-1234abcd",
      branch: goodBranch,
    });
    const badOrphanBranch = "trailstep/cell/bad-rev-branch-1234abcd";
    git(repo, ["branch", badOrphanBranch]);
    const goodOrphanBranch = "trailstep/cell/good-rev-branch-1234abcd";
    git(repo, ["branch", goodOrphanBranch]);
    const entries = [
      createHotRun(repo, {
        runId: "bad-rev",
        state: cellStateDoc({ worktreePath: badPath, branch: badBranch }),
      }),
      createHotRun(repo, {
        runId: "good-rev",
        state: cellStateDoc({ worktreePath: goodPath, branch: goodBranch }),
      }),
      createHotRun(repo, { runId: "bad-rev-branch", state: {} }),
      createHotRun(repo, { runId: "good-rev-branch", state: {} }),
    ];
    const failedRefs = new Set([
      `HEAD..refs/heads/${badBranch}`,
      `HEAD..refs/heads/${badOrphanBranch}`,
    ]);
    const cleaner = createWorktreesCleaner(
      createRunner((args) =>
        args[0] === "rev-list" && args.some((arg) => failedRefs.has(arg))
          ? { ok: false, error: "simulated rev-list failure" }
          : undefined,
      ),
    );

    const report = await cleaner(makeRequest(repo, entries));

    expect(report.failures).toEqual(
      expect.arrayContaining([
        {
          target: badPath,
          message: `git rev-list failed for refs/heads/${badBranch}: simulated rev-list failure`,
          ownerRunId: "bad-rev",
        },
        {
          target: badOrphanBranch,
          message: `git rev-list failed for refs/heads/${badOrphanBranch}: simulated rev-list failure`,
          ownerRunId: "bad-rev-branch",
        },
      ]),
    );
    expect(report.failures).toHaveLength(2);
    expect(existsSync(badPath)).toBe(true);
    expect(branchExists(repo, badBranch)).toBe(true);
    expect(branchExists(repo, badOrphanBranch)).toBe(true);
    expect(existsSync(goodPath)).toBe(false);
    expect(branchExists(repo, goodBranch)).toBe(false);
    expect(branchExists(repo, goodOrphanBranch)).toBe(false);
  });

  it("isolates git worktree remove failures per worktree and still cleans healthy targets", async () => {
    const repo = createRepo();
    const badBranch = "trailstep/cell/bad-remove-1234abcd";
    const badPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/bad-remove-1234abcd",
      branch: badBranch,
    });
    const goodBranch = "trailstep/cell/good-remove-1234abcd";
    const goodPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/good-remove-1234abcd",
      branch: goodBranch,
    });
    const entries = [
      createHotRun(repo, {
        runId: "bad-remove",
        state: cellStateDoc({ worktreePath: badPath, branch: badBranch }),
      }),
      createHotRun(repo, {
        runId: "good-remove",
        state: cellStateDoc({ worktreePath: goodPath, branch: goodBranch }),
      }),
    ];
    const cleaner = createWorktreesCleaner(
      createRunner((args) =>
        args[0] === "worktree" && args[1] === "remove" && args[2] === badPath
          ? { ok: false, error: "simulated remove failure" }
          : undefined,
      ),
    );

    const report = await cleaner(makeRequest(repo, entries));

    expect(report.failures).toEqual([
      {
        target: badPath,
        message: "git worktree remove failed: simulated remove failure",
        ownerRunId: "bad-remove",
      },
    ]);
    expect(actionSummaries(report)).toEqual(
      expect.arrayContaining([
        { kind: "worktree-remove", target: goodPath },
        { kind: "branch-delete", target: goodBranch },
      ]),
    );
    expect(existsSync(badPath)).toBe(true);
    expect(branchExists(repo, badBranch)).toBe(true);
    expect(existsSync(goodPath)).toBe(false);
    expect(branchExists(repo, goodBranch)).toBe(false);
  });

  it("isolates git worktree prune failures per stale candidate and still cleans healthy targets", async () => {
    const repo = createRepo();
    const staleBranch = "trailstep/cell/bad-prune-1234abcd";
    const stalePath = createStaleWorktree(repo, {
      relativePath: ".trailstep/worktrees/bad-prune-1234abcd",
      branch: staleBranch,
    });
    const goodBranch = "trailstep/cell/good-prune-1234abcd";
    const goodPath = addWorktree(repo, {
      relativePath: ".trailstep/worktrees/good-prune-1234abcd",
      branch: goodBranch,
    });
    const entries = [
      createHotRun(repo, {
        runId: "bad-prune",
        state: cellStateDoc({ worktreePath: stalePath, branch: staleBranch }),
      }),
      createHotRun(repo, {
        runId: "good-prune",
        state: cellStateDoc({ worktreePath: goodPath, branch: goodBranch }),
      }),
    ];
    const cleaner = createWorktreesCleaner(
      createRunner((args) =>
        args[0] === "worktree" && args[1] === "prune"
          ? { ok: false, error: "simulated prune failure" }
          : undefined,
      ),
    );

    const report = await cleaner(makeRequest(repo, entries));

    expect(report.failures).toEqual([
      {
        target: stalePath,
        message: "git worktree prune failed: simulated prune failure",
        ownerRunId: "bad-prune",
      },
    ]);
    expect(report.actions.some((action) => action.kind === "worktree-admin-prune")).toBe(false);
    expect(actionSummaries(report)).toEqual(
      expect.arrayContaining([
        { kind: "worktree-remove", target: goodPath },
        { kind: "branch-delete", target: goodBranch },
      ]),
    );
    expect(worktreeListed(repo, stalePath)).toBe(true);
    expect(branchExists(repo, staleBranch)).toBe(true);
    expect(existsSync(goodPath)).toBe(false);
    expect(branchExists(repo, goodBranch)).toBe(false);
  });

  it("isolates git branch -d failures per branch and still deletes healthy branches", async () => {
    const repo = createRepo();
    const badBranch = "trailstep/cell/bad-delete-1234abcd";
    git(repo, ["branch", badBranch]);
    const goodBranch = "trailstep/cell/good-delete-1234abcd";
    git(repo, ["branch", goodBranch]);
    const entries = [
      createHotRun(repo, { runId: "bad-delete", state: {} }),
      createHotRun(repo, { runId: "good-delete", state: {} }),
    ];
    const cleaner = createWorktreesCleaner(
      createRunner((args) =>
        args[0] === "branch" && args[1] === "-d" && args[2] === badBranch
          ? { ok: false, error: "simulated branch delete failure" }
          : undefined,
      ),
    );

    const report = await cleaner(makeRequest(repo, entries));

    expect(report.failures).toEqual([
      {
        target: badBranch,
        message: "git branch -d failed: simulated branch delete failure",
        ownerRunId: "bad-delete",
      },
    ]);
    expect(actionSummaries(report)).toEqual([{ kind: "branch-delete", target: goodBranch }]);
    expect(branchExists(repo, badBranch)).toBe(true);
    expect(branchExists(repo, goodBranch)).toBe(false);
  });

  it("clamps oversized apply and plan reports to the contract caps and stays parseable", async () => {
    const repo = createRepo();
    mkdirSync(join(repo, ".trailstep", "worktrees"), { recursive: true });
    const managedCount = 501;
    const unmanagedCount = 501;
    const malformedCount = 101;
    const ownerEntry = createHotRun(repo, { runId: "caprun", state: {} });
    const porcelainLines: string[] = [
      `worktree ${repo}`,
      "HEAD 0000000000000000000000000000000000000000",
      "branch refs/heads/main",
      "",
    ];
    for (let index = 0; index < managedCount; index += 1) {
      const dispatch = index + 1;
      const relativePath = `.trailstep/worktrees/caprun/dispatch-${dispatch}/1-task`;
      const branch = `trailstep/orchestrator/caprun/dispatch-${dispatch}/1-task`;
      porcelainLines.push(
        `worktree ${join(repo, relativePath)}`,
        "HEAD 0000000000000000000000000000000000000000",
        `branch refs/heads/${branch}`,
        "prunable gitdir file points to non-existent location",
        "",
      );
    }
    const outsidePath = tmpDir("trailstep-wt-cap-outside-");
    for (let index = 0; index < unmanagedCount; index += 1) {
      porcelainLines.push(
        `worktree ${outsidePath}`,
        "HEAD 0000000000000000000000000000000000000000",
        "",
      );
    }
    const malformedEntries = Array.from({ length: malformedCount }, (_, index) =>
      createHotRun(repo, {
        runId: `malformed-${String(index).padStart(3, "0")}`,
        rawRootState: "{not valid json",
      }),
    );
    const entries = [ownerEntry, ...malformedEntries];
    const listOutput = porcelainLines.join("\n");
    const longError = `simulated prune failure ${"x".repeat(1500)}`;
    const applyCleaner = createWorktreesCleaner(
      createRunner((args) => {
        if (args[0] === "worktree" && args[1] === "list") {
          return { ok: true, stdout: listOutput };
        }
        if (args[0] === "for-each-ref") {
          return { ok: true, stdout: "" };
        }
        if (args[0] === "worktree" && args[1] === "prune") {
          return { ok: false, error: longError };
        }
        return undefined;
      }),
    );

    const applyReport = await applyCleaner(makeRequest(repo, entries, { mode: "apply" }));

    expect(applyReport.actions).toEqual([]);
    expect(applyReport.failures).toHaveLength(100);
    expect(applyReport.skipped).toHaveLength(500);
    expect(applyReport.warnings).toHaveLength(100);
    expect(applyReport.failures.every((failure) => failure.message.length <= 1000)).toBe(true);
    expect(
      applyReport.failures.every((failure) => failure.message.includes("simulated prune")),
    ).toBe(true);
    expect(applyReport.warnings.every((warning) => warning.length <= 1000)).toBe(true);
    expect(applyReport.summary?.length).toBeLessThanOrEqual(1000);
    expect((await parseWithCoreContract(applyReport)).ok).toBe(true);

    const planCleaner = createWorktreesCleaner(
      createRunner((args) => {
        if (args[0] === "worktree" && args[1] === "list") {
          return { ok: true, stdout: listOutput };
        }
        if (args[0] === "for-each-ref") {
          return { ok: true, stdout: "" };
        }
        if (args[0] === "rev-list") {
          return { ok: true, stdout: "0" };
        }
        return undefined;
      }),
    );

    const planReport = await planCleaner(makeRequest(repo, entries, { mode: "plan" }));
    const repeatPlan = await planCleaner(makeRequest(repo, entries, { mode: "plan" }));

    expect(planReport.actions).toHaveLength(500);
    expect(planReport.skipped).toHaveLength(500);
    expect(planReport.failures).toEqual([]);
    expect(planReport.warnings).toHaveLength(100);
    expect(planReport.summary).toBe("Planned 500 action(s), skipped 500, failed 0.");
    expect(repeatPlan).toEqual(planReport);
    expect((await parseWithCoreContract(planReport)).ok).toBe(true);
  });

  it("fails closed on unknown options and non-git project roots without throwing", async () => {
    const repo = createRepo();
    const optionReport = await worktreesCleaner(
      makeRequest(repo, [], { options: { argv: ["rm"] } }),
    );
    expect(optionReport.actions).toEqual([]);
    expect(optionReport.skipped).toEqual([]);
    expect(optionReport.failures).toEqual([
      { target: "options", message: "unsupported cleaner option(s): argv." },
    ]);

    const nonGit = tmpProject("trailstep-wt-nongit-");
    const nonGitReport = await worktreesCleaner(makeRequest(nonGit, []));
    expect(nonGitReport.actions).toEqual([]);
    expect(nonGitReport.skipped).toEqual([]);
    expect(nonGitReport.failures).toHaveLength(1);
    expect(nonGitReport.failures[0]?.target).toBe(".trailstep/worktrees");
    expect(nonGitReport.failures[0]?.message).toContain("git worktree list failed");
  });
});
