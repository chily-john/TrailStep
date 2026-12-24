import type { CliCommand, CliCommandContext } from "../../../command-contract/command-contract.js";
import { CliUsageError } from "../../../command-contract/command-contract.js";
import { projectWorkspace } from "../../../project/scope/scope.js";
import { resolveWorkflowReference } from "../../../workflows/resolution/resolution.js";
import { inputTemplateForWorkflow } from "../../input/input.js";

interface InputTemplateArgs {
  readonly workflowId: string;
}

export const inputTemplateCommand: CliCommand<InputTemplateArgs> = {
  name: "input-template",
  parseArgs(argv) {
    if (argv.length !== 2 || argv[0] !== "input-template") {
      throw new CliUsageError("Usage: trailstep input-template <workflow-ref>");
    }
    return { workflowId: argv[1] as string };
  },
  async run(args: InputTemplateArgs, context: CliCommandContext): Promise<number> {
    const workspace = await projectWorkspace(context);
    const resolvedWorkflow = await resolveWorkflowReference(args.workflowId, {
      cwd: workspace.invocationCwd,
      projectRoot: workspace.projectRoot,
      homeDir: workspace.homeDir,
    });

    if (!resolvedWorkflow) {
      context.io.writeError(
        `Workflow not found: ${args.workflowId}. Run trailstep workflows to see available workflows.`,
      );
      return 1;
    }

    context.io.writeLine(
      JSON.stringify(inputTemplateForWorkflow(resolvedWorkflow.workflow), null, 2),
    );
    return 0;
  },
};
