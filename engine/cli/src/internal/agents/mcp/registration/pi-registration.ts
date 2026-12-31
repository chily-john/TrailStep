import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

import { GENERIC_MCP_TOOL_NAMES, MCP_SERVER_DESCRIPTION } from "@trailstep/mcp";

import type { TrailStepCliIo } from "../../../command-contract/command-contract.js";
import { scopeLayout } from "../../../project/scope/scope.js";
import type { TrailStepScope } from "../../../workflow-vocabulary/workflow-vocabulary.js";

/**
 * pi is the only MCP client TrailStep registers by writing its config file
 * directly: `exposure` / `toolExposure` are pi-only concepts that add-mcp
 * cannot express, so the generic add-mcp path would hand every pi user the
 * default whole-server `codemode` exposure.
 *
 * Scope mapping (pi only):
 * - `project` / `local` -> `<projectDir>/.pi/mcp.json`
 * - `global` -> `<PI_CODING_AGENT_DIR ?? ~/.pi/agent>/mcp.json`
 *
 * `local` and `project` intentionally share the project path; a separate
 * gitignored location for `local` is out of scope for this change.
 */
export type PiMcpScope = TrailStepScope;

/** Whole-server exposure for the TrailStep MCP server. */
const PI_MCP_SERVER_EXPOSURE = "codemode" as const;

/**
 * The fixed seven static tools stay `direct` so the model can call them without a
 * codemode script; the tool list no longer grows with workflow count.
 */
const PI_MCP_DIRECT_TOOL_NAMES = GENERIC_MCP_TOOL_NAMES;

export const PI_MCP_SERVER_DESCRIPTION = MCP_SERVER_DESCRIPTION;

export interface PiMcpLaunchSpec {
  readonly command: string;
  readonly args: readonly string[];
}

/** A single pi `mcpServers` entry. */
interface PiMcpServerEntry {
  readonly command: string;
  readonly args: string[];
  readonly env?: Record<string, string>;
  readonly exposure: "codemode";
  readonly toolExposure: Record<string, "direct">;
  readonly description: string;
}

/** pi's `mcp.json` document: `mcpServers` plus any unknown top-level keys. */
interface PiMcpDocument {
  mcpServers?: Record<string, unknown>;
  [key: string]: unknown;
}

/**
 * Builds the pi `mcpServers` entry for the TrailStep MCP server.
 *
 * `command` / `args` come from the shared `buildTrailStepMcpServerCommand`
 * helper so the node-binary + CLI-entry + `--project` shaping stays in exactly
 * one place. `env` is only emitted when the CLI entry path is known.
 */
export function buildPiMcpServerEntry(options: {
  readonly serverCommand: PiMcpLaunchSpec;
  readonly cliEntryPath?: string;
}): PiMcpServerEntry {
  const cliEntryPath = options.cliEntryPath ?? deriveCliEntryPath(options.serverCommand);
  // Note: a pi project entry that carries a `command` replaces the
  // same-named user-level entry (only `enabled` / `exposure` / `toolExposure`
  // merge between them). The project-scope entry carries the full command, so
  // it intentionally shadows the user-level entry for that project.
  return {
    command: options.serverCommand.command,
    args: [...options.serverCommand.args],
    ...(cliEntryPath === undefined ? {} : { env: { TRAILSTEP_CLI_ENTRY: cliEntryPath } }),
    exposure: PI_MCP_SERVER_EXPOSURE,
    toolExposure: Object.fromEntries(
      PI_MCP_DIRECT_TOOL_NAMES.map((toolName) => [toolName, "direct"]),
    ) as Record<string, "direct">,
    description: PI_MCP_SERVER_DESCRIPTION,
  };
}

/**
 * Resolves the pi config file that holds the MCP server entry for a scope.
 *
 * The user-level directory is `PI_CODING_AGENT_DIR` when set, otherwise
 * `~/.pi/agent`.
 */
export function resolvePiMcpConfigPath(options: {
  readonly projectDir: string;
  readonly scope: PiMcpScope;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
}): string {
  const layout = scopeLayout(options.scope, {
    projectRoot: absoluteDir(options.projectDir),
    ...(options.homeDir === undefined ? {} : { homeDir: options.homeDir }),
  });
  if (options.scope === "global") {
    return join(resolvePiUserAgentDir(options.env, layout.scopeRoot), "mcp.json");
  }
  return join(layout.scopeRoot, ".pi", "mcp.json");
}

/** Resolves pi's user-level agent directory (`PI_CODING_AGENT_DIR` or `<home>/.pi/agent`). */
function resolvePiUserAgentDir(
  env: Readonly<Record<string, string | undefined>>,
  homeRoot: string,
): string {
  const configured = env.PI_CODING_AGENT_DIR;
  if (typeof configured === "string" && configured.trim().length > 0) {
    return absoluteDir(configured);
  }
  return join(homeRoot, ".pi", "agent");
}

export type PiMcpWriteStatus = "registered" | "updated" | "existing" | "failed";

export interface PiMcpWriteRequest {
  readonly projectDir: string;
  readonly scope: PiMcpScope;
  readonly homeDir?: string;
  /** Server name in pi's `mcpServers` map (`trailstep` / `trailstep-global`). */
  readonly serverName: string;
  readonly serverCommand: PiMcpLaunchSpec;
  readonly cliEntryPath?: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export interface PiMcpWriteResult {
  readonly status: PiMcpWriteStatus;
  readonly configPath: string;
  readonly serverName: string;
  /** Human-readable explanation for `existing` and `failed` results. */
  readonly reason?: string;
}

/**
 * Merges the TrailStep MCP server entry into pi's `mcp.json` and writes it
 * atomically (temp file in the same directory, renamed over the target).
 *
 * The write never throws: every failure is reported through the result so the
 * caller can warn and keep going. Other servers and unknown top-level keys are
 * preserved, and re-running converges to the same file content.
 */
export async function writePiMcpServerEntry(request: PiMcpWriteRequest): Promise<PiMcpWriteResult> {
  const configPath = resolvePiMcpConfigPath(request);
  const entry = buildPiMcpServerEntry({
    serverCommand: request.serverCommand,
    ...(request.cliEntryPath === undefined ? {} : { cliEntryPath: request.cliEntryPath }),
  });

  const loaded = await readPiMcpDocument(configPath);
  if (!loaded.ok) {
    return {
      status: "failed",
      configPath,
      serverName: request.serverName,
      reason: loaded.reason,
    };
  }

  const document = loaded.document;
  const servers = document.mcpServers ?? {};
  const existing = servers[request.serverName];
  if (existing !== undefined) {
    const sameLaunch = isSameServerLaunch(existing, entry);
    if (!sameLaunch && !isTrailStepManagedEntry(existing)) {
      // Never clobber a genuinely foreign differently-configured server entry.
      return {
        status: "existing",
        configPath,
        serverName: request.serverName,
        reason: `a differently-configured "${request.serverName}" server is already registered`,
      };
    }
    if (hasMalformedPiEnv(existing)) {
      // Never drop an unreadable env section silently; leave the operator's
      // file intact and surface the refusal with a clear reason.
      return {
        status: "existing",
        configPath,
        serverName: request.serverName,
        reason: `a "${request.serverName}" server entry has a malformed "env" section; leaving it unchanged`,
      };
    }
    // A recognizably TrailStep-managed entry that differs in launch (for
    // example an old global-install CLI path or a bare shim) is reconciled in
    // place; non-managed pi/entry fields are preserved.
    const merged = mergePiServerEntry(existing, entry);
    const changed = !jsonValuesEqual(merged, existing);
    if (!changed) {
      // Semantically equal (ignoring key order/formatting): leave the bytes
      // untouched and keep the idempotent `registered` result.
      return { status: "registered", configPath, serverName: request.serverName };
    }
    document.mcpServers = { ...servers, [request.serverName]: merged };
    try {
      await writeJsonAtomically(configPath, document);
    } catch (error) {
      return {
        status: "failed",
        configPath,
        serverName: request.serverName,
        reason: `could not write ${configPath}: ${describeError(error)}`,
      };
    }
    return { status: "updated", configPath, serverName: request.serverName };
  }

  document.mcpServers = { ...servers, [request.serverName]: entry };
  try {
    await writeJsonAtomically(configPath, document);
  } catch (error) {
    return {
      status: "failed",
      configPath,
      serverName: request.serverName,
      reason: `could not write ${configPath}: ${describeError(error)}`,
    };
  }
  return { status: "registered", configPath, serverName: request.serverName };
}

/**
 * Reports the outcome of pi's direct config write. A failed write is never
 * fatal: the registration is the valuable part and the exposure profile is a
 * refinement, so the run keeps going and the manual command is printed.
 */
export function reportPiRegistration(
  io: TrailStepCliIo,
  result: PiMcpWriteResult,
  piManualCommand: string,
): void {
  if (result.status === "registered") {
    io.writeLine(
      `Registered the TrailStep MCP server (${result.serverName}) with pi in ${result.configPath}.`,
    );
    return;
  }
  if (result.status === "updated") {
    io.writeLine(
      `Updated the TrailStep MCP server (${result.serverName}) entry in ${result.configPath}.`,
    );
    return;
  }
  // `existing` and `failed` both fall through to the manual guidance: a refused
  // entry needs the operator's attention, and a failed write needs the command.
  if (result.status === "existing") {
    io.writeError(
      `Warning: ${result.reason ?? "a server entry is already registered"} in ${result.configPath}; leaving it unchanged.`,
    );
  } else {
    io.writeError(
      `Warning: could not update pi's MCP configuration in ${result.configPath}: ${result.reason ?? "unknown error"}`,
    );
  }
  io.writeLine("Register the TrailStep MCP server with pi manually by running this command:");
  io.writeLine(piManualCommand);
}

/**
 * Renders pi's native manual registration command:
 * `pi mcp add <name> -- <command> <args...>`.
 */
export function formatPiManualCommand(options: {
  readonly serverCommand: PiMcpLaunchSpec;
  readonly serverName: string;
}): string {
  return [
    "pi",
    "mcp",
    "add",
    options.serverName,
    "--",
    options.serverCommand.command,
    ...options.serverCommand.args,
  ]
    .map((part) => quoteForShell(part))
    .join(" ");
}

async function readPiMcpDocument(
  configPath: string,
): Promise<{ ok: true; document: PiMcpDocument } | { ok: false; reason: string }> {
  let raw: string;
  try {
    raw = await readFile(configPath, "utf8");
  } catch (error) {
    if (isNotFoundError(error)) {
      return { ok: true, document: {} };
    }
    return { ok: false, reason: `could not read ${configPath}: ${describeError(error)}` };
  }
  if (raw.trim().length === 0) {
    return { ok: true, document: {} };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false, reason: `${configPath} contains malformed JSON` };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: `${configPath} does not contain a JSON object` };
  }
  const document = parsed as PiMcpDocument;
  const servers = document.mcpServers;
  if (
    servers !== undefined &&
    (typeof servers !== "object" || servers === null || Array.isArray(servers))
  ) {
    return { ok: false, reason: `${configPath} has a malformed "mcpServers" section` };
  }
  return { ok: true, document };
}

async function writeJsonAtomically(configPath: string, document: PiMcpDocument): Promise<void> {
  const directory = dirname(configPath);
  await mkdir(directory, { recursive: true });
  const tempPath = join(directory, `.${basename(configPath)}.${process.pid}.${Date.now()}.tmp`);
  try {
    await writeFile(tempPath, `${JSON.stringify(document, null, 2)}\n`, "utf8");
    await rename(tempPath, configPath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

function isSameServerLaunch(existing: unknown, entry: PiMcpServerEntry): boolean {
  if (typeof existing !== "object" || existing === null || Array.isArray(existing)) {
    return false;
  }
  const record = existing as { command?: unknown; args?: unknown; env?: unknown };
  if (typeof record.command !== "string") {
    return false;
  }
  const existingArgs = Array.isArray(record.args)
    ? record.args.filter((arg) => typeof arg === "string")
    : [];
  const existingEnv =
    typeof record.env === "object" && record.env !== null && !Array.isArray(record.env)
      ? (record.env as Record<string, string>)
      : undefined;
  const existingKey = serverLaunchKey(record.command, existingArgs, existingEnv);
  const entryKey = serverLaunchKey(entry.command, entry.args, entry.env);
  return (
    existingKey.entry === entryKey.entry &&
    JSON.stringify(existingKey.serverArgs) === JSON.stringify(entryKey.serverArgs)
  );
}

/**
 * Canonical launch identity of a pi MCP server entry: the resolved CLI entry
 * path plus the server args that follow it. A bare `trailstep` shim entry is
 * resolved through its `TRAILSTEP_CLI_ENTRY` env value; a bare shim without an
 * entry is compared on its forwarded args alone.
 */
function serverLaunchKey(
  command: string,
  args: readonly string[],
  env?: Record<string, string>,
): { entry: string | undefined; serverArgs: string[] } {
  const shimEntry = command === "trailstep" ? env?.TRAILSTEP_CLI_ENTRY : undefined;
  if (shimEntry !== undefined) {
    return { entry: shimEntry, serverArgs: [...args] };
  }
  if (command === "trailstep") {
    return { entry: undefined, serverArgs: [...args] };
  }
  return { entry: args[0], serverArgs: args.slice(1) };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasMalformedPiEnv(existing: unknown): boolean {
  if (!isPlainRecord(existing)) {
    return false;
  }
  if (!Object.hasOwn(existing, "env")) {
    return false;
  }
  const env = existing.env;
  return env !== undefined && !isPlainRecord(env);
}

/**
 * Full semantic JSON equality ignoring object key order: merged entry vs
 * existing entry decides whether the config content actually changes.
 */
function jsonValuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) {
    return true;
  }
  if (typeof a !== typeof b) {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) {
      return false;
    }
    return a.every((value, index) => jsonValuesEqual(value, b[index]));
  }
  if (typeof a === "object") {
    if (a === null || b === null || !isPlainRecord(a) || !isPlainRecord(b)) {
      return false;
    }
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) {
      return false;
    }
    return keys.every((key) => Object.hasOwn(b, key) && jsonValuesEqual(a[key], b[key]));
  }
  return false;
}

/**
 * Recognized TrailStep CLI entry layouts only: the published/global package
 * layout (`.../@trailstep/cli/dist/index.js`, including node_modules/global/
 * pnpm paths) and the TrailStep monorepo workspace layout
 * (`.../engine/cli/dist/index.js`). Arbitrary `.../cli/dist/index.js` paths
 * (for example `/other/cli/dist/index.js`) are foreign and refused.
 */
function isRecognizedTrailStepCliEntryPath(value: unknown): boolean {
  if (typeof value !== "string" || value.trim().length === 0) {
    return false;
  }
  const normalized = value.replaceAll("\\", "/");
  return (
    /(?:^|\/)@trailstep\/cli\/dist\/index\.js$/.test(normalized) ||
    /(?:^|\/)engine\/cli\/dist\/index\.js$/.test(normalized)
  );
}

function isMcpServerArgs(args: readonly string[]): boolean {
  return args[0] === "mcp";
}

/**
 * Recognizes an existing pi server entry as TrailStep-managed by launch shape
 * rather than by a hardcoded checkout path: a bare `trailstep` shim (with no
 * `TRAILSTEP_CLI_ENTRY` or one pointing at a recognized TrailStep CLI layout),
 * or an interpreter launch whose CLI entry path uses a recognized TrailStep CLI
 * layout and whose server args start with `mcp`.
 */
function isTrailStepManagedEntry(existing: unknown): boolean {
  if (!isPlainRecord(existing)) {
    return false;
  }
  const record = existing as { command?: unknown; args?: unknown; env?: unknown };
  if (typeof record.command !== "string") {
    return false;
  }
  const args = Array.isArray(record.args)
    ? record.args.filter((arg) => typeof arg === "string")
    : [];
  if (args.length !== (Array.isArray(record.args) ? record.args.length : 0)) {
    return false;
  }
  if (record.command === "trailstep") {
    const env = isPlainRecord(record.env) ? record.env : undefined;
    const hasShimEntry = env !== undefined && Object.hasOwn(env, "TRAILSTEP_CLI_ENTRY");
    if (hasShimEntry) {
      const shimEntry = env.TRAILSTEP_CLI_ENTRY;
      if (typeof shimEntry === "string" && shimEntry.trim().length > 0) {
        return isRecognizedTrailStepCliEntryPath(shimEntry) && isMcpServerArgs(args);
      }
      if (typeof shimEntry === "string") {
        return isMcpServerArgs(args);
      }
      return false;
    }
    return isMcpServerArgs(args);
  }
  return isRecognizedTrailStepCliEntryPath(args[0]) && isMcpServerArgs(args.slice(1));
}

/**
 * Merges the generated managed fields into an existing pi entry, preserving
 * non-managed pi fields (`timeout`, `cwd`, `enabled`, unknown keys) and extra
 * env variables while updating/removing the managed `TRAILSTEP_CLI_ENTRY`.
 */
function mergePiServerEntry(existing: unknown, entry: PiMcpServerEntry): Record<string, unknown> {
  if (typeof existing !== "object" || existing === null || Array.isArray(existing)) {
    return entry as unknown as Record<string, unknown>;
  }
  const {
    env: existingEnvRaw,
    command: _existingCommand,
    args: _existingArgs,
    exposure: _existingExposure,
    toolExposure: _existingToolExposure,
    description: _existingDescription,
    ...extraFields
  } = existing as Record<string, unknown>;
  const mergedEnv: Record<string, unknown> = {};
  if (
    typeof existingEnvRaw === "object" &&
    existingEnvRaw !== null &&
    !Array.isArray(existingEnvRaw)
  ) {
    for (const [key, value] of Object.entries(existingEnvRaw as Record<string, unknown>)) {
      if (key !== "TRAILSTEP_CLI_ENTRY") {
        mergedEnv[key] = value;
      }
    }
  }
  if (entry.env !== undefined) {
    for (const [key, value] of Object.entries(entry.env)) {
      mergedEnv[key] = value;
    }
  }
  return {
    command: entry.command,
    args: [...entry.args],
    ...(Object.keys(mergedEnv).length > 0 ? { env: mergedEnv } : {}),
    exposure: entry.exposure,
    toolExposure: { ...entry.toolExposure },
    description: entry.description,
    ...extraFields,
  };
}

function deriveCliEntryPath(serverCommand: PiMcpLaunchSpec): string | undefined {
  if (serverCommand.command === "trailstep") {
    return undefined;
  }
  const first = serverCommand.args[0];
  return typeof first === "string" && first.length > 0 ? first : undefined;
}

function absoluteDir(dir: string): string {
  return isAbsolute(dir) ? dir : resolve(dir);
}

function isNotFoundError(error: unknown): boolean {
  return (
    typeof error === "object" && error !== null && (error as { code?: string }).code === "ENOENT"
  );
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function quoteForShell(value: string): string {
  return /[\s"]/.test(value) ? `"${value.replaceAll('"', '\\"')}"` : value;
}
