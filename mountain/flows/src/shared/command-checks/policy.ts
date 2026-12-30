import type { CommandValidationResult } from "./command-checks.types.js";

/**
 * Shared bounds for command-check runners. Story validation keeps its own
 * timeout and output-limit semantics by choosing these fields explicitly;
 * deterministic verify runs use the longer `verifyTimeoutMs`.
 */
export const COMMAND_CHECK_LIMITS = {
  maxCommands: 5,
  defaultTimeoutMs: 120_000,
  verifyTimeoutMs: 300_000,
  maxBuffer: 256 * 1024,
  defaultOutputLimit: 4_000,
  excerptLimit: 1_000,
} as const;

const ALLOWED_COMMANDS = new Set(["pnpm", "npm", "node", "git", "./trailstep-dev.sh"]);

/**
 * Generic executable policy shared by story validation and the verification
 * contract. It deliberately allows broad project commands (for example
 * `pnpm test` or `pnpm verify`); per-story rejection of broad package-manager
 * scripts stays in the story validation module.
 */
export function validateGenericCommand(argv: readonly string[]): CommandValidationResult {
  const executable = argv[0] ?? "";
  if (!ALLOWED_COMMANDS.has(executable)) {
    return { ok: false, reason: `command '${executable}' is not allowlisted` };
  }

  if (executable === "git") {
    return validateGitCommand(argv);
  }

  return { ok: true };
}

function validateGitCommand(argv: readonly string[]): CommandValidationResult {
  const subcommand = argv[1];
  if (subcommand === "status" || subcommand === "diff" || subcommand === "rev-parse") {
    return { ok: true };
  }
  return { ok: false, reason: `git subcommand '${subcommand ?? ""}' is not allowlisted` };
}
