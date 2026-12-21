import { CliUsageError } from "../../../command-contract/command-contract.js";
import { parseRunArgs } from "./parse-run-args.js";
import type { RunCommandArgs } from "./run-command.types.js";

export function parseRunInvocation(argv: readonly string[]): RunCommandArgs {
  const [workflowId, maybeRunName, ...restAfterMaybeRunName] = argv;
  if (!workflowId) {
    throw new CliUsageError("Expected a command or workflow id.");
  }

  const hasExplicitRunName = maybeRunName !== undefined && !maybeRunName.startsWith("--");
  const workflowRunName = hasExplicitRunName ? maybeRunName : undefined;
  const rest = hasExplicitRunName ? restAfterMaybeRunName : argv.slice(1);
  const parsedOptions = parseRunArgs(rest);

  return {
    workflowId,
    ...(workflowRunName === undefined ? {} : { workflowRunName }),
    ...(parsedOptions?.input !== undefined ? { input: parsedOptions.input } : {}),
    ...(parsedOptions?.inputOverrides !== undefined
      ? { inputOverrides: parsedOptions.inputOverrides }
      : {}),
    ...(parsedOptions?.json === true ? { json: true } : {}),
  };
}
