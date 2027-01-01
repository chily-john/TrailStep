// biome-ignore-all lint/style/noExcessiveLinesPerFile: single-file post-build live validation; fixture staging stays inline to respect the scripts/ single-file guard
// Built-CLI live validation for the storage-lifecycle cleaner seam.
//
// Manual post-build gate (run after `pnpm build`, from a clean checkout):
//   pnpm run validate:storage-cleaners
// It exercises the built CLI (`engine/cli/dist/index.js`) against a temporary
// real git project linked to the built `@mountain/flows` package, proving
// package-manifest resolution of `@mountain/flows#worktrees`, built-dist
// export of `worktreesCleaner`, plan/apply/status machine JSON, dry-run
// non-mutation and determinism, safe-only deletions, explicit/unmanaged
// retention, orphan branch reaping, pinned-archive retention and isolated
// failure/timeout/invalid-report/resolution-error fixtures. This is a
// post-build maintenance entry: it fails loudly when built dist artifacts are
// missing. Scratch files live under `TRAILSTEP_TMP_DIR` (or `os.tmpdir()`) and
// are removed in `finally`; node builtins only, no relative runtime imports.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

type Env = Record<string, string | undefined>;
type JsonObject = Record<string, unknown>;

interface CleanerAction {
  readonly kind: string;
  readonly target: string;
  readonly reason: string;
  readonly ownerRunId?: string;
}

interface CleanerSkip {
  readonly target: string;
  readonly reason: string;
  readonly ownerRunId?: string;
}

interface CleanerFailure {
  readonly target: string;
  readonly message: string;
}

interface CleanerResult {
  readonly ref: string;
  readonly outcome: string;
  readonly mode: string;
  readonly actions: readonly CleanerAction[];
  readonly skipped: readonly CleanerSkip[];
  readonly failures: readonly CleanerFailure[];
  readonly warnings: readonly string[];
  readonly summary?: string;
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const cliEntry = join(root, "engine", "cli", "dist", "index.js");
const flowsDir = join(root, "mountain", "flows");
const flowsDist = join(flowsDir, "dist", "index.js");

const FLOWS_REF = "@mountain/flows#worktrees";
const TIMEOUT_REF = "./fixtures/timeout.mjs#clean";
const CRASH_REF = "./fixtures/crash.mjs#clean";
const INVALID_REF = "./fixtures/invalid.mjs#clean";
const MISSING_REF = "./fixtures/missing.mjs#clean";
const HEALTHY_REF = "./fixtures/healthy.mjs#clean";
const CLEANER_REFS = [FLOWS_REF, TIMEOUT_REF, CRASH_REF, INVALID_REF, MISSING_REF, HEALTHY_REF];

function readEnv(name: string): string | undefined {
  return (process.env as Readonly<Record<string, string | undefined>>)[name];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function requireBuild(paths: readonly string[]): void {
  const missing = paths.filter((path) => !existsSync(path));
  if (missing.length > 0) {
    throw new Error(
      `scripts/validate-storage-cleaners.ts requires a prior \`pnpm build\`; missing:\n${missing.join("\n")}`,
    );
  }
}

function childEnv(tempRoot: string): Env {
  const home = join(tempRoot, "home");
  const osTmp = join(tempRoot, "os-tmp");
  const cliTmp = join(tempRoot, "cli-tmp");
  for (const dir of [home, osTmp, cliTmp]) {
    mkdirSync(dir, { recursive: true });
  }
  const env: Env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key === "TRAILSTEP_PROJECT_ROOT" || key === "TRAILSTEP_RUNS_ROOT") {
      continue;
    }
    env[key] = value;
  }
  env.HOME = home;
  env.USERPROFILE = home;
  env.TMPDIR = osTmp;
  env.TEMP = osTmp;
  env.TMP = osTmp;
  env.TRAILSTEP_TMP_DIR = cliTmp;
  return env;
}

function git(cwd: string, args: readonly string[], env: Env): string {
  try {
    return execFileSync("git", [...args], {
      cwd,
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trimEnd();
  } catch (error) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${messageOf(error)}`);
  }
}

function branchExists(project: string, branch: string, env: Env): boolean {
  const result = spawnSync("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], {
    cwd: project,
    env,
    encoding: "utf8",
  });
  return result.status === 0;
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

async function writeSource(path: string, source: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, source, "utf8");
}

async function initRepo(project: string, env: Env): Promise<string> {
  await mkdir(project, { recursive: true });
  git(project, ["init", "-b", "main"], env);
  git(project, ["config", "user.name", "TrailStep Validation"], env);
  git(project, ["config", "user.email", "validation@example.invalid"], env);
  git(project, ["config", "commit.gpgsign", "false"], env);
  await writeSource(join(project, ".gitignore"), ".trailstep/\n");
  git(project, ["add", "-A"], env);
  git(project, ["commit", "-m", "fixture base"], env);
  return git(project, ["rev-parse", "HEAD"], env);
}

async function addWorktree(
  project: string,
  relativePath: string,
  branch: string,
  env: Env,
): Promise<string> {
  const absolute = join(project, relativePath);
  await mkdir(dirname(absolute), { recursive: true });
  git(project, ["worktree", "add", "-b", branch, absolute, "HEAD"], env);
  return absolute;
}

function stateDoc(options: {
  readonly worktreePath?: string;
  readonly branch?: string;
  readonly inputPath?: string;
  readonly inputBranch?: string;
  readonly cleanup?: "auto" | "never";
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
  return {
    ...(options.worktreePath === undefined ? {} : { "cell.worktreePath": options.worktreePath }),
    ...(options.branch === undefined ? {} : { "cell.worktreeBranch": options.branch }),
    "cell.input": { worktree },
  };
}

async function writeEvents(runDir: string, runId: string, runName: string): Promise<void> {
  const timestamp = "2020-01-01T00:00:00.000Z";
  const events = [
    {
      id: `${runId}-started`,
      runId,
      workflowId: "storage-cleaner-validation",
      type: "workflow.started",
      timestamp,
      schemaVersion: "v0",
      payload: { runName },
    },
    {
      id: `${runId}-completed`,
      runId,
      workflowId: "storage-cleaner-validation",
      type: "workflow.completed",
      timestamp,
      schemaVersion: "v0",
      payload: {},
    },
  ];
  await writeSource(
    join(runDir, "events.jsonl"),
    `${events.map((event) => JSON.stringify(event)).join("\n")}\n`,
  );
}

async function createHotRun(
  project: string,
  runId: string,
  options: {
    readonly runName?: string;
    readonly state?: Record<string, unknown>;
    readonly branchStates?: Record<string, Record<string, unknown>>;
  } = {},
): Promise<void> {
  const runDir = join(project, ".trailstep", "runs", runId);
  await mkdir(runDir, { recursive: true });
  await writeEvents(runDir, runId, options.runName ?? runId);
  if (options.state !== undefined) {
    await writeJson(join(runDir, "state.json"), options.state);
  }
  for (const [branchId, doc] of Object.entries(options.branchStates ?? {})) {
    await writeJson(join(runDir, "branches", `${branchId}.state.json`), doc);
  }
}

function runCli(project: string, env: Env, args: readonly string[]) {
  const result = spawnSync(process.execPath, [cliEntry, ...args], {
    cwd: project,
    env,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error !== undefined) {
    throw new Error(`built CLI ${args.join(" ")} failed to start: ${result.error.message}`);
  }
  if (result.signal !== null) {
    throw new Error(`built CLI ${args.join(" ")} terminated by signal ${result.signal}`);
  }
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

function runCliJson(project: string, env: Env, args: readonly string[]): JsonObject {
  const label = `storage ${args.join(" ")}`;
  const result = runCli(project, env, args);
  if (result.status !== 0) {
    throw new Error(
      `built CLI ${label} exited ${String(result.status)}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout.trim());
  } catch (error) {
    throw new Error(
      `built CLI ${label} did not emit one JSON object: ${messageOf(error)}\n--- stdout ---\n${result.stdout}\n--- stderr ---\n${result.stderr}`,
    );
  }
  assert.ok(
    typeof parsed === "object" && parsed !== null && !Array.isArray(parsed),
    `${label} expected a JSON object`,
  );
  return parsed as JsonObject;
}

function cleanersOf(payload: JsonObject, label: string): readonly CleanerResult[] {
  const cleaners = payload.cleaners;
  assert.ok(Array.isArray(cleaners), `${label}: cleaners must be an array`);
  return cleaners as readonly CleanerResult[];
}

function cleanerByRef(cleaners: readonly CleanerResult[], ref: string): CleanerResult {
  const matches = cleaners.filter((cleaner) => cleaner.ref === ref);
  assert.equal(matches.length, 1, `expected exactly one cleaner result for ${ref}`);
  const [match] = matches;
  assert.ok(match !== undefined, `missing cleaner result for ${ref}`);
  return match;
}

function assertSkip(cleaner: CleanerResult, target: string, reason: string, ownerRunId?: string) {
  const found = cleaner.skipped.some(
    (skip) =>
      skip.target === target &&
      skip.reason === reason &&
      (ownerRunId === undefined || skip.ownerRunId === ownerRunId),
  );
  assert.ok(
    found,
    `${cleaner.ref} expected skip ${reason} for ${target}${ownerRunId === undefined ? "" : ` (${ownerRunId})`}; got ${JSON.stringify(cleaner.skipped)}`,
  );
}

async function snapshotTree(root: string, skip: ReadonlySet<string>): Promise<string[]> {
  const entries: string[] = [];
  const walk = async (dir: string, rel: string): Promise<void> => {
    const dirents = await readdir(dir, { withFileTypes: true });
    dirents.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of dirents) {
      const childRel = rel.length === 0 ? entry.name : `${rel}/${entry.name}`;
      if (entry.name === ".git" || entry.name === "node_modules" || skip.has(childRel)) {
        continue;
      }
      if (entry.isDirectory()) {
        entries.push(`${childRel}/`);
        await walk(join(dir, entry.name), childRel);
      } else {
        const content = await readFile(join(dir, entry.name));
        const digest = createHash("sha256").update(content).digest("hex");
        entries.push(`${childRel}:${digest}`);
      }
    }
  };
  await walk(root, "");
  return entries;
}

async function snapshotProject(project: string): Promise<string[]> {
  return snapshotTree(project, new Set([".trailstep/worktrees", "manual-worktree"]));
}

interface WorktreeSnapshot {
  readonly head: string;
  readonly status: string;
  readonly files: readonly string[];
}

async function snapshotWorktrees(
  worktrees: readonly string[],
  env: Env,
): Promise<Record<string, WorktreeSnapshot>> {
  const snapshots: Record<string, WorktreeSnapshot> = {};
  for (const path of [...worktrees].sort((left, right) => left.localeCompare(right))) {
    snapshots[path] = {
      head: git(path, ["rev-parse", "HEAD"], env),
      status: git(path, ["status", "--porcelain"], env),
      files: await snapshotTree(path, new Set()),
    };
  }
  return snapshots;
}

function gitSnapshot(project: string, env: Env): JsonObject {
  return {
    worktrees: git(project, ["worktree", "list", "--porcelain"], env),
    branches: git(
      project,
      ["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"],
      env,
    ),
    head: git(project, ["rev-parse", "HEAD"], env),
  };
}

interface FixturePaths {
  readonly deletedWorktrees: readonly string[];
  readonly retainedWorktrees: readonly string[];
  readonly deletedBranches: readonly string[];
  readonly retainedBranches: readonly string[];
}

async function stageProject(project: string, env: Env, baseCommit: string): Promise<FixturePaths> {
  await mkdir(join(project, "node_modules", "@mountain"), { recursive: true });
  await symlink(flowsDir, join(project, "node_modules", "@mountain", "flows"), "dir");

  await writeSource(
    join(project, "fixtures", "timeout.mjs"),
    "export function clean() {\n  while (true) {}\n}\n",
  );
  await writeSource(
    join(project, "fixtures", "crash.mjs"),
    'export function clean() {\n  process.stderr.write("validation crash\\n");\n  process.exit(3);\n}\n',
  );
  await writeSource(
    join(project, "fixtures", "invalid.mjs"),
    'export function clean() {\n  return { schemaVersion: 1, actions: "bad", skipped: [], failures: [], warnings: [] };\n}\n',
  );
  await writeSource(
    join(project, "fixtures", "healthy.mjs"),
    [
      "export function clean(request) {",
      "  return {",
      "    schemaVersion: 1,",
      "    actions: [],",
      "    skipped: [],",
      "    failures: [],",
      "    warnings: [],",
      '    summary: "healthy:" + request.mode,',
      "  };",
      "}",
      "",
    ].join("\n"),
  );

  await writeJson(join(project, ".trailstep", "config.json"), {
    storage: {
      lifecycle: {
        enabled: true,
        archiveAfter: false,
        deleteAfter: false,
        tmp: { archiveAfter: false, deleteAfter: false },
        cleaners: [
          { ref: FLOWS_REF },
          { ref: TIMEOUT_REF, timeoutMs: 500 },
          { ref: CRASH_REF, timeoutMs: 5_000 },
          { ref: INVALID_REF, timeoutMs: 5_000 },
          { ref: MISSING_REF, timeoutMs: 5_000 },
          { ref: HEALTHY_REF, timeoutMs: 5_000 },
        ],
      },
    },
  });

  // No-branches hot terminal run: durable ownership, no branches directory.
  const nbPath = await addWorktree(
    project,
    ".trailstep/worktrees/nb-run-1234abcd",
    "trailstep/cell/nb-run-1234abcd",
    env,
  );
  await createHotRun(project, "nb-run", {
    state: stateDoc({
      worktreePath: nbPath,
      branch: "trailstep/cell/nb-run-1234abcd",
    }),
  });

  // Orchestrator branch-state ownership: reclaimable convention from branch state only.
  const orchBranch = "trailstep/orchestrator/orch-run/dispatch-1/1-task";
  const orchRel = ".trailstep/worktrees/orch-run/dispatch-1/1-task";
  const orchPath = await addWorktree(project, orchRel, orchBranch, env);
  await createHotRun(project, "orch-run", {
    branchStates: {
      "branch-1": stateDoc({
        worktreePath: orchPath,
        branch: orchBranch,
        inputPath: orchRel,
        inputBranch: orchBranch,
      }),
    },
  });

  // Orchestrator branch-state ownership with cleanup "never" retains both.
  const neverBranch = "trailstep/orchestrator/never-orch/dispatch-1/1-task";
  const neverRel = ".trailstep/worktrees/never-orch/dispatch-1/1-task";
  const neverPath = await addWorktree(project, neverRel, neverBranch, env);
  await createHotRun(project, "never-orch", {
    branchStates: {
      "branch-1": {
        ...stateDoc({
          worktreePath: neverPath,
          branch: neverBranch,
          inputPath: neverRel,
          inputBranch: neverBranch,
        }),
        "cell.worktreeCleanup": { requested: "never", status: "kept" },
      },
    },
  });

  // Duplicate runName without durable records is ambiguous and retained.
  const dupBranch = "trailstep/cell/dup-1234abcd";
  const dupPath = await addWorktree(project, ".trailstep/worktrees/dup-1234abcd", dupBranch, env);
  await createHotRun(project, "dup-a", { runName: "dup", state: {} });
  await createHotRun(project, "dup-b", { runName: "dup", state: {} });

  // Pinned archive matches by runId convention only and is retained.
  const pinnedBranch = "trailstep/cell/pinned-arch-1234abcd";
  const pinnedPath = await addWorktree(
    project,
    ".trailstep/worktrees/pinned-arch-1234abcd",
    pinnedBranch,
    env,
  );
  await writeJson(join(project, ".trailstep", "runs", ".archive", "pinned-arch.manifest.json"), {
    schemaVersion: 2,
    payloadFormat: "tar.gz",
    runId: "pinned-arch",
    archivedAt: "2020-01-01T00:00:00.000Z",
    pinned: true,
  });

  // Explicit user branch and explicit managed-prefix branch keep the branch.
  const explicitUserBranch = "feature/user-work";
  const explicitUserRel = ".trailstep/worktrees/explicit-user-1234abcd";
  const explicitUserPath = await addWorktree(project, explicitUserRel, explicitUserBranch, env);
  await createHotRun(project, "explicit-user", {
    state: stateDoc({
      worktreePath: explicitUserPath,
      branch: explicitUserBranch,
      inputPath: explicitUserRel,
      inputBranch: explicitUserBranch,
    }),
  });
  const explicitManagedBranch = "trailstep/cell/custom-1234abcd";
  const explicitManagedRel = ".trailstep/worktrees/explicit-managed-1234abcd";
  const explicitManagedPath = await addWorktree(
    project,
    explicitManagedRel,
    explicitManagedBranch,
    env,
  );
  await createHotRun(project, "explicit-managed", {
    state: stateDoc({
      worktreePath: explicitManagedPath,
      branch: explicitManagedBranch,
      inputPath: explicitManagedRel,
      inputBranch: explicitManagedBranch,
    }),
  });

  // Unmanaged worktree outside `.trailstep/worktrees` is retained.
  const manualPath = join(project, "manual-worktree");
  await mkdir(dirname(manualPath), { recursive: true });
  git(project, ["worktree", "add", "-b", "feature/manual", manualPath, baseCommit], env);

  // Orphan managed branches: one merged (safe delete), one unmerged (retained).
  const orphanBranch = "trailstep/cell/orphan-1234abcd";
  git(project, ["branch", orphanBranch, baseCommit], env);
  await createHotRun(project, "orphan", { state: {} });
  const unmergedBranch = "trailstep/cell/unmerged-1234abcd";
  const tree = git(project, ["rev-parse", "HEAD^{tree}"], env);
  const commit = git(project, ["commit-tree", tree, "-p", "HEAD", "-m", "unmerged"], env);
  git(project, ["branch", unmergedBranch, commit], env);
  await createHotRun(project, "unmerged", { state: {} });

  return {
    deletedWorktrees: [nbPath, orchPath, explicitUserPath, explicitManagedPath],
    retainedWorktrees: [dupPath, neverPath, pinnedPath, manualPath],
    deletedBranches: ["trailstep/cell/nb-run-1234abcd", orchBranch, orphanBranch],
    retainedBranches: [
      dupBranch,
      neverBranch,
      pinnedBranch,
      explicitManagedBranch,
      explicitUserBranch,
      unmergedBranch,
      "feature/manual",
    ],
  };
}

async function runValidation(tempRoot: string): Promise<void> {
  const env = childEnv(tempRoot);
  const project = join(tempRoot, "project");
  const baseCommit = await initRepo(project, env);
  const paths = await stageProject(project, env, baseCommit);

  const stateFile = join(project, ".trailstep", ".storage-lifecycle.json");
  const lockFile = join(project, ".trailstep", ".storage-lifecycle.lock");
  const flowsModule = (await import(pathToFileURL(flowsDist).href)) as {
    readonly worktreesCleaner?: unknown;
  };
  assert.equal(
    typeof flowsModule.worktreesCleaner,
    "function",
    "built @mountain/flows dist/index.js must export function worktreesCleaner",
  );

  // Plan/status are read-only and deterministic.
  const allWorktrees = [...paths.deletedWorktrees, ...paths.retainedWorktrees];
  const beforeFiles = await snapshotProject(project);
  const beforeGit = gitSnapshot(project, env);
  const beforeWorktrees = await snapshotWorktrees(allWorktrees, env);
  const dryOne = runCliJson(project, env, ["storage", "gc", "--dry-run", "--json"]);
  const dryTwo = runCliJson(project, env, ["storage", "gc", "--dry-run", "--json"]);
  const status = runCliJson(project, env, ["storage", "status", "--json"]);
  const afterFiles = await snapshotProject(project);
  const afterGit = gitSnapshot(project, env);
  const afterWorktrees = await snapshotWorktrees(allWorktrees, env);
  assert.deepEqual(
    afterFiles,
    beforeFiles,
    "dry-run/status must not mutate project files or contents",
  );
  assert.deepEqual(
    afterWorktrees,
    beforeWorktrees,
    "dry-run/status must not mutate existing worktree files, git status, or HEAD",
  );
  assert.deepEqual(afterGit, beforeGit, "dry-run/status must not mutate worktrees or branches");
  assert.equal(existsSync(stateFile), false, "dry-run/status must not write lifecycle state");
  assert.equal(existsSync(lockFile), false, "dry-run/status must not leave the lifecycle lock");
  assert.deepEqual(dryTwo, dryOne, "repeated dry-run JSON must be deterministic");
  assert.equal(status.schemaVersion, 1);
  assert.equal(status.enabled, true);
  assert.equal(status.hotRuns, 9);
  assert.equal(status.archivedRuns, 1);

  const dryCleaners = cleanersOf(dryOne, "dry-run");
  const statusCleaners = cleanersOf(status, "status");
  assert.equal(dryOne.schemaVersion, 1);
  assert.equal(dryOne.dryRun, true);
  assert.deepEqual(dryOne.applied, []);
  assert.deepEqual(dryOne.planned, []);
  assert.deepEqual(
    dryCleaners.map((cleaner) => cleaner.ref),
    CLEANER_REFS,
    "cleaner results must preserve config order",
  );
  assert.deepEqual(
    dryCleaners.map((cleaner) => cleaner.outcome),
    ["ok", "timed-out", "runtime-error", "invalid-report", "resolution-error", "ok"],
  );
  assert.deepEqual(
    dryCleaners.map((cleaner) => cleaner.mode),
    ["plan", "plan", "plan", "plan", "plan", "plan"],
  );
  assert.deepEqual(statusCleaners, dryCleaners, "status must report plan-mode cleaner results");

  const flowsPlan = cleanerByRef(dryCleaners, FLOWS_REF);
  const expectedActions: CleanerAction[] = [
    {
      kind: "worktree-remove",
      target: join(project, ".trailstep/worktrees/explicit-managed-1234abcd"),
      reason: "clean-worktree-no-unique-commits",
      ownerRunId: "explicit-managed",
    },
    {
      kind: "worktree-remove",
      target: join(project, ".trailstep/worktrees/explicit-user-1234abcd"),
      reason: "clean-worktree-no-unique-commits",
      ownerRunId: "explicit-user",
    },
    {
      kind: "worktree-remove",
      target: join(project, ".trailstep/worktrees/nb-run-1234abcd"),
      reason: "clean-worktree-no-unique-commits",
      ownerRunId: "nb-run",
    },
    {
      kind: "worktree-remove",
      target: join(project, ".trailstep/worktrees/orch-run/dispatch-1/1-task"),
      reason: "clean-worktree-no-unique-commits",
      ownerRunId: "orch-run",
    },
    {
      kind: "branch-delete",
      target: "trailstep/cell/nb-run-1234abcd",
      reason: "merged-into-head",
      ownerRunId: "nb-run",
    },
    {
      kind: "branch-delete",
      target: "trailstep/cell/orphan-1234abcd",
      reason: "merged-into-head",
      ownerRunId: "orphan",
    },
    {
      kind: "branch-delete",
      target: "trailstep/orchestrator/orch-run/dispatch-1/1-task",
      reason: "merged-into-head",
      ownerRunId: "orch-run",
    },
  ];
  assert.deepEqual(flowsPlan.actions, expectedActions, "plan proposes only safe managed deletions");
  assert.ok(flowsPlan.summary?.startsWith("Planned "));
  assertSkip(flowsPlan, paths.retainedWorktrees[0] as string, "ambiguous-owner");
  assertSkip(
    flowsPlan,
    paths.retainedWorktrees[1] as string,
    "explicit-cleanup-never",
    "never-orch",
  );
  assertSkip(flowsPlan, paths.retainedWorktrees[2] as string, "owner-not-eligible:archive-pinned");
  assertSkip(flowsPlan, paths.retainedWorktrees[3] as string, "unmanaged-worktree-path");
  assertSkip(flowsPlan, "trailstep/cell/dup-1234abcd", "ambiguous-owner");
  assertSkip(
    flowsPlan,
    "trailstep/orchestrator/never-orch/dispatch-1/1-task",
    "explicit-cleanup-never",
    "never-orch",
  );
  assertSkip(flowsPlan, "trailstep/cell/pinned-arch-1234abcd", "owner-not-eligible:archive-pinned");
  assertSkip(flowsPlan, "trailstep/cell/custom-1234abcd", "explicit-branch-retained");
  assertSkip(flowsPlan, "feature/user-work", "unmanaged-branch-prefix");
  assertSkip(flowsPlan, "trailstep/cell/unmerged-1234abcd", "branch-unmerged");

  const timeout = cleanerByRef(dryCleaners, TIMEOUT_REF);
  const crash = cleanerByRef(dryCleaners, CRASH_REF);
  const invalid = cleanerByRef(dryCleaners, INVALID_REF);
  const missing = cleanerByRef(dryCleaners, MISSING_REF);
  const healthy = cleanerByRef(dryCleaners, HEALTHY_REF);
  assert.ok(timeout.failures[0]?.message.includes("timed out"));
  assert.ok(crash.failures[0]?.message.includes("exit code 3"));
  assert.ok(invalid.failures[0]?.message.includes("actions must be an array"));
  assert.ok(missing.failures[0]?.message.includes("not found"));
  assert.equal(healthy.summary, "healthy:plan");
  assert.deepEqual(healthy.failures, []);

  // Apply runs every cleaner in order despite isolated failures.
  const apply = runCliJson(project, env, ["storage", "gc", "--json"]);
  assert.equal(apply.schemaVersion, 1);
  assert.equal(apply.dryRun, false);
  assert.deepEqual(apply.planned, []);
  assert.deepEqual(apply.applied, []);
  assert.deepEqual(apply.failures, []);
  const applyCleaners = cleanersOf(apply, "apply");
  assert.deepEqual(
    applyCleaners.map((cleaner) => [cleaner.ref, cleaner.outcome, cleaner.mode]),
    [
      [FLOWS_REF, "ok", "apply"],
      [TIMEOUT_REF, "timed-out", "apply"],
      [CRASH_REF, "runtime-error", "apply"],
      [INVALID_REF, "invalid-report", "apply"],
      [MISSING_REF, "resolution-error", "apply"],
      [HEALTHY_REF, "ok", "apply"],
    ],
  );
  const flowsApply = cleanerByRef(applyCleaners, FLOWS_REF);
  assert.deepEqual(flowsApply.actions, expectedActions, "apply action set matches plan");
  assert.equal(cleanerByRef(applyCleaners, HEALTHY_REF).summary, "healthy:apply");

  for (const path of paths.deletedWorktrees) {
    assert.equal(existsSync(path), false, `expected removed worktree ${path}`);
  }
  for (const path of paths.retainedWorktrees) {
    assert.equal(existsSync(path), true, `expected retained worktree ${path}`);
  }
  for (const branch of paths.deletedBranches) {
    assert.equal(branchExists(project, branch, env), false, `expected deleted branch ${branch}`);
  }
  for (const branch of paths.retainedBranches) {
    assert.equal(branchExists(project, branch, env), true, `expected retained branch ${branch}`);
  }
  assert.equal(
    git(project, ["rev-parse", "HEAD"], env),
    baseCommit,
    "primary HEAD must be unchanged",
  );
  assert.equal(git(project, ["rev-parse", "refs/heads/main"], env), baseCommit, "main unchanged");

  assert.equal(existsSync(stateFile), true, "apply must persist lifecycle state");
  assert.equal(existsSync(lockFile), false, "apply must release the lifecycle lock");
  const state = JSON.parse(await readFile(stateFile, "utf8")) as JsonObject;
  assert.equal(state.lastOutcome, "explicit-gc-with-failures");
  assert.equal(state.failures, 4, "four isolated cleaner failures recorded");
  const stateCleaners = state.cleaners as Record<string, { readonly outcome?: string }>;
  assert.equal(stateCleaners[FLOWS_REF]?.outcome, "ok");
  assert.equal(stateCleaners[TIMEOUT_REF]?.outcome, "timed-out");
  assert.equal(stateCleaners[CRASH_REF]?.outcome, "runtime-error");
  assert.equal(stateCleaners[INVALID_REF]?.outcome, "invalid-report");
  assert.equal(stateCleaners[MISSING_REF]?.outcome, "resolution-error");
  assert.equal(stateCleaners[HEALTHY_REF]?.outcome, "ok");

  const osTmpEntries = await readdir(join(tempRoot, "os-tmp"));
  assert.deepEqual(
    osTmpEntries.filter((name) => name.startsWith("trailstep-storage-cleaner-")),
    [],
    "cleaner child temp directories must be removed",
  );

  // Second apply is idempotent: no actions and no filesystem/git mutations.
  const beforeSecondApplyGit = gitSnapshot(project, env);
  const applyAgain = runCliJson(project, env, ["storage", "gc", "--json"]);
  const applyAgainCleaners = cleanersOf(applyAgain, "apply-again");
  assert.deepEqual(cleanerByRef(applyAgainCleaners, FLOWS_REF).actions, []);
  assert.deepEqual(
    gitSnapshot(project, env),
    beforeSecondApplyGit,
    "second apply must not mutate worktrees or branches",
  );
  for (const path of paths.retainedWorktrees) {
    assert.equal(existsSync(path), true, `expected retained worktree ${path} after repeat`);
  }
  for (const branch of paths.retainedBranches) {
    assert.equal(branchExists(project, branch, env), true, `expected retained branch ${branch}`);
  }
  assert.deepEqual(
    applyAgainCleaners.map((cleaner) => cleaner.outcome),
    ["ok", "timed-out", "runtime-error", "invalid-report", "resolution-error", "ok"],
  );
}

async function main(): Promise<void> {
  requireBuild([cliEntry, flowsDist]);
  const configuredTmp = readEnv("TRAILSTEP_TMP_DIR")?.trim();
  const parent =
    configuredTmp !== undefined && configuredTmp.length > 0 ? resolve(configuredTmp) : tmpdir();
  await mkdir(parent, { recursive: true });
  let tempRoot: string | undefined;
  let primaryError: unknown;
  try {
    tempRoot = await mkdtemp(join(parent, "trailstep-storage-cleaners-"));
    await runValidation(tempRoot);
  } catch (error) {
    primaryError = error;
  } finally {
    if (tempRoot !== undefined) {
      try {
        await rm(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
        if (existsSync(tempRoot)) {
          const cleanupError = new Error(`fixture cleanup left ${tempRoot} behind`);
          if (primaryError === undefined) {
            primaryError = cleanupError;
          } else {
            console.error(`[validate:storage-cleaners] cleanup error: ${cleanupError.message}`);
          }
        }
      } catch (error) {
        if (primaryError === undefined) {
          primaryError = error;
        } else {
          console.error(`[validate:storage-cleaners] cleanup error: ${messageOf(error)}`);
        }
      }
    }
  }
  if (primaryError !== undefined) {
    throw primaryError;
  }
  console.log("[validate:storage-cleaners] built CLI storage cleaner live validation passed");
}

await main();
