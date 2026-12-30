import { execFile } from "node:child_process";
import { promisify } from "node:util";

import type {
  CommandCheckClassification,
  CommandCheckResult,
  CommandValidationResult,
} from "./command-checks.types.js";
import { parseCommand } from "./parse.js";
import { COMMAND_CHECK_LIMITS, validateGenericCommand } from "./policy.js";

const execFileAsync = promisify(execFile);

/**
 * Exit-zero shapes that mean a test command ran no tests: the filter matched
 * nothing or every selected test was skipped. A vacuous run is never a pass.
 */
const VACUOUS_OUTPUT_PATTERNS = [
  /\bNo test files found\b/iu,
  /\bTest Files?\s+\d+\s+skipped\b/iu,
  /\bTests?\s+\d+\s+skipped\b/iu,
] as const;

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

/**
 * Runs one plain, allowlisted command without a shell and classifies the
 * outcome. `passed` is true only for `classification: "passed"`; vacuous,
 * failed, timeout and skipped runs are not passes.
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
  try {
    const executable = executableForPlatform(parsed.argv[0] ?? "");
    const { stdout, stderr } = await execFileAsync(executable, parsed.argv.slice(1), {
      cwd: options.cwd,
      timeout: timeoutMs,
      maxBuffer: options.maxBuffer ?? COMMAND_CHECK_LIMITS.maxBuffer,
      shell: requiresWindowsCommandShell(executable),
      windowsHide: true,
    });
    const output = formatCommandOutput(stdout, stderr, outputLimit);
    const classification: CommandCheckClassification = isVacuousOutput(output)
      ? "vacuous"
      : "passed";
    return {
      command,
      classification,
      passed: classification === "passed",
      ...(output.length > 0 ? { output } : {}),
    };
  } catch (error) {
    const detail = formatExecutionError(error, timeoutMs, outputLimit);
    return {
      command,
      classification: "failed",
      passed: false,
      detail,
      reason: isTimeoutError(error) ? "timeout" : "nonzero_exit",
    };
  }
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

function executableForPlatform(executable: string): string {
  if (process.platform !== "win32") {
    return executable;
  }
  if (executable === "pnpm" || executable === "npm") {
    return `${executable}.cmd`;
  }
  return executable;
}

function requiresWindowsCommandShell(executable: string): boolean {
  return process.platform === "win32" && executable.toLowerCase().endsWith(".cmd");
}

function formatCommandOutput(stdout: string, stderr: string, outputLimit: number): string {
  return truncateCommandOutput(
    [stdout.trim(), stderr.trim()].filter(Boolean).join("\n"),
    outputLimit,
  );
}

function formatExecutionError(error: unknown, timeoutMs: number, outputLimit: number): string {
  if (typeof error !== "object" || error === null) {
    return truncateCommandOutput(String(error), outputLimit);
  }
  const maybeError = error as {
    readonly signal?: string;
    readonly code?: number | string;
    readonly stdout?: string;
    readonly stderr?: string;
    readonly message?: string;
    readonly killed?: boolean;
  };
  const prefix = maybeError.killed
    ? `timed out after ${timeoutMs}ms`
    : `exit ${maybeError.code ?? maybeError.signal ?? "unknown"}`;
  const output = formatCommandOutput(maybeError.stdout ?? "", maybeError.stderr ?? "", outputLimit);
  return truncateCommandOutput(
    output ? `${prefix}; ${output}` : `${prefix}; ${maybeError.message ?? "command failed"}`,
    outputLimit,
  );
}

function isTimeoutError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly killed?: unknown }).killed === true
  );
}
