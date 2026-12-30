import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TRAILSTEP_GITIGNORE_BODY } from "@trailstep/core";

const createdRoots: string[] = [];
let exitHookInstalled = false;

/** Options for turning an existing directory into a disposable test git repo. */
export interface InitGitRepoOptions {
  /** Passed to `git init --initial-branch <name>` when set. */
  readonly initialBranch?: string;
  /** Write the canonical `.trailstep/.gitignore`; defaults to true. */
  readonly gitignore?: boolean;
  /** README content to write, or false to leave the README untouched; defaults to "# test repo\n". */
  readonly readme?: string | false;
  /** Commit message; defaults to "initial commit". */
  readonly commitMessage?: string;
}

/**
 * Create a disposable sandbox project directory under the OS tmpdir.
 * Directories are removed automatically when the Vitest test file finishes or
 * the test process exits, or earlier via `cleanupTmpProjects()`.
 */
export function tmpProject(prefix = "trailstep-project-"): string {
  return tmpDir(prefix);
}

/**
 * Create a disposable directory under the OS tmpdir. Directories are removed
 * automatically when the Vitest test file finishes or the test process exits,
 * or earlier via `cleanupTmpProjects()`.
 */
export function tmpDir(prefix = "trailstep-test-"): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  createdRoots.push(root);
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once("exit", () => {
      removeRegisteredRoots();
    });
  }
  return root;
}

/**
 * Run `run` with temporary environment overrides, restoring every touched key
 * (including absent keys) after it settles. Async work is awaited before the
 * environment is restored.
 */
export function withEnv<T>(
  overrides: Readonly<Record<string, string | undefined>>,
  run: () => T,
): T {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(overrides)) {
    saved.set(key, process.env[key]);
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  const restore = (): void => {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  };

  let result: T;
  try {
    result = run();
  } catch (error) {
    restore();
    throw error;
  }
  if (isPromiseLike(result)) {
    return Promise.resolve(result).then(
      (value) => {
        restore();
        return value;
      },
      (error: unknown) => {
        restore();
        throw error;
      },
    ) as T;
  }
  restore();
  return result;
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as { readonly then?: unknown }).then === "function"
  );
}

/**
 * Turn an existing directory into a fresh git repo with user config, the
 * canonical `.trailstep/.gitignore`, an optional README, and a clean initial
 * commit. Returns the directory so callers can chain it.
 */
export function initGitRepoInto(root: string, options: InitGitRepoOptions = {}): string {
  git(
    root,
    options.initialBranch === undefined
      ? ["init"]
      : ["init", "--initial-branch", options.initialBranch],
  );
  git(root, ["config", "user.email", "trailstep@example.test"]);
  git(root, ["config", "user.name", "TrailStep Test"]);
  if (options.gitignore !== false) {
    mkdirSync(join(root, ".trailstep"), { recursive: true });
    writeFileSync(join(root, ".trailstep", ".gitignore"), TRAILSTEP_GITIGNORE_BODY, "utf8");
  }
  if (options.readme !== false) {
    writeFileSync(join(root, "README.md"), options.readme ?? "# test repo\n", "utf8");
  }
  git(root, ["add", "-A"]);
  git(root, ["commit", "-m", options.commitMessage ?? "initial commit"]);
  return root;
}

/**
 * Create a disposable git sandbox: a fresh repo with user config, a
 * `.trailstep/.gitignore` that keeps run artifacts out of the worktree, and a
 * clean `initial commit`, so workflow preflight checks pass immediately.
 */
export function tmpGitRepo(prefix = "trailstep-repo-"): string {
  return initGitRepoInto(tmpProject(prefix));
}

/** Remove every sandbox directory created so far by `tmpDir`/`tmpProject`/`tmpGitRepo`. */
export function cleanupTmpProjects(): void {
  removeRegisteredRoots();
}

function git(cwd: string, args: readonly string[]): void {
  execFileSync("git", [...args], { cwd, stdio: "pipe" });
}

function removeRegisteredRoots(): void {
  for (const root of createdRoots.splice(0)) {
    if (!existsSync(root)) {
      continue;
    }
    try {
      rmSync(root, { recursive: true, force: true });
    } catch {
      // Best effort: another handle may still own the directory at exit.
    }
  }
}

interface VitestCleanupHooks {
  readonly afterAll: (run: () => void) => void;
}

/**
 * Vitest terminates (or discards) workers without running Node `exit` hooks,
 * so `process.once("exit")` alone leaks temp dirs under the test runner.
 * Register the cleanup as a per-file `afterAll` hook instead; the variable
 * specifier keeps the published package independent of Vitest in non-test use.
 */
async function registerVitestCleanup(cleanup: () => void): Promise<void> {
  if (!process.env.VITEST) {
    return;
  }
  const vitestModule = "vitest";
  const { afterAll } = (await import(vitestModule)) as VitestCleanupHooks;
  afterAll(cleanup);
}

await registerVitestCleanup(cleanupTmpProjects);
