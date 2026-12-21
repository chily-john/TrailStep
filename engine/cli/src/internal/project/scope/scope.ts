import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { join } from "node:path";

import {
  isPathLike,
  type ProjectScope,
  type ResolvedRunDirectory,
  type RunIdentifierAccess,
  resolveProjectScope,
  resolveRunDirectory as resolveRunDirectoryCore,
} from "@trailstep/core";

import type { CliCommandContext } from "../../command-contract/command-contract.js";
import { CliCommandError } from "../../command-contract/command-contract.js";
import type { ConfigScopeLocation } from "../config/config.js";

type ProjectScopeContext = Pick<CliCommandContext, "cwd" | "env">;
type ProjectScopeLocationContext = Pick<CliCommandContext, "cwd" | "env" | "homeDir">;

const scopeByContext = new WeakMap<object, Promise<ProjectScope>>();

/**
 * Resolve (and memoize) the project scope for one CLI invocation.
 *
 * The context object is the memoization key, so every command in one
 * invocation resolves the same root and walks the filesystem at most once.
 */
export function projectScope(context: ProjectScopeContext): Promise<ProjectScope> {
  const cached = scopeByContext.get(context);
  if (cached !== undefined) {
    return cached;
  }

  const pending = resolveProjectScope({ cwd: context.cwd, env: context.env });
  scopeByContext.set(context, pending);
  return pending;
}

/**
 * Build the one config-scope location for one CLI invocation.
 *
 * Every scope-aware command reads/writes config through this location, so the
 * project root is resolved once and callers never assemble it from `context.cwd`.
 */
export async function projectScopeLocation(
  context: ProjectScopeLocationContext,
): Promise<ConfigScopeLocation> {
  const scope = await projectScope(context);
  return {
    projectRoot: scope.projectRoot,
    ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
  };
}

/**
 * Resolve a run directory against the invocation's project scope.
 *
 * Keeps the CLI's archived-run hint (turning an archived run into the
 * `trailstep storage restore <run>` usage hint) and maps the core `missing`
 * kind to a usage error so a typo in a run id is never reported as success.
 */
export async function runDirectoryFor(
  runNameOrRunDir: string,
  context: ProjectScopeContext,
  options: { readonly access?: RunIdentifierAccess } = {},
): Promise<ResolvedRunDirectory> {
  const scope = await projectScope(context);
  const resolved = await resolveRunDirectoryCore(
    runNameOrRunDir,
    { projectRoot: scope.projectRoot, env: context.env },
    {
      onRunNotFound: async ({ runNameOrRunDir: missingRun, runsRoot }) => {
        if (isPathLike(missingRun)) {
          return;
        }
        if (await hasArchivedRunManifest(runsRoot, missingRun)) {
          throw new CliCommandError(
            "run_not_found",
            `Run ${missingRun} is archived. Restore it with:\n  trailstep storage restore ${missingRun}`,
          );
        }
      },
      ...options,
    },
  );

  if (resolved.kind === "missing") {
    throw new CliCommandError(
      "run_not_found",
      `Run not found or unreadable: ${runNameOrRunDir} (${join(resolved.runDir, "events.jsonl")})`,
    );
  }

  return resolved;
}

async function hasArchivedRunManifest(runsRoot: string, runId: string): Promise<boolean> {
  try {
    await access(join(runsRoot, ".archive", `${runId}.manifest.json`), constants.F_OK);
    return true;
  } catch {
    return false;
  }
}
