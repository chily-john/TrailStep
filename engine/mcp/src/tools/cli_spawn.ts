/**
 * Single spawn-and-forward seam for MCP wrapper tools that invoke the
 * `@trailstep/cli` machine `--json` contract.
 *
 * The wrapper resolves the CLI entry, stages large payloads to private temp
 * files where needed, spawns the CLI without a shell, captures stdout/stderr/
 * exit, and maps the shared CLI envelope (`bare JSON` on exit 0, single
 * `{error:{code,message,details}}` on stderr on failure). Watch wrappers may
 * opt into extra accepted exit codes (2/3 carry structured watch snapshots)
 * and a streaming stderr line callback for advisory progress NDJSON.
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
  /** Non-zero exit codes whose stdout JSON payload is a normal structured result. */
  readonly acceptedExitCodes?: readonly number[];
  /** Called for each complete stderr line as it arrives (advisory progress NDJSON). */
  readonly onStderrLine?: (line: string) => void;
  /** Aborts the child promptly and returns a structured `aborted` failure. */
  readonly signal?: AbortSignal;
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

type SpawnClosed =
  | {
      readonly kind: "closed";
      readonly code: number | null;
      readonly stdout: string;
      readonly stderrLines: readonly string[];
    }
  | { readonly kind: "error"; readonly error: unknown }
  | { readonly kind: "aborted" };

/** Spawn the CLI and parse the shared machine JSON contract. */
async function spawnCliJson(request: SpawnCliRequest): Promise<SpawnCliOutcome> {
  if (request.signal?.aborted === true) {
    return {
      ok: false,
      failure: errorEnvelope("aborted", "The TrailStep CLI invocation was aborted."),
    };
  }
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

  const outcome = await new Promise<SpawnClosed>((resolvePromise) => {
    let stdout = "";
    let stderrLineBuffer = "";
    const stderrLines: string[] = [];
    let settled = false;
    let aborted = false;
    let child: ReturnType<typeof spawn>;
    const emitLine = (line: string): void => {
      const trimmed = line.endsWith("\r") ? line.slice(0, -1) : line;
      if (trimmed.length === 0) {
        return;
      }
      stderrLines.push(trimmed);
      try {
        request.onStderrLine?.(trimmed);
      } catch {
        // Advisory progress callbacks must never fail the CLI invocation.
      }
    };
    const onAbort = (): void => {
      aborted = true;
      try {
        child?.kill();
      } catch {
        // The child may already have exited.
      }
    };
    const cleanup = (): void => {
      request.signal?.removeEventListener("abort", onAbort);
    };
    const finish = (value: SpawnClosed): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolvePromise(value);
    };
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
    if (request.signal?.aborted === true) {
      onAbort();
    } else {
      request.signal?.addEventListener("abort", onAbort, { once: true });
    }
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderrLineBuffer += chunk;
      let newlineIndex = stderrLineBuffer.indexOf("\n");
      while (newlineIndex !== -1) {
        emitLine(stderrLineBuffer.slice(0, newlineIndex));
        stderrLineBuffer = stderrLineBuffer.slice(newlineIndex + 1);
        newlineIndex = stderrLineBuffer.indexOf("\n");
      }
    });
    child.on("error", (error) => {
      if (aborted) {
        finish({ kind: "aborted" });
        return;
      }
      finish({ kind: "error", error });
    });
    child.on("close", (code) => {
      if (aborted) {
        finish({ kind: "aborted" });
        return;
      }
      if (stderrLineBuffer.length > 0) {
        emitLine(stderrLineBuffer);
        stderrLineBuffer = "";
      }
      finish({ kind: "closed", code, stdout, stderrLines });
    });
  });

  if (outcome.kind === "aborted") {
    return {
      ok: false,
      failure: errorEnvelope("aborted", "The TrailStep CLI invocation was aborted."),
    };
  }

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

  const accepted = new Set<number>([0, ...(request.acceptedExitCodes ?? [])]);
  if (outcome.code !== null && accepted.has(outcome.code)) {
    const raw = outcome.stdout.trim();
    if (raw.length === 0) {
      return {
        ok: false,
        failure: errorEnvelope(
          "invalid_cli_output",
          `The TrailStep CLI exited ${outcome.code} without a JSON payload.`,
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
            `The TrailStep CLI exit ${outcome.code} success payload was not a JSON object.`,
          ),
        };
      }
      return { ok: true, payload: parsed as Record<string, unknown> };
    } catch (error) {
      return {
        ok: false,
        failure: errorEnvelope(
          "invalid_cli_output",
          `The TrailStep CLI exit ${outcome.code} success payload was not valid JSON: ${errorMessage(error)}`,
        ),
      };
    }
  }

  const parsedFailure = parseCliErrorEnvelope(outcome.stderrLines, outcome.code);
  return { ok: false, failure: parsedFailure };
}

function parseCliErrorEnvelope(
  stderrLines: readonly string[],
  exitCode: number | null,
): ErrorEnvelope {
  for (let index = stderrLines.length - 1; index >= 0; index -= 1) {
    const raw = (stderrLines[index] ?? "").trim();
    if (raw.length === 0 || isProgressLine(raw)) {
      continue;
    }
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
      // Not a machine envelope; keep looking for one.
    }
  }
  const firstMessageLine = stderrLines.find(
    (line) => line.trim().length > 0 && !isProgressLine(line.trim()),
  );
  const raw = firstMessageLine ?? stderrLines[0] ?? "";
  const message =
    raw.trim().length > 0
      ? (raw.trim().split("\n")[0] ?? raw.trim())
      : `TrailStep CLI exited with code ${exitCode ?? "unknown"}.`;
  return errorEnvelope("cli_failed", message, { exitCode: exitCode ?? null });
}

function isProgressLine(line: string): boolean {
  try {
    const parsed: unknown = JSON.parse(line);
    return (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      (parsed as { readonly type?: unknown }).type === "progress"
    );
  } catch {
    return false;
  }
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
 * Resolves, in order (explicit entries are trimmed and normalized with `resolve()`):
 * 1. an explicit CLI entry option,
 * 2. the `TRAILSTEP_CLI_ENTRY` environment override (trimmed and normalized),
 * 3. the running process, when this process IS the trailstep CLI
 *    (`trailstep mcp` foreground server),
 * 4. a node_modules / workspace walk-up for the installed or workspace CLI.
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

/** Resolve the @trailstep/cli entry, or undefined when none can be resolved. */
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
    return resolve(fromEnv);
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
