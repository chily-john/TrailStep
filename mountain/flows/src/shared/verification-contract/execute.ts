import {
  AGENT_CELL_CHECK_COMMAND_MAX_LENGTH,
  type AgentCellCheck,
} from "../agent-cell/agent-cell.js";
import {
  COMMAND_CHECK_LIMITS,
  type CommandCheckResult,
  runCommandCheck,
  truncateCommandOutput,
} from "../command-checks/command-checks.js";
import {
  type DeterministicVerificationCommandKey,
  isDeterministicVerificationCommandKey,
  isExcludedVerificationCommandKey,
  type ResolvedVerificationContract,
} from "./verification-contract.types.js";

type DeterministicVerificationCommandOutcome =
  | {
      readonly key: DeterministicVerificationCommandKey;
      readonly status: "executed";
      readonly command: string;
      readonly result: CommandCheckResult;
      readonly check: AgentCellCheck;
    }
  | { readonly key: string; readonly status: "excluded" }
  | { readonly key: string; readonly status: "unavailable" };

interface RunDeterministicVerificationCommandsOptions {
  readonly verification: ResolvedVerificationContract;
  readonly keys: readonly string[];
  readonly cwd: string;
  readonly timeoutMs: number;
}

function clipCommand(command: string): string {
  return command.length <= AGENT_CELL_CHECK_COMMAND_MAX_LENGTH
    ? command
    : command.slice(0, AGENT_CELL_CHECK_COMMAND_MAX_LENGTH);
}

/**
 * Single deterministic command-execution home shared by the orchestrator
 * `verify` action and the `validation` workflow. Commands execute in request
 * order through the shared command-check runner; excluded writing keys
 * (`generatedSync`) and unavailable keys never spawn a child process and are
 * reported explicitly for the caller to map into checks or findings.
 */
export async function runDeterministicVerificationCommands(
  options: RunDeterministicVerificationCommandsOptions,
): Promise<readonly DeterministicVerificationCommandOutcome[]> {
  const outcomes: DeterministicVerificationCommandOutcome[] = [];
  for (const key of options.keys) {
    if (isExcludedVerificationCommandKey(key)) {
      outcomes.push({ key, status: "excluded" });
      continue;
    }
    if (!isDeterministicVerificationCommandKey(key)) {
      outcomes.push({ key, status: "unavailable" });
      continue;
    }
    const command = options.verification.commands[key];
    if (command === undefined) {
      outcomes.push({ key, status: "unavailable" });
      continue;
    }
    const result = await runCommandCheck({
      command,
      cwd: options.cwd,
      timeoutMs: options.timeoutMs,
    });
    const excerptSource = result.output ?? result.detail ?? result.reason ?? "";
    const excerpt =
      excerptSource.length === 0
        ? undefined
        : truncateCommandOutput(excerptSource, COMMAND_CHECK_LIMITS.excerptLimit);
    const check: AgentCellCheck = {
      command: clipCommand(command),
      passed: result.passed,
      provenance: "runner",
      ...(excerpt === undefined ? {} : { outputExcerpt: excerpt }),
    };
    outcomes.push({ key, status: "executed", command, result, check });
  }
  return outcomes;
}
