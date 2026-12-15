/**
 * Shared run-artifact directory helpers.
 *
 * These are the single implementation of "where does a run live" for every
 * TrailStep surface (CLI, MCP). They used to be duplicated in
 * `packages/cli/src/internals/runs-root.ts`,
 * `packages/cli/src/internals/commands/wait-run-helpers.ts` and
 * `packages/mcp/src/tools/run-wait-files.ts`; the MCP package cannot import
 * from the CLI package (the CLI already depends on the MCP package), so the
 * shared primitives live here in core.
 *
 * CLI-specific concerns (archived-run awareness and the `storage restore`
 * hint) stay in the CLI wrapper and hook into the resolution through
 * `ResolveRunDirectoryOptions.onRunNotFound`.
 */
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type Event, readRunEvents, TRAILSTEP_DIR_NAME } from "../artifacts/artifacts.js";
import { isPathLike, type RunIdentifierAccess, validateRunIdentifier } from "../run-identifier.js";

export { isPathLike } from "../run-identifier.js";

/** Environment variable that overrides the runs root. */
export const TRAILSTEP_RUNS_ROOT_ENV = "TRAILSTEP_RUNS_ROOT";

export interface RunDirectoryContext {
  /** Project root the runs root is resolved against (never the invocation cwd). */
  readonly projectRoot: string;
  /** Environment used for the `TRAILSTEP_RUNS_ROOT` override. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/**
 * How a resolved run directory was matched:
 * - `found`: an events file exists at the resolved run directory;
 * - `candidate`: no events file exists, but the resolved directory itself exists;
 * - `missing`: neither the events file nor the candidate directory exists.
 */
export type ResolvedRunDirectoryKind = "found" | "candidate" | "missing";

export interface ResolvedRunDirectory {
  /** How the directory matched. */
  readonly kind: ResolvedRunDirectoryKind;
  /** Absolute path of the run directory. */
  readonly runDir: string;
  /** The name (or path) the caller asked for. */
  readonly displayName: string;
}

export interface RunNotFoundContext {
  /** The run name (or path) the caller asked for. */
  readonly runNameOrRunDir: string;
  /** Resolved runs root the named candidate was looked up in. */
  readonly runsRoot: string;
  /** Candidate directory the run would live in. */
  readonly runDir: string;
}

export interface ResolveRunDirectoryOptions {
  /**
   * Called when no run directory with an events file was found, before the
   * resolution falls back to the direct path candidate. Implementations may
   * throw to abort the resolution (the CLI does that for archived runs).
   */
  readonly onRunNotFound?: (context: RunNotFoundContext) => void | Promise<void>;
  /**
   * `mutate` (default) routes through the canonical validator's mutating
   * checks. `inspect` is the explicit read-only exception: it permits a path
   * inside a reserved directory (for example an archived run) but never
   * permits a write.
   */
  readonly access?: RunIdentifierAccess;
}

/** The configured runs root (resolved against the project root), or undefined. */
export function resolveConfiguredRunsRoot(context: RunDirectoryContext): string | undefined {
  const configured = context.env?.[TRAILSTEP_RUNS_ROOT_ENV]?.trim();
  if (!configured) {
    return undefined;
  }

  return resolve(context.projectRoot, configured);
}

/**
 * Runs root for a project. `projectRoot` is expected to be the PROJECT ROOT, not the
 * invocation directory — callers resolve it with `resolveProjectScope`.
 *
 * Core deliberately does not walk the filesystem here: this is called on hot paths such as run
 * lookups, and core must stay usable as a library.
 */
export function resolveRunsRoot(context: RunDirectoryContext): string {
  return (
    resolveConfiguredRunsRoot(context) ?? join(context.projectRoot, TRAILSTEP_DIR_NAME, "runs")
  );
}

/** Whether a run directory carries an `events.jsonl` artifact. */
export async function hasEventsFile(runDir: string): Promise<boolean> {
  try {
    await access(join(runDir, "events.jsonl"), constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve a run name (under the runs root) or a run directory path.
 *
 * Both forms go through {@link validateRunIdentifier} before any filesystem
 * lookup. Direct path candidates win when they carry an events file, then the
 * named candidate under the runs root. Archived-run awareness is a CLI concern
 * and is injected through `options.onRunNotFound`.
 */
export async function resolveRunDirectory(
  runNameOrRunDir: string,
  context: RunDirectoryContext,
  options: ResolveRunDirectoryOptions = {},
): Promise<ResolvedRunDirectory> {
  const runsRoot = resolveRunsRoot(context);
  const access = options.access ?? "mutate";
  const pathLike = isPathLike(runNameOrRunDir);
  const validated = await validateRunIdentifier(runNameOrRunDir, {
    cwd: context.projectRoot,
    runsRoot,
    access,
  });

  const directCandidate = pathLike ? validated.runDir : undefined;
  if (directCandidate !== undefined && (await hasEventsFile(directCandidate))) {
    return { kind: "found", runDir: directCandidate, displayName: runNameOrRunDir };
  }

  // Preserve the historical fallback that also checks the path under the runs
  // root. Validate that candidate too, so a path-like input can never reach
  // infrastructure through the fallback.
  const namedCandidate = pathLike ? join(runsRoot, runNameOrRunDir) : validated.runDir;
  if (pathLike && namedCandidate !== directCandidate) {
    await validateRunIdentifier(namedCandidate, {
      cwd: context.projectRoot,
      runsRoot,
      access,
    });
  }
  if (await hasEventsFile(namedCandidate)) {
    return { kind: "found", runDir: namedCandidate, displayName: runNameOrRunDir };
  }

  if (options.onRunNotFound !== undefined) {
    await options.onRunNotFound({
      runNameOrRunDir,
      runsRoot,
      runDir: directCandidate ?? namedCandidate,
    });
  }

  const candidate = directCandidate ?? namedCandidate;
  return {
    kind: (await isExistingDirectory(candidate)) ? "candidate" : "missing",
    runDir: candidate,
    displayName: runNameOrRunDir,
  };
}

async function isExistingDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Read the event stream of a run directory. */
export async function readEventsForRun(runDir: string): Promise<readonly Event[]> {
  return await readRunEvents(runDir);
}
