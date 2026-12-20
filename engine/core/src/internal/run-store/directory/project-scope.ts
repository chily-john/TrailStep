/**
 * One project/runs-root scope resolver for every TrailStep surface.
 *
 * Root discovery used to live only in the CLI (`project/root/root.ts`), so
 * read/control commands, MCP tools and the dashboard each anchored on their
 * invocation directory instead. This module is the single implementation:
 * given an invocation directory and environment it resolves the project root
 * and the runs root under it, with the same walk order every surface uses.
 *
 * The filesystem probe is injectable so the walk can be tested without
 * touching disk.
 */
import { stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { TRAILSTEP_DIR_NAME } from "../artifacts/artifacts.js";
import { TRAILSTEP_RUNS_ROOT_ENV } from "./run-directory.js";

/** Environment variable that overrides the project root. */
export const TRAILSTEP_PROJECT_ROOT_ENV = "TRAILSTEP_PROJECT_ROOT";

export interface ResolveProjectScopeOptions {
  /** Starting (invocation) directory. */
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Test seam for filesystem probes. */
  readonly exists?: (path: string) => Promise<boolean>;
}

/** Where the resolved runs root came from: the environment override or the project default. */
export type ProjectScopeRunsRootSource = "default" | "env";

export interface ProjectScope {
  /** Absolute invocation directory the caller started in. */
  readonly invocationCwd: string;
  /** Absolute project root that owns config, the registry and run artifacts. */
  readonly projectRoot: string;
  /** Absolute runs root for the project. */
  readonly runsRoot: string;
  /** Whether `runsRoot` came from `TRAILSTEP_RUNS_ROOT` or the `<projectRoot>/.trailstep/runs` default. */
  readonly runsRootSource: ProjectScopeRunsRootSource;
}

/**
 * Resolve the project root and runs root for an invocation.
 *
 * Project root order:
 * 1. `TRAILSTEP_PROJECT_ROOT` when set (absolute, or resolved against `cwd`).
 * 2. `cwd` itself when it already holds a `.trailstep` directory.
 * 3. The nearest ancestor containing `.git`.
 * 4. The nearest ancestor containing a `package.json` that is not inside `node_modules`.
 * 5. `cwd` itself.
 *
 * `TRAILSTEP_RUNS_ROOT` is resolved against the resolved project root, so a
 * relative override means the same run tree from every nested directory.
 */
export async function resolveProjectScope(
  options: ResolveProjectScopeOptions,
): Promise<ProjectScope> {
  const invocationCwd = resolve(options.cwd);
  const env = options.env ?? {};
  const exists = options.exists ?? defaultExists;
  const projectRoot = await resolveProjectRoot(invocationCwd, env, exists);
  const configuredRunsRoot = env[TRAILSTEP_RUNS_ROOT_ENV]?.trim();
  if (configuredRunsRoot) {
    return {
      invocationCwd,
      projectRoot,
      runsRoot: resolve(projectRoot, configuredRunsRoot),
      runsRootSource: "env",
    };
  }

  return {
    invocationCwd,
    projectRoot,
    runsRoot: join(projectRoot, TRAILSTEP_DIR_NAME, "runs"),
    runsRootSource: "default",
  };
}

async function resolveProjectRoot(
  start: string,
  env: Readonly<Record<string, string | undefined>>,
  exists: (path: string) => Promise<boolean>,
): Promise<string> {
  const override = env[TRAILSTEP_PROJECT_ROOT_ENV];
  if (typeof override === "string" && override.trim().length > 0) {
    return resolve(start, override.trim());
  }

  if (await exists(join(start, TRAILSTEP_DIR_NAME))) {
    return start;
  }

  const gitRoot = await findAncestor(start, (dir) => exists(join(dir, ".git")));
  if (gitRoot !== undefined) {
    return gitRoot;
  }

  const packageRoot = await findAncestor(start, async (dir) => {
    if (dir.split(/[\\/]/u).includes("node_modules")) {
      return false;
    }
    return exists(join(dir, "package.json"));
  });
  if (packageRoot !== undefined) {
    return packageRoot;
  }

  return start;
}

async function findAncestor(
  start: string,
  predicate: (dir: string) => Promise<boolean>,
): Promise<string | undefined> {
  let current = start;
  for (;;) {
    if (await predicate(current)) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}

async function defaultExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}
