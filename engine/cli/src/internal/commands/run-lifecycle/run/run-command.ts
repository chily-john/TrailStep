import type { authoring, PlainObject } from "@trailstep/core";
import { coerceScalarStrings, runWorkflow } from "@trailstep/core";

import {
  type CliCommand,
  type CliCommandContext,
  CliCommandError,
  CliUsageError,
  emitMachineSuccess,
} from "../../../command-contract/command-contract.js";
import { maybeWriteRunUpdateNotice } from "../../../notices/updates/updates.js";
import {
  loadTrailStepProjectConfig,
  writeConfigScopeErrors,
} from "../../../project/config/config.js";
import { projectScope } from "../../../project/scope/scope.js";
import {
  type ResolveWorkflowReferenceOptions,
  resolveWorkflowReference,
  suggestWorkflowReferences,
  WorkflowResolutionError,
} from "../../../workflows/resolution/resolution.js";
import {
  applyInputOverrides,
  inputTemplateForWorkflow,
  loadJsonInput,
  workflowInputValidator,
} from "../../input/input.js";
import { createTerminalEventLogger, writeRunWorkflowRef } from "../../observe/observe.js";
import { generateRunName } from "./generate-run-name.js";
import { parseRunInvocation } from "./parse-run-invocation.js";
import type { RunCommandArgs } from "./run-command.types.js";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

type Workflow<
  TInput extends Record<string, unknown> = Record<string, unknown>,
  TOutput extends Record<string, unknown> = Record<string, unknown>,
> = authoring.Workflow<TInput, TOutput>;

export const runCommand: CliCommand<RunCommandArgs> = {
  name: "run",
  parseArgs(argv: readonly string[]): RunCommandArgs {
    return parseRunInvocation(argv);
  },
  async run(args: RunCommandArgs, context: CliCommandContext): Promise<number> {
    const { cwd, io } = context;
    const machine = args.json === true;
    if (!machine) {
      await maybeWriteRunUpdateNotice(context);
    }
    const baseInput = await loadJsonInput(args.input, cwd);
    // The project root decides where config, the workflow registry and run artifacts live.
    // `cwd` stays the execution directory the agents run in.
    const scope = await projectScope(context);
    const projectRoot = scope.projectRoot;
    const projectConfig = await loadTrailStepProjectConfig(projectRoot, {
      homeDir: context.homeDir,
    });
    if (!machine) {
      writeConfigScopeErrors(io, projectConfig.configErrors);
    }
    const trailstepConfig = projectConfig.trailstepConfig;
    const resolveOptions: ResolveWorkflowReferenceOptions = {
      cwd,
      projectRoot,
      ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
    };
    let resolvedWorkflow: Awaited<ReturnType<typeof resolveWorkflowReference>>;
    try {
      resolvedWorkflow = await resolveWorkflowReference(args.workflowId, resolveOptions);
    } catch (error) {
      if (machine && isWorkflowNotFoundError(error)) {
        throw await workflowNotFoundError(args.workflowId, resolveOptions);
      }
      throw error;
    }

    if (!resolvedWorkflow) {
      if (machine) {
        throw await workflowNotFoundError(args.workflowId, resolveOptions);
      }
      io.writeError(
        `Workflow not found: ${args.workflowId}. Run trailstep workflows to see available workflows.`,
      );
      return 1;
    }

    const input = applyInputOverrides(baseInput, args.inputOverrides, resolvedWorkflow.workflow);
    validateWorkflowInput(resolvedWorkflow.workflow, input);

    const terminalEventLogger = machine ? undefined : createTerminalEventLogger(io);
    const eventSink = (event: Event): void | Promise<void> => {
      if (terminalEventLogger !== undefined) {
        terminalEventLogger(event);
      }
      return context.eventSink?.(event);
    };

    const sharedRunOptions = {
      workflow: resolvedWorkflow.workflow,
      // `projectCwd` is where prompts and artifacts resolve; `cwd` is where agents run.
      projectCwd: projectRoot,
      cwd,
      runsRoot: scope.runsRoot,
      eventSink,
      env: context.env,
      ...(context.processRunner === undefined ? {} : { processRunner: context.processRunner }),
      ...(context.workingAgentProcessRunner === undefined
        ? {}
        : { workingAgentProcessRunner: context.workingAgentProcessRunner }),
      ...(trailstepConfig === undefined ? {} : { trailstepConfig }),
    };

    const workflowRunName =
      args.workflowRunName ??
      generateRunName({
        workflowRef: resolvedWorkflow.workflowRef,
        now: context.runNameClock,
        randomSuffix: context.runNameRandomSuffix,
      });

    const result = await runWorkflow({
      ...sharedRunOptions,
      input: input ?? {},
      runName: workflowRunName,
    });

    await writeRunWorkflowRef(result.runDir, args.workflowId);

    if (machine) {
      if (result.status === "failure") {
        throw new CliCommandError(result.failure.code, result.failure.message, {
          details: result.failure.details,
        });
      }
      return emitMachineSuccess(io, {
        runId: result.runId,
        runDir: result.runDir,
        status: "started",
        workflow: args.workflowId,
      });
    }

    if (result.status === "success") {
      io.writeLine(`Workflow completed: ${resolvedWorkflow.id} at ${result.runDir}`);
      return 0;
    }

    if (result.status === "waiting") {
      io.writeLine(`Workflow waiting: ${result.runId}`);
      io.writeLine("");
      io.writeLine(`Waiting for ${result.wait.waitId}:`);
      io.writeLine(`  ${result.wait.message}`);
      if (result.wait.retryAfterSeconds !== undefined) {
        io.writeLine(`  Retry after: ${result.wait.retryAfterSeconds}s`);
      }
      io.writeLine("");
      if (result.wait.kind === "check") {
        io.writeLine("Continue check with:");
        io.writeLine(`  trailstep continue ${result.runId}`);
      } else {
        io.writeLine("Answer with:");
        io.writeLine(
          `  trailstep answer ${result.runId} ${result.wait.waitId} --json '{"approved":true}'`,
        );
      }
      return 0;
    }

    if (result.status === "cancelled") {
      io.writeLine(`Workflow cancelled: ${result.runId}`);
      return 0;
    }

    io.writeError(
      `Workflow failed: ${resolvedWorkflow.id} at ${result.runDir}: ${result.failure.message}`,
    );
    return 1;
  },
};

function validateWorkflowInput(workflow: Workflow, input: PlainObject): void {
  const inputSchema = workflowInputValidator(workflow);
  if (inputSchema === undefined) {
    return;
  }
  // Match core's shared workflow-input semantics: coerce stringified scalars
  // before validating, and route custom schemas through their own validator.
  const inputSchemaJson = inputSchema.jsonSchema as Record<string, unknown> | undefined;
  const coerced = coerceScalarStrings(input, inputSchemaJson);
  const diagnostics = inputSchema.diagnostics(coerced);
  if (diagnostics.length === 0) {
    return;
  }
  const summary = diagnostics
    .map((diagnostic) => `${diagnostic.path} ${diagnostic.message}`)
    .join("; ");
  throw new CliCommandError(
    "validation_failed",
    `Workflow input failed schema validation: ${summary}`,
    {
      details: {
        diagnostics,
        inputSchema: inputSchemaJson ?? null,
        exampleInput: inputTemplateForWorkflow(workflow),
      },
    },
  );
}

async function workflowNotFoundError(
  rawRef: string,
  options: ResolveWorkflowReferenceOptions,
): Promise<CliCommandError> {
  const matches = await suggestWorkflowReferences(rawRef, options);
  const hint = "Run trailstep workflows to see available workflows.";
  return new CliCommandError("workflow_not_found", `Workflow not found: ${rawRef}. ${hint}`, {
    details: { suggestions: [...matches, hint] },
  });
}

function isWorkflowNotFoundError(error: unknown): boolean {
  if (error instanceof WorkflowResolutionError) {
    return /not found|Missing workflow export/iu.test(error.message);
  }
  if (error instanceof CliUsageError) {
    return /^Direct workflow (?:file|source) not found:/u.test(error.reason);
  }
  return false;
}
