import { type ManagedCommandResult, runManagedCommand } from "@trailstep/authoring";

import type {
  CommandCheckClassification,
  CommandCheckResult,
  CommandValidationResult,
} from "./command-checks.types.js";
import { parseCommand } from "./parse.js";
import { COMMAND_CHECK_LIMITS, validateGenericCommand } from "./policy.js";

/**
 * Exit-zero shapes that mean a test command ran no tests: the filter matched
 * nothing or every selected test was skipped. A vacuous run is never a pass.
 */
const VACUOUS_OUTPUT_PATTERNS = [
  /\bNo test files found\b/iu,
  /\bTest Files?\s+\d+\s+skipped\b/iu,
  /\bTests?\s+\d+\s+skipped\b/iu,
] as const;

const WINDOWS_CMD_SAFE_TOKEN = /^[A-Za-z0-9_@+=,./\\:-]+$/u;

export interface RunCommandCheckOptions {
  readonly command: string;
  /** Target working directory; absent means the command is skipped. */
  readonly cwd: string | undefined;
  readonly timeoutMs?: number;
  readonly maxBuffer?: number;
  readonly outputLimit?: number;
  /**
   * Optional caller policy applied after the shared parse and generic
   * allowlist policy. Story validation uses it to reject broad package-manager
   * commands; the generic verification runner deliberately does not.
   */
  readonly validateCommand?: (argv: readonly string[]) => CommandValidationResult;
}

function quoteWindowsCmdToken(token: string): string {
  if (token.length === 0) {
    return '""';
  }
  if (WINDOWS_CMD_SAFE_TOKEN.test(token)) {
    return token;
  }
  // Fixed argv quoting for cmd.exe /c: wrap the token in quotes and escape
  // cmd-expanded characters and embedded quotes. Arguments come from the
  // shared command parser (no shell metacharacters outside quotes, no
  // backticks or command substitution), never from a free-form shell string.
  const escaped = token
    .replaceAll("^", "^^")
    .replaceAll("%", "^%")
    .replaceAll("!", "^!")
    .replaceAll('"', '\\"');
  return `"${escaped}"`;
}

/**
 * Pure argv builder for the managed command runner. POSIX platforms execute
 * the parsed argv directly without a shell. On Windows, `.cmd`/`.bat`
 * executables (including the `pnpm`/`npm` shims) cannot be spawned directly, so
 * they are wrapped in a fixed `cmd.exe /d /s /c` argv with bounded per-token
 * quoting and never `shell: true`.
 */
export function buildManagedCommandArgv(
  argv: readonly string[],
  platform: NodeJS.Platform = process.platform,
): readonly string[] {
  if (platform !== "win32" || argv.length === 0) {
    return [...argv];
  }
  const [rawExecutable, ...args] = argv;
  const executable = rawExecutable ?? "";
  const windowsExecutable =
    executable === "pnpm" ? "pnpm.cmd" : executable === "npm" ? "npm.cmd" : executable;
  if (!/\.(?:cmd|bat)$/iu.test(windowsExecutable)) {
    return [windowsExecutable, ...args];
  }
  const commandLine = [windowsExecutable, ...args].map(quoteWindowsCmdToken).join(" ");
  return ["cmd.exe", "/d", "/s", "/c", commandLine];
}

/**
 * Runs one plain, allowlisted command without a shell through the shared
 * managed-command primitive and classifies the outcome. `passed` is true only
 * for `classification: "passed"`; vacuous, failed, timeout and skipped runs
 * are not passes. Timeout/abort cleanup terminates the whole child process
 * tree through the managed-command home.
 */
export async function runCommandCheck(
  options: RunCommandCheckOptions,
): Promise<CommandCheckResult> {
  const { command } = options;
  const outputLimit = options.outputLimit ?? COMMAND_CHECK_LIMITS.defaultOutputLimit;
  const parsed = parseCommand(command);
  if (parsed.ok === false) {
    return skipped(command, parsed.reason);
  }

  const generic = validateGenericCommand(parsed.argv);
  if (generic.ok === false) {
    return skipped(command, generic.reason);
  }

  if (options.validateCommand !== undefined) {
    const custom = options.validateCommand(parsed.argv);
    if (custom.ok === false) {
      return skipped(command, custom.reason);
    }
  }

  if (options.cwd === undefined || options.cwd.trim().length === 0) {
    return skipped(command, "workflow cwd is unavailable");
  }

  const timeoutMs = options.timeoutMs ?? COMMAND_CHECK_LIMITS.defaultTimeoutMs;
  let managed: ManagedCommandResult;
  try {
    managed = await runManagedCommand({
      argv: buildManagedCommandArgv(parsed.argv),
      cwd: options.cwd,
      timeoutMs,
      maxBuffer: options.maxBuffer ?? COMMAND_CHECK_LIMITS.maxBuffer,
    });
  } catch (error) {
    return {
      command,
      classification: "failed",
      passed: false,
      detail: truncateCommandOutput(
        error instanceof Error ? error.message : String(error),
        outputLimit,
      ),
      reason: "nonzero_exit",
    };
  }

  const output = formatCommandOutput(managed.stdout, managed.stderr, outputLimit);
  if (managed.timedOut) {
    return {
      command,
      classification: "failed",
      passed: false,
      detail: formatFailureDetail(`timed out after ${timeoutMs}ms`, output, outputLimit),
      reason: "timeout",
    };
  }
  if (managed.truncated) {
    return {
      command,
      classification: "failed",
      passed: false,
      detail: formatFailureDetail(
        "output exceeded the managed command buffer limit",
        output,
        outputLimit,
      ),
      reason: "nonzero_exit",
    };
  }
  if (managed.aborted || managed.exitCode !== 0 || managed.signal !== null) {
    const exitLabel = managed.aborted
      ? "aborted"
      : `exit ${managed.exitCode ?? managed.signal ?? "unknown"}`;
    return {
      command,
      classification: "failed",
      passed: false,
      detail: formatFailureDetail(exitLabel, output, outputLimit),
      reason: "nonzero_exit",
    };
  }

  const classification: CommandCheckClassification = isVacuousOutput(output) ? "vacuous" : "passed";
  return {
    command,
    classification,
    passed: classification === "passed",
    ...(output.length > 0 ? { output } : {}),
  };
}

/**
 * Truncates combined output within `outputLimit`, keeping both head and tail.
 * Limits at or below the marker length fall back to a bounded head slice so
 * the result never exceeds the requested limit.
 */
export function truncateCommandOutput(value: string, outputLimit: number): string {
  const limit = Math.max(0, outputLimit);
  if (value.length <= limit) {
    return value;
  }
  const marker = "… [truncated] …";
  if (limit <= marker.length) {
    return value.slice(0, limit);
  }
  const headLength = Math.floor((limit - marker.length) / 2);
  const tailLength = limit - marker.length - headLength;
  const tail = tailLength > 0 ? value.slice(-tailLength) : "";
  return `${value.slice(0, headLength)}${marker}${tail}`;
}

function skipped(command: string, reason: string): CommandCheckResult {
  return { command, classification: "skipped", passed: false, reason };
}

function isVacuousOutput(output: string): boolean {
  return VACUOUS_OUTPUT_PATTERNS.some((pattern) => pattern.test(output));
}

function formatCommandOutput(stdout: string, stderr: string, outputLimit: number): string {
  return truncateCommandOutput(
    [stdout.trim(), stderr.trim()].filter(Boolean).join("\n"),
    outputLimit,
  );
}

function formatFailureDetail(prefix: string, output: string, outputLimit: number): string {
  return truncateCommandOutput(
    output ? `${prefix}; ${output}` : `${prefix}; command failed`,
    outputLimit,
  );
}
