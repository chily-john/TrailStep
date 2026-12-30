import type { CliCommand, CliCommandContext } from "../../../command-contract/command-contract.js";
import { CliUsageError } from "../../../command-contract/command-contract.js";
import { projectWorkspace } from "../../../project/scope/scope.js";
import {
  isWorkflowNotFoundError,
  type ResolveWorkflowReferenceOptions,
  resolveWorkflowReference,
  workflowNotFoundRecovery,
} from "../../../workflows/resolution/resolution.js";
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
    const resolveOptions: ResolveWorkflowReferenceOptions = {
      cwd: workspace.invocationCwd,
      projectRoot: workspace.projectRoot,
      homeDir: workspace.homeDir,
    };
    let resolvedWorkflow: Awaited<ReturnType<typeof resolveWorkflowReference>>;
    try {
      resolvedWorkflow = await resolveWorkflowReference(args.workflowId, resolveOptions);
    } catch (error) {
      if (!isWorkflowNotFoundError(error)) {
        throw error;
      }
      return reportWorkflowNotFound(
        args.workflowId,
        error instanceof Error ? error.message : undefined,
        resolveOptions,
        context,
      );
    }

    if (!resolvedWorkflow) {
      return reportWorkflowNotFound(args.workflowId, undefined, resolveOptions, context);
    }

    context.io.writeLine(
      JSON.stringify(inputTemplateForWorkflow(resolvedWorkflow.workflow), null, 2),
    );
    return 0;
  },
};

async function reportWorkflowNotFound(
  workflowId: string,
  reason: string | undefined,
  resolveOptions: ResolveWorkflowReferenceOptions,
  context: CliCommandContext,
): Promise<number> {
  const recovery = await workflowNotFoundRecovery(workflowId, resolveOptions);
  context.io.writeError(reason ?? `Workflow not found: ${workflowId}.`);
  if (recovery.suggestions.length > 0) {
    context.io.writeError(`Suggestions: ${recovery.suggestions.join(", ")}`);
  }
  context.io.writeError(recovery.hint);
  return 1;
}
