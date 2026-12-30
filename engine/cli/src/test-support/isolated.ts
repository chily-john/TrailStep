import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const createdDirs: string[] = [];
let exitHookInstalled = false;

/**
 * Create a disposable directory under the OS tmpdir. Directories are removed
 * automatically when the Vitest test file finishes or the test process exits,
 * or earlier via `cleanupTmpDirs()`.
 */
export function tmpDir(prefix = "trailstep-cli-test-"): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  createdDirs.push(root);
  if (!exitHookInstalled) {
    exitHookInstalled = true;
    process.once("exit", () => {
      cleanupTmpDirs();
    });
  }
  return root;
}

/**
 * Create a disposable project sandbox under the OS tmpdir with the CLI's
 * workspace `@trailstep` packages reachable through `node_modules`, matching
 * the module resolution tests previously got from living inside the repo.
 */
export function tmpProject(prefix = "trailstep-cli-project-"): string {
  const root = tmpDir(prefix);
  const workspaceScope = join(import.meta.dirname, "..", "..", "node_modules", "@trailstep");
  if (!existsSync(workspaceScope)) {
    return root;
  }
  const scope = join(root, "node_modules", "@trailstep");
  mkdirSync(scope, { recursive: true });
  for (const packageName of ["core", "mcp"] as const) {
    const target = join(workspaceScope, packageName);
    if (!existsSync(target)) {
      continue;
    }
    symlinkSync(
      target,
      join(scope, packageName),
      process.platform === "win32" ? "junction" : "dir",
    );
  }
  return root;
}

/** Remove every directory created so far by `tmpDir`. */
export function cleanupTmpDirs(): void {
  for (const root of createdDirs.splice(0)) {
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

/**
 * Run `run` with temporary environment overrides, restoring every touched key
 * (including absent keys) after it settles. Async work is awaited before the
 * environment is restored.
 *
 * Intentional per-package copy: CLI test-support must not add a dependency on
 * `@trailstep/trailtest` (kept out of the CLI package graph). Behavior is
 * pinned by test/isolated.test.ts and the repo test-hygiene guard.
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

interface VitestCleanupHooks {
  readonly afterAll: (run: () => void) => void;
}

async function registerVitestCleanup(cleanup: () => void): Promise<void> {
  if (!process.env.VITEST) {
    return;
  }
  const vitestModule = "vitest";
  const { afterAll } = (await import(vitestModule)) as VitestCleanupHooks;
  afterAll(cleanup);
}

await registerVitestCleanup(cleanupTmpDirs);
