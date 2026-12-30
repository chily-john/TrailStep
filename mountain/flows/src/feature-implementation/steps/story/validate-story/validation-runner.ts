import {
  COMMAND_CHECK_LIMITS,
  type CommandCheckClassification,
  type CommandCheckResult,
  type CommandValidationResult,
  parseCommand,
  runCommandCheck,
  validateGenericCommand,
} from "../../../../shared/command-checks/command-checks.js";
import type { ValidateStoryOutput, ValidationCommandResult } from "../../../shared/shared.js";
import type { ValidateStoryInput } from "./prompt.js";

const BROAD_PACKAGE_MANAGER_SCRIPTS = new Set(["test", "typecheck", "lint", "build"]);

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

  const checks: {
    readonly result: ValidationCommandResult;
    readonly classification: CommandCheckClassification;
  }[] = [];
  for (const command of commands.slice(0, COMMAND_CHECK_LIMITS.maxCommands)) {
    checks.push(await runValidationCommand(command, input.cwd, commandTimeoutMs));
  }
  const results = checks.map((check) => check.result);
  const byClassification = (classifications: readonly CommandCheckClassification[]) =>
    checks
      .filter((check) => classifications.includes(check.classification))
      .map((check) => check.result);
  const skipped = byClassification(["skipped"]);
  const failed = byClassification(["failed"]);
  const passed = byClassification(["passed", "vacuous"]);
  const vacuous = byClassification(["vacuous"]);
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
  return validateGenericCommand(parsed.argv).ok && validateStoryCommand(parsed.argv).ok;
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
): Promise<{
  readonly result: ValidationCommandResult;
  readonly classification: CommandCheckClassification;
}> {
  const check = await runCommandCheck({
    command,
    cwd,
    timeoutMs,
    validateCommand: validateStoryCommand,
  });
  return { result: { command, result: legacyResult(check) }, classification: check.classification };
}

/**
 * Preserves the story validator's existing result strings while the shared
 * runner classifies each command. A vacuous run keeps the legacy `passed:`
 * prefix but is grouped by its shared classification, never as a clean pass.
 */
function legacyResult(check: CommandCheckResult): string {
  switch (check.classification) {
    case "skipped":
      return `skipped: ${check.reason ?? "unknown"}`;
    case "failed":
      return `failed: ${check.detail ?? "unknown"}`;
    case "passed":
    case "vacuous":
      return `passed${check.output ? `: ${check.output}` : ""}`;
  }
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

/**
 * Story-specific policy on top of the shared generic executable policy:
 * broad package validation is not run per-story.
 */
function validateStoryCommand(argv: readonly string[]): CommandValidationResult {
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
