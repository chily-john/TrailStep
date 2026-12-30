import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  COMMAND_CHECK_LIMITS,
  type CommandValidationResult,
  parseCommand,
  validateGenericCommand,
} from "../../../../shared/command-checks/command-checks.js";
import type { ValidateStoryOutput, ValidationCommandResult } from "../../../shared/shared.js";
import type { ValidateStoryInput } from "./prompt.js";

const execFileAsync = promisify(execFile);
const BROAD_PACKAGE_MANAGER_SCRIPTS = new Set(["test", "typecheck", "lint", "build"]);
const VACUOUS_OUTPUT = [
  /\bNo test files found\b/iu,
  /\bTest Files?\s+\d+\s+skipped\b/iu,
  /\bTests?\s+\d+\s+skipped\b/iu,
] as const;

export async function runFocusedStoryValidation(input: {
  readonly validationInput: ValidateStoryInput;
  readonly cwd?: string;
  readonly implementationContext?: string;
  readonly commandTimeoutMs?: number;
}): Promise<ValidateStoryOutput> {
  const commandTimeoutMs = input.commandTimeoutMs ?? COMMAND_CHECK_LIMITS.defaultTimeoutMs;
  const commands = collectValidationCommands(input.validationInput, input.implementationContext);
  if (commands.length === 0) {
    return {
      blocked: true,
      blockedReason:
        "No focused validation commands were found in the story or exploration context.",
      summary: "Validation blocked: no focused validation commands were found.",
      commands: [],
      validationPassed: false,
    };
  }

  const results: ValidationCommandResult[] = [];
  for (const command of commands.slice(0, COMMAND_CHECK_LIMITS.maxCommands)) {
    results.push(await runValidationCommand(command, input.cwd, commandTimeoutMs));
  }

  const skipped = results.filter((result) => isSkippedResult(result.result));
  const failed = results.filter((result) => isFailedResult(result.result));
  const passed = results.filter((result) => isPassedResult(result.result));
  const vacuous = results.filter((result) => isVacuousResult(result.result));
  const validationPassed =
    failed.length === 0 && passed.length > 0 && skipped.length === 0 && vacuous.length === 0;
  const blocked =
    (passed.length === 0 && skipped.length === results.length) ||
    (vacuous.length > 0 && vacuous.length === results.length);

  return {
    blocked,
    blockedReason: blocked
      ? vacuous.length > 0
        ? "Focused validation ran no tests: a filter matched nothing or every selected test was skipped. Rerun the focused test without the filter or select the file that exercises the behavior."
        : "All focused validation commands were rejected or skipped."
      : undefined,
    summary: summarizeValidationResults({
      passed,
      failed,
      skipped,
      vacuous,
      total: results.length,
    }),
    commands: results,
    validationPassed,
  };
}

export function isRunnableValidationCommand(command: string): boolean {
  const parsed = parseCommand(command);
  if (parsed.ok === false) {
    return false;
  }
  return validateAllowedCommand(parsed.argv).ok;
}

export function collectValidationCommands(
  input: ValidateStoryInput,
  implementationContext?: string,
): readonly string[] {
  return uniqueCommands([
    ...extractValidationCommandLines(input.currentStory.content),
    ...extractValidationCommandLines(implementationContext ?? ""),
    ...(input.explorationBrief?.recommendedValidationCommands ?? []),
  ]);
}

async function runValidationCommand(
  command: string,
  cwd: string | undefined,
  timeoutMs: number,
): Promise<ValidationCommandResult> {
  const parsed = parseCommand(command);
  if (parsed.ok === false) {
    return { command, result: `skipped: ${parsed.reason}` };
  }

  const allowed = validateAllowedCommand(parsed.argv);
  if (allowed.ok === false) {
    return { command, result: `skipped: ${allowed.reason}` };
  }

  if (!cwd) {
    return { command, result: "skipped: workflow cwd is unavailable" };
  }

  try {
    const executable = executableForPlatform(parsed.argv[0] ?? "");
    const { stdout, stderr } = await execFileAsync(executable, parsed.argv.slice(1), {
      cwd,
      timeout: timeoutMs,
      maxBuffer: COMMAND_CHECK_LIMITS.maxBuffer,
      shell: requiresWindowsCommandShell(executable),
      windowsHide: true,
    });
    const output = formatCommandOutput(stdout, stderr);
    return { command, result: `passed${output ? `: ${output}` : ""}` };
  } catch (error) {
    return { command, result: `failed: ${formatExecutionError(error, timeoutMs)}` };
  }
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

function extractValidationCommandLines(content: string): readonly string[] {
  const normalized = content.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  const commands: string[] = [];
  let inValidationSection = false;

  for (const line of lines) {
    if (/^#{2,6}\s+Validation Commands\s*$/iu.test(line.trim())) {
      inValidationSection = true;
      continue;
    }
    if (inValidationSection && /^#{2,6}\s+/u.test(line.trim())) {
      break;
    }
    if (!inValidationSection) {
      continue;
    }

    const command = normalizeCommandLine(line);
    if (command) {
      commands.push(command);
    }
  }

  return commands;
}

function normalizeCommandLine(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed || trimmed === "Not provided.") {
    return null;
  }

  const withoutFence = trimmed.replace(/^```(?:sh|bash|shell)?\s*/iu, "").replace(/```$/u, "");
  const listMatch = /^(?:[-*+]\s+|\d+[.)]\s+)?(?:`([^`]+)`|(.+))$/u.exec(withoutFence.trim());
  const command = (listMatch?.[1] ?? listMatch?.[2] ?? withoutFence).trim();
  return command.length > 0 ? command : null;
}

function validateAllowedCommand(argv: readonly string[]): CommandValidationResult {
  const generic = validateGenericCommand(argv);
  if (generic.ok === false) {
    return generic;
  }

  const executable = argv[0] ?? "";
  if ((executable === "pnpm" || executable === "npm") && isBroadPackageManagerCommand(argv)) {
    return {
      ok: false,
      reason:
        "broad package validation is not run per-story; add --filter, a package path, or a specific test file for story validation",
    };
  }

  return { ok: true };
}

function isBroadPackageManagerCommand(argv: readonly string[]): boolean {
  const scriptIndex = firstPackageManagerScriptIndex(argv);
  if (scriptIndex < 0) {
    return false;
  }
  const script = argv[scriptIndex];
  if (!script || !BROAD_PACKAGE_MANAGER_SCRIPTS.has(script)) {
    return false;
  }
  const args = argv.slice(1);
  if (
    args.includes("--filter") ||
    args.includes("-F") ||
    args.some((arg) => arg.startsWith("--filter="))
  ) {
    return false;
  }
  const trailing = argv.slice(scriptIndex + 1);
  return !trailing.some(isFocusedValidationArgument);
}

function firstPackageManagerScriptIndex(argv: readonly string[]): number {
  const runIndex = argv.indexOf("run");
  if (runIndex >= 0) {
    return runIndex + 1;
  }
  return argv.findIndex((arg, index) => index > 0 && BROAD_PACKAGE_MANAGER_SCRIPTS.has(arg));
}

function isFocusedValidationArgument(arg: string): boolean {
  return (
    arg.includes("/") ||
    arg.includes("\\") ||
    /\.(?:test|spec)\.[cm]?[tj]sx?$/u.test(arg) ||
    arg.endsWith(".ts") ||
    arg.endsWith(".tsx") ||
    arg.startsWith("--testNamePattern") ||
    arg.startsWith("-t")
  );
}

function uniqueCommands(commands: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const command of commands.map((item) => normalizeCommandLine(item) ?? "")) {
    if (command && !seen.has(command)) {
      seen.add(command);
      unique.push(command);
    }
  }
  return unique;
}

function formatCommandOutput(stdout: string, stderr: string): string {
  return truncate([stdout.trim(), stderr.trim()].filter(Boolean).join("\n"));
}

function formatExecutionError(error: unknown, timeoutMs: number): string {
  if (typeof error !== "object" || error === null) {
    return truncate(String(error));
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
  const output = formatCommandOutput(maybeError.stdout ?? "", maybeError.stderr ?? "");
  return truncate(
    output ? `${prefix}; ${output}` : `${prefix}; ${maybeError.message ?? "command failed"}`,
  );
}

function summarizeValidationResults(input: {
  readonly passed: readonly ValidationCommandResult[];
  readonly failed: readonly ValidationCommandResult[];
  readonly skipped: readonly ValidationCommandResult[];
  readonly vacuous: readonly ValidationCommandResult[];
  readonly total: number;
}): string {
  const executed = input.passed.length - input.vacuous.length;
  const vacuousSuffix = `, ${input.vacuous.length} ran no tests`;
  const skippedFailure =
    input.failed.length > 0 ||
    input.vacuous.length > 0 ||
    (input.skipped.length > 0 && input.passed.length > 0);
  if (skippedFailure) {
    return `Focused validation failed: ${input.failed.length}/${input.total} command(s) failed, ${executed} passed, ${input.skipped.length} skipped${vacuousSuffix}.`;
  }
  if (input.passed.length > 0) {
    return `Focused validation passed: ${executed}/${input.total} command(s) passed${vacuousSuffix}.`;
  }
  return `Focused validation skipped: ${input.skipped.length}/${input.total} command(s) were rejected or skipped${vacuousSuffix}.`;
}

function isPassedResult(result: string): boolean {
  return result.startsWith("passed");
}

/**
 * A command that exits zero without running a test is not a pass. The three
 * patterns are the exit-zero shapes of "the filter matched nothing" and "the
 * suite was skipped".
 */
function isVacuousResult(result: string): boolean {
  return result.startsWith("passed") && VACUOUS_OUTPUT.some((pattern) => pattern.test(result));
}

function isFailedResult(result: string): boolean {
  return result.startsWith("failed");
}

function isSkippedResult(result: string): boolean {
  return result.startsWith("skipped");
}

/**
 * Bound the stored command output while keeping both ends: vitest prints its
 * vacuous-run summary at the tail, so a head-only cut could hide
 * "Tests N skipped" behind long earlier output.
 */
function truncate(value: string): string {
  const outputLimit = COMMAND_CHECK_LIMITS.defaultOutputLimit;
  if (value.length <= outputLimit) {
    return value;
  }
  const marker = "… [truncated] …";
  const headLength = Math.floor((outputLimit - marker.length) / 2);
  const tailLength = outputLimit - marker.length - headLength;
  return `${value.slice(0, headLength)}${marker}${value.slice(-tailLength)}`;
}
