/**
 * Single spawn-and-forward seam for MCP wrapper tools that invoke the
 * `@trailstep/cli` machine `--json` contract.
 *
 * The wrapper resolves the CLI entry, stages large payloads to private temp
 * files where needed, spawns the CLI without a shell, captures stdout/stderr/
 * exit, and maps the shared CLI envelope (`bare JSON` on exit 0, single
 * `{error:{code,message,details}}` on stderr on failure).
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { type ErrorEnvelope, errorEnvelope, ToolReportError } from "./tool_result.js";

export interface SpawnCliRequest {
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly cliEntry?: string;
  /** Home directory override for the spawned CLI's global discovery. */
  readonly homeDir?: string;
}

/**
 * Build the child environment once: process.env is always the base, caller
 * overrides win, and an explicit homeDir redirects the CLI's global config
 * discovery via HOME/USERPROFILE.
 */
export function buildSpawnEnv(
  env?: Readonly<Record<string, string | undefined>>,
  homeDir?: string,
): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = {
    ...process.env,
    ...env,
  };
  if (homeDir !== undefined) {
    merged.HOME = homeDir;
    merged.USERPROFILE = homeDir;
  }
  return merged;
}

type SpawnCliOutcome =
  | { readonly ok: true; readonly payload: Record<string, unknown> }
  | { readonly ok: false; readonly failure: ErrorEnvelope };

/** Spawn the CLI and parse the shared machine JSON contract. */
async function spawnCliJson(request: SpawnCliRequest): Promise<SpawnCliOutcome> {
  const env = buildSpawnEnv(request.env, request.homeDir);
  const cliEntry = resolveCliEntry(env, {
    ...(request.cliEntry === undefined ? {} : { cliEntry: request.cliEntry }),
    allowWorkspaceLookup: true,
  });
  if (cliEntry === undefined) {
    return {
      ok: false,
      failure: errorEnvelope(
        "cli_entry_not_found",
        `Could not resolve the @trailstep/cli entry; set ${TRAILSTEP_CLI_ENTRY_ENV} to a built @trailstep/cli entry path.`,
      ),
    };
  }
  const resolvedEntry = resolve(cliEntry);
  if (!existsSync(resolvedEntry)) {
    return {
      ok: false,
      failure: errorEnvelope(
        "cli_entry_not_found",
        `CLI entry not found: ${resolvedEntry}. Set ${TRAILSTEP_CLI_ENTRY_ENV} to a built @trailstep/cli entry path.`,
      ),
    };
  }

  const outcome = await new Promise<
    | {
        readonly kind: "closed";
        readonly code: number | null;
        readonly stdout: string;
        readonly stderr: string;
      }
    | { readonly kind: "error"; readonly error: unknown }
  >((resolvePromise) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (
      value:
        | {
            readonly kind: "closed";
            readonly code: number | null;
            readonly stdout: string;
            readonly stderr: string;
          }
        | { readonly kind: "error"; readonly error: unknown },
    ): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolvePromise(value);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(process.execPath, [resolvedEntry, ...request.args], {
        cwd: request.cwd,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        shell: false,
        windowsHide: true,
      });
    } catch (error) {
      finish({ kind: "error", error });
      return;
    }
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => finish({ kind: "error", error }));
    child.on("close", (code) => finish({ kind: "closed", code, stdout, stderr }));
  });

  if (outcome.kind === "error") {
    const errno = nodeErrorCode(outcome.error);
    return {
      ok: false,
      failure: errorEnvelope(
        "spawn_failed",
        `Failed to spawn the TrailStep CLI: ${errorMessage(outcome.error)}`,
        errno === undefined ? {} : { errno },
      ),
    };
  }

  if (outcome.code === 0) {
    const raw = outcome.stdout.trim();
    if (raw.length === 0) {
      return {
        ok: false,
        failure: errorEnvelope(
          "invalid_cli_output",
          "The TrailStep CLI exited 0 without a JSON payload.",
        ),
      };
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        return {
          ok: false,
          failure: errorEnvelope(
            "invalid_cli_output",
            "The TrailStep CLI success payload was not a JSON object.",
          ),
        };
      }
      return { ok: true, payload: parsed as Record<string, unknown> };
    } catch (error) {
      return {
        ok: false,
        failure: errorEnvelope(
          "invalid_cli_output",
          `The TrailStep CLI success payload was not valid JSON: ${errorMessage(error)}`,
        ),
      };
    }
  }

  const parsedFailure = parseCliErrorEnvelope(outcome.stderr, outcome.code);
  return { ok: false, failure: parsedFailure };
}

function parseCliErrorEnvelope(stderr: string, exitCode: number | null): ErrorEnvelope {
  const raw = stderr.trim();
  if (raw.length > 0) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        !Array.isArray(parsed) &&
        typeof (parsed as { readonly error?: unknown }).error === "object" &&
        (parsed as { readonly error?: unknown }).error !== null
      ) {
        const error = (parsed as { readonly error: Record<string, unknown> }).error;
        if (typeof error.code === "string" && typeof error.message === "string") {
          return {
            error: {
              code: error.code,
              message: error.message,
              details:
                typeof error.details === "object" &&
                error.details !== null &&
                !Array.isArray(error.details)
                  ? (error.details as Record<string, unknown>)
                  : {},
            },
          };
        }
      }
    } catch {
      // Not a machine envelope; wrap the raw stderr below.
    }
  }
  const message =
    raw.length > 0
      ? (raw.split("\n")[0] ?? raw)
      : `TrailStep CLI exited with code ${exitCode ?? "unknown"}.`;
  return errorEnvelope("cli_failed", message, { exitCode: exitCode ?? null });
}

/** Spawn the CLI and throw the structured error envelope on failure. */
export async function runCliJson(request: SpawnCliRequest): Promise<Record<string, unknown>> {
  const outcome = await spawnCliJson(request);
  if (!outcome.ok) {
    throw new ToolReportError(outcome.failure);
  }
  return outcome.payload;
}

export interface StagedTempFile {
  readonly path: string;
  cleanup(): Promise<void>;
}

/** Stage JSON in a private 0700 directory / 0600 file outside the run dir. */
export async function stageTempJson(json: string, prefix: string): Promise<StagedTempFile> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  const filePath = join(directory, "input.json");
  try {
    await writeFile(filePath, json, { encoding: "utf8", mode: 0o600 });
  } catch (error) {
    await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return {
    path: filePath,
    cleanup: async () => {
      await rm(directory, { recursive: true, force: true }).catch(() => undefined);
    },
  };
}

export function nodeErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return undefined;
  }
  const code = (error as { readonly code?: unknown }).code;
  return typeof code === "string" && code !== "" ? code : undefined;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Single @trailstep/cli entry resolution for the MCP tools.
 *
 * The MCP package previously had two divergent `resolveCliEntry`
 * implementations: `run_workflow.ts` detected the CLI through `process.argv`
 * and `trst_resume.ts` walked up `node_modules`. They now share ONE module
 * with ONE `TRAILSTEP_CLI_ENTRY` handling and ONE resolution strategy:
 *
 * 1. an explicit CLI entry option,
 * 2. the `TRAILSTEP_CLI_ENTRY` environment override (used verbatim),
 * 3. the running process, when this process IS the trailstep CLI
 *    (`trailstep mcp` foreground server),
 * 4. a node_modules / workspace walk-up for the installed or workspace CLI.
 *
 * Callers that must not fall back to an implicit lookup (the `run_workflow`
 * tool, whose win32 PATH-fallback refusal depends on knowing whether the
 * entry was explicitly configured) pass `allowWorkspaceLookup: false`.
 */
/** Environment variable that points at the built @trailstep/cli entry. */
export const TRAILSTEP_CLI_ENTRY_ENV = "TRAILSTEP_CLI_ENTRY";

export interface ResolveCliEntryOptions {
  /** Explicit CLI entry path (highest precedence). */
  readonly cliEntry?: string;
  /**
   * Allow the node_modules / workspace walk-up lookup. Defaults to true;
   * `run_workflow` disables it so its PATH-fallback contract stays intact.
   */
  readonly allowWorkspaceLookup?: boolean;
}

/**
 * Resolve the @trailstep/cli entry, or undefined when none can be resolved.
 *
 * @param env Environment used for the `TRAILSTEP_CLI_ENTRY` override.
 * @param options Explicit entry and lookup policy.
 */
export function resolveCliEntry(
  env?: Readonly<Record<string, string | undefined>>,
  options: ResolveCliEntryOptions = {},
): string | undefined {
  const explicit = options.cliEntry?.trim();
  if (explicit) {
    return resolve(explicit);
  }

  const fromEnv = env?.[TRAILSTEP_CLI_ENTRY_ENV]?.trim();
  if (fromEnv) {
    return fromEnv;
  }

  const fromProcess = detectCliEntryFromProcess();
  if (fromProcess) {
    return fromProcess;
  }

  if (options.allowWorkspaceLookup === false) {
    return undefined;
  }

  return findCliEntryInWorkspace();
}

/** Detect the CLI entry when the running process IS the trailstep CLI. */
function detectCliEntryFromProcess(): string | undefined {
  const entry = process.argv[1];
  if (!entry) {
    return undefined;
  }
  const resolvedEntry = resolve(entry);
  if (basename(resolvedEntry) !== "index.js" || !existsSync(resolvedEntry)) {
    return undefined;
  }
  try {
    // The built CLI entry lives at `<package>/dist/index.js`, so its manifest
    // is one directory above the entry (the build never emits dist/package.json).
    const packageJsonPath = join(dirname(resolvedEntry), "..", "package.json");
    const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8")) as { name?: unknown };
    return packageJson.name === "@trailstep/cli" ? resolvedEntry : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Walk up from this module looking for the installed (node_modules) or
 * workspace (@trailstep/cli) CLI build. Covers the pnpm workspace layout
 * (engine/cli/dist) and node_modules installs.
 */
function findCliEntryInWorkspace(): string | undefined {
  let current = dirname(fileURLToPath(import.meta.url));
  while (true) {
    const nodeModulesCandidate = join(
      current,
      "node_modules",
      "@trailstep",
      "cli",
      "dist",
      "index.js",
    );
    if (existsSync(nodeModulesCandidate)) {
      return nodeModulesCandidate;
    }

    const workspaceCandidate = join(current, "engine", "cli", "dist", "index.js");
    if (existsSync(workspaceCandidate)) {
      return workspaceCandidate;
    }

    const parent = dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
}
