import type { CliCommand, CliCommandContext } from "../../../command-contract/command-contract.js";
import { maybeWriteRunUpdateNotice } from "../../../notices/updates/updates.js";
import { parseRunInvocation } from "./parse-run-invocation.js";
import type { RunCommandArgs } from "./run-command.types.js";
import { executeWorkflowRun, prepareRunEnvironment } from "./run-execution.js";

export const runCommand: CliCommand<RunCommandArgs> = {
  name: "run",
  parseArgs(argv: readonly string[]): RunCommandArgs {
    return parseRunInvocation(argv);
  },
  async run(args: RunCommandArgs, context: CliCommandContext): Promise<number> {
    const machine = args.json === true;
    if (!machine) {
      await maybeWriteRunUpdateNotice(context);
    }
    const environment = await prepareRunEnvironment(context, { machine });
    return executeWorkflowRun({
      context,
      machine,
      environment,
      workflowRef: args.workflowId,
      ...(args.input === undefined ? {} : { inputSource: args.input }),
      ...(args.inputOverrides === undefined ? {} : { inputOverrides: args.inputOverrides }),
      ...(args.workflowRunName === undefined ? {} : { workflowRunName: args.workflowRunName }),
    });
  },
};
