import { join } from "node:path";

/**
 * Shared `.trailstep/` project layout. Every consumer (config, runtime,
 * lifecycle cleanup and CLI) derives paths from this one module instead of
 * restating directory names.
 */

/** Name of the per-project TrailStep state directory (e.g. `<cwd>/.trailstep`). */
export const TRAILSTEP_DIR_NAME = ".trailstep";

/** Reserved runs-root child that holds archived run payloads and manifests. */
export const RUNS_ARCHIVE_DIR_NAME = ".archive";

/** Reserved runs-root child that holds run creations in flight. */
export const TRAILSTEP_RUNS_DIR_NAME = "runs";

export const TRAILSTEP_TMP_DIR_NAME = "tmp";
export const TRAILSTEP_TMP_ARCHIVE_DIR_NAME = ".archive";
export const TRAILSTEP_TMP_RECLAIMED_DIR_NAME = "reclaimed";
export const TRAILSTEP_MCP_DIR_NAME = "mcp";
export const TRAILSTEP_MCP_CURSOR_DIR_NAME = ".cursor";
export const TRAILSTEP_SESSIONS_DIR_NAME = "sessions";
export const TRAILSTEP_WORKTREES_DIR_NAME = "worktrees";
export const TRAILSTEP_CONFIG_FILE_NAME = "config.json";
export const TRAILSTEP_LOCAL_CONFIG_FILE_NAME = "config-local.json";
export const TRAILSTEP_GITIGNORE_FILE_NAME = ".gitignore";
export const TRAILSTEP_STORAGE_LIFECYCLE_STATE_FILE_NAME = ".storage-lifecycle.json";
export const TRAILSTEP_STORAGE_LIFECYCLE_LOCK_FILE_NAME = ".storage-lifecycle.lock";
/** Reserved environment variable exposing a run's scratch directory to agents. */
export const TRAILSTEP_TMP_DIR_ENV = "TRAILSTEP_TMP_DIR";
export const AGENT_SESSION_RECORD_FILE_NAME = "session.json";
export const AGENT_SESSION_LAUNCH_PROMPT_FILE_NAME = "launch-prompt.md";

/**
 * Top-level entries under `.trailstep/` that TrailStep owns or recognizes.
 * Anything else is a stray entry eligible for the reclaim sweep.
 */
export const TRAILSTEP_REGISTERED_TOP_LEVEL_ENTRIES = [
  TRAILSTEP_GITIGNORE_FILE_NAME,
  TRAILSTEP_CONFIG_FILE_NAME,
  TRAILSTEP_LOCAL_CONFIG_FILE_NAME,
  TRAILSTEP_RUNS_DIR_NAME,
  TRAILSTEP_TMP_DIR_NAME,
  TRAILSTEP_SESSIONS_DIR_NAME,
  TRAILSTEP_WORKTREES_DIR_NAME,
  TRAILSTEP_MCP_DIR_NAME,
  TRAILSTEP_STORAGE_LIFECYCLE_STATE_FILE_NAME,
  TRAILSTEP_STORAGE_LIFECYCLE_LOCK_FILE_NAME,
] as const;

export function isTrailstepRegisteredTopLevelEntry(name: string): boolean {
  return (TRAILSTEP_REGISTERED_TOP_LEVEL_ENTRIES as readonly string[]).includes(name);
}

export function trailstepRootPath(projectRoot: string): string {
  return join(projectRoot, TRAILSTEP_DIR_NAME);
}

export function trailstepRunsRootPath(projectRoot: string): string {
  return join(trailstepRootPath(projectRoot), TRAILSTEP_RUNS_DIR_NAME);
}

export function trailstepTmpDir(projectRoot: string): string {
  return join(trailstepRootPath(projectRoot), TRAILSTEP_TMP_DIR_NAME);
}

export function trailstepRunTmpDir(projectRoot: string, runId: string): string {
  return join(trailstepTmpDir(projectRoot), runId);
}

export function trailstepTmpArchiveDir(projectRoot: string): string {
  return join(trailstepTmpDir(projectRoot), TRAILSTEP_TMP_ARCHIVE_DIR_NAME);
}

export function trailstepTmpReclaimedDir(projectRoot: string): string {
  return join(trailstepTmpDir(projectRoot), TRAILSTEP_TMP_RECLAIMED_DIR_NAME);
}

export function trailstepMcpDir(projectRoot: string): string {
  return join(trailstepRootPath(projectRoot), TRAILSTEP_MCP_DIR_NAME);
}

export function trailstepMcpCursorDir(projectRoot: string): string {
  return join(trailstepMcpDir(projectRoot), TRAILSTEP_MCP_CURSOR_DIR_NAME);
}

export function trailstepSessionsDir(projectRoot: string): string {
  return join(trailstepRootPath(projectRoot), TRAILSTEP_SESSIONS_DIR_NAME);
}

export function trailstepSessionDir(projectRoot: string, sessionId: string): string {
  return join(trailstepSessionsDir(projectRoot), sessionId);
}

export function trailstepSessionRecordPath(projectRoot: string, sessionId: string): string {
  return join(trailstepSessionDir(projectRoot, sessionId), AGENT_SESSION_RECORD_FILE_NAME);
}

export function trailstepSessionLaunchPromptPath(projectRoot: string, sessionId: string): string {
  return join(trailstepSessionDir(projectRoot, sessionId), AGENT_SESSION_LAUNCH_PROMPT_FILE_NAME);
}

export function trailstepStorageLifecycleStatePath(projectRoot: string): string {
  return join(trailstepRootPath(projectRoot), TRAILSTEP_STORAGE_LIFECYCLE_STATE_FILE_NAME);
}

export function trailstepStorageLifecycleLockPath(projectRoot: string): string {
  return join(trailstepRootPath(projectRoot), TRAILSTEP_STORAGE_LIFECYCLE_LOCK_FILE_NAME);
}

/**
 * Enforces the reserved TRAILSTEP_TMP_DIR child environment value after any
 * provider/inherited environment merge. Undefined entries are dropped; when
 * no tmpDir is supplied the merged env is returned unchanged (or undefined
 * when no env input was supplied).
 */
export function withTrailstepTmpDirEnv(
  env: Readonly<Record<string, string | undefined>> | undefined,
  tmpDir: string | undefined,
): Record<string, string> | undefined {
  if (tmpDir === undefined && env === undefined) {
    return undefined;
  }
  const defined: Record<string, string> = {};
  for (const [key, value] of Object.entries(env ?? {})) {
    if (value !== undefined) {
      defined[key] = value;
    }
  }
  if (tmpDir === undefined) {
    return defined;
  }
  return { ...defined, [TRAILSTEP_TMP_DIR_ENV]: tmpDir };
}

/** The one normative prompt line telling agents where ephemeral files belong. */
export function trailstepScratchInstruction(tmpDir: string): string {
  return `Write ephemeral/scratch files only under \`${tmpDir}\` (\`${TRAILSTEP_TMP_DIR_ENV}\`); do not write scratch files in the repository or other \`.trailstep\` directories.`;
}

/** Prepends the normative scratch instruction when a prompt does not already carry it. */
export function withTrailstepScratchInstruction(
  prompt: string,
  tmpDir: string | undefined,
): string {
  if (tmpDir === undefined) {
    return prompt;
  }
  const line = trailstepScratchInstruction(tmpDir);
  return prompt.includes(line) ? prompt : `${line}\n\n${prompt}`;
}
