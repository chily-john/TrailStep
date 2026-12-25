import { homedir } from "node:os";
import { join } from "node:path";

import { CliUsageError } from "../../command-contract/command-contract.js";
import type { TrailStepScope } from "../../workflow-vocabulary/workflow-vocabulary.js";

/**
 * The one vocabulary and path layout for TrailStep's three config scopes.
 *
 * `local` and `project` share the project root and package install root;
 * `global` lives under the resolved user home. Every caller that needs a config
 * path, package root/manifest, skill target or scope root reads it from here so
 * the scope rules never drift between commands.
 */

export type TrailStepSkillInstallTarget = "project" | "user";
export type ScopePackageSaveType = "dependencies" | "devDependencies";

export interface ScopeLocation {
  readonly projectRoot: string;
  readonly homeDir?: string;
}

export interface ScopeLayout {
  readonly scope: TrailStepScope;
  readonly configDirectory: string;
  readonly configPath: string;
  readonly packageInstallRoot: string;
  readonly packageManifestPath: string;
  readonly packageSaveType: ScopePackageSaveType;
  readonly skillInstallTarget: TrailStepSkillInstallTarget;
  /** Scope root base for MCP/pi config and target-vs-home base resolution. */
  readonly scopeRoot: string;
}

/** Lowest precedence first: the order merged into the effective config. */
export const SCOPES_BY_PRECEDENCE: readonly TrailStepScope[] = ["global", "project", "local"];

/** Highest precedence first: referrer scans, listings and preferred candidate order. */
export const SCOPES_FOR_SCAN: readonly TrailStepScope[] = ["local", "project", "global"];

/** Interactive prompt and namespace-preset choices. */
export const SCOPE_CHOICES: readonly TrailStepScope[] = ["local", "project", "global"];

/**
 * Default scope for headless (`--yes`) commands: `local`.
 *
 * One answer for every non-interactive setup path so an automated invocation
 * never silently writes the team-shared `project` config.
 */
export const DEFAULT_HEADLESS_SCOPE: TrailStepScope = "local";

/** Explicit source-report order used by the agent explain view. */
export const SCOPE_SOURCE_REPORT_ORDER: readonly TrailStepScope[] = ["project", "local", "global"];

/** Scopes whose workflow registrations merge into the project registry. */
export const PROJECT_REGISTRY_SCOPES: readonly TrailStepScope[] = ["local", "project"];

/** Scopes whose workflow registrations live in the user-home registry. */
export const GLOBAL_REGISTRY_SCOPES: readonly TrailStepScope[] = ["global"];

/** Project/local registration collision check order (existing project-first behavior). */
export const PROJECT_REGISTRATION_CHECK_SCOPES: readonly TrailStepScope[] = ["project", "local"];

/** The single ambient-home fallback for CLI scope paths. */
export function scopeHomeDir(location: { readonly homeDir?: string } = {}): string {
  return location.homeDir ?? homedir();
}

export function isTrailStepScope(value: string): value is TrailStepScope {
  return value === "local" || value === "project" || value === "global";
}

export function parseTrailStepScope(
  value: string,
  options: { readonly commandLabel: string },
): TrailStepScope {
  if (isTrailStepScope(value)) {
    return value;
  }
  throw new CliUsageError(
    `${options.commandLabel} requires --scope local, --scope project, or --scope global.`,
  );
}

export function parseOptionalTrailStepScope(
  value: string | undefined,
  options: { readonly commandLabel: string },
): TrailStepScope | undefined {
  return value === undefined ? undefined : parseTrailStepScope(value, options);
}

export function trailStepSkillInstallTargetForScope(
  scope: TrailStepScope,
): TrailStepSkillInstallTarget {
  return scope === "global" ? "user" : "project";
}

export function scopeLayout(scope: TrailStepScope, location: ScopeLocation): ScopeLayout {
  const homeDir = scopeHomeDir(location);
  const isGlobal = scope === "global";
  const projectTrailstepDir = join(location.projectRoot, ".trailstep");
  const globalTrailstepDir = join(homeDir, ".trailstep");
  const packageInstallRoot = isGlobal ? join(globalTrailstepDir, "packages") : location.projectRoot;

  return {
    scope,
    configDirectory: isGlobal ? globalTrailstepDir : projectTrailstepDir,
    configPath: join(
      isGlobal ? globalTrailstepDir : projectTrailstepDir,
      scope === "local" ? "config-local.json" : "config.json",
    ),
    packageInstallRoot,
    packageManifestPath: join(packageInstallRoot, "package.json"),
    packageSaveType: isGlobal ? "dependencies" : "devDependencies",
    skillInstallTarget: trailStepSkillInstallTargetForScope(scope),
    scopeRoot: isGlobal ? homeDir : location.projectRoot,
  };
}
