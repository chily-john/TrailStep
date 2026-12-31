import {
  type authoring,
  clearCancellationMarker,
  isBlockedWorkflowOutput,
  isPlainObject,
  type PlainObject,
  type RunWorkflowTrackRetryOptions,
  readCancellationMarker,
  readRunEvents,
  runWorkflow,
  validateRunIdentifier,
} from "@trailstep/core";

import type { CliCommand, CliCommandContext } from "../../../command-contract/command-contract.js";
import { CliUsageError } from "../../../command-contract/command-contract.js";
import {
  loadTrailStepProjectConfig,
  writeConfigScopeErrors,
} from "../../../project/config/config.js";
import { promptSelect, promptText, promptYesNo } from "../../../project/prompts/prompts.js";
import { projectWorkspace } from "../../../project/scope/scope.js";
import { resolveWorkflowReference } from "../../../workflows/resolution/resolution.js";
import { compositionFailureForResult } from "../../../workflows/saved-flows/saved-flows.js";
import { createTerminalEventLogger, writeRunWorkflowRef } from "../../observe/observe.js";
import { listEligibleRetryRuns } from "./eligible-retry-runs.js";
import { parseRetryInvocation } from "./parse-retry-invocation.js";
import type { RetryCommandArgs } from "./retry-command.types.js";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

export const retryCommand: CliCommand<RetryCommandArgs> = {
  name: "retry",
  parseArgs(argv: readonly string[]): RetryCommandArgs {
    return parseRetryInvocation(argv);
  },
  async run(args: RetryCommandArgs, context: CliCommandContext): Promise<number> {
    const { cwd, io } = context;
    // Config, the workflow registry and run artifacts are project-root concerns; the agents keep
    // running in the invocation directory.
    const workspace = await projectWorkspace(context);
    const projectRoot = workspace.projectRoot;
    const runsRoot = workspace.runsRoot;
    let retryTarget: {
      readonly workflowId: string;
      readonly workflowRunName: string;
      readonly fresh: boolean;
      readonly track?: RunWorkflowTrackRetryOptions;
    };
    try {
      retryTarget =
        args.mode === "interactive"
          ? {
              ...(await selectInteractiveRetryTarget(context, projectRoot, runsRoot)),
              fresh: false,
            }
          : {
              workflowId: args.workflowId,
              workflowRunName: args.workflowRunName,
              fresh: args.fresh,
              ...trackRetryOption(args.filter),
            };
    } catch (error) {
      if (error instanceof NoEligibleRetryRuns) {
        return 0;
      }

      throw error;
    }
    // Retry is a mutating entry point: validate the run name before reading or
    // appending anything. The old direct `join` let `.staging`, traversal
    // paths and Windows dot/space aliases reach the event trail.
    const targetRunDir = (
      await validateRunIdentifier(retryTarget.workflowRunName, {
        cwd: projectRoot,
        runsRoot,
        access: "mutate",
        form: "name",
      })
    ).runDir;
    const projectConfig = await loadTrailStepProjectConfig(projectRoot, {
      homeDir: workspace.homeDir,
    });
    writeConfigScopeErrors(io, projectConfig.configErrors);
    const trailstepConfig = projectConfig.trailstepConfig;
    const resolvedWorkflow = await resolveWorkflowReference(retryTarget.workflowId, {
      cwd: workspace.invocationCwd,
      projectRoot,
      homeDir: workspace.homeDir,
    });

    if (!resolvedWorkflow) {
      io.writeError(
        `Workflow not found: ${retryTarget.workflowId}. Run trailstep workflows to see available workflows.`,
      );
      return 1;
    }

    const bufferedLines: string[] = [];
    const terminalEventLogger = createTerminalEventLogger({
      writeLine: (line) => bufferedLines.push(line),
      writeError: (line) => io.writeError(line),
    });
    const flushBufferedLines = (): void => {
      for (const line of bufferedLines.splice(0)) {
        io.writeLine(line);
      }
    };
    const eventSink = (event: Event): void | Promise<void> => {
      terminalEventLogger(event);
      return context.eventSink?.(event);
    };

    const sharedRunOptions = {
      workflow: resolvedWorkflow.workflow,
      // `projectCwd` is where prompts and artifacts resolve; `cwd` is where agents run.
      projectCwd: projectRoot,
      cwd,
      eventSink,
      env: context.env,
      runsRoot,
      ...(context.processRunner === undefined ? {} : { processRunner: context.processRunner }),
      ...(context.workingAgentProcessRunner === undefined
        ? {}
        : { workingAgentProcessRunner: context.workingAgentProcessRunner }),
      ...(trailstepConfig === undefined ? {} : { trailstepConfig }),
    };

    // Retrying consumes a pending cancellation the same way continuing does:
    // the marker is a pending request, so the retried run is not cancelled
    // again by the request it is replacing.
    if (await readCancellationMarker(targetRunDir)) {
      await clearCancellationMarker(targetRunDir);
      bufferedLines.push(`Cleared pending cancellation: ${retryTarget.workflowRunName}`);
    }

    const result = retryTarget.fresh
      ? await runWorkflow({
          ...sharedRunOptions,
          input: await readOriginalInput(targetRunDir),
          runName: retryTarget.workflowRunName,
        })
      : await runWorkflow({
          ...sharedRunOptions,
          retry: {
            runDir: targetRunDir,
            kind: "manual",
            ...(retryTarget.track === undefined ? {} : { track: retryTarget.track }),
          },
        });

    const compositionError = compositionFailureForResult(result, resolvedWorkflow.composition);

    if (retryTarget.fresh) {
      await writeRunWorkflowRef(result.runDir, retryTarget.workflowId);
    }
    if (compositionError !== undefined) {
      throw compositionError;
    }

    flushBufferedLines();

    if (result.status === "success") {
      io.writeLine(
        isBlockedWorkflowOutput(result.output)
          ? `Workflow blocked: ${resolvedWorkflow.id} at ${result.runDir}`
          : `Workflow completed: ${resolvedWorkflow.id} at ${result.runDir}`,
      );
      return 0;
    }

    if (result.status === "waiting") {
      io.writeLine(`Workflow waiting: ${resolvedWorkflow.id} at ${result.runDir}`);
      return 0;
    }

    if (result.status === "cancelled") {
      io.writeLine(`Workflow cancelled: ${resolvedWorkflow.id} at ${result.runDir}`);
      return 0;
    }

    io.writeError(
      `Retry failed: ${resolvedWorkflow.id} at ${result.runDir}: ${result.failure.message}`,
    );
    return 1;
  },
};

async function selectInteractiveRetryTarget(
  context: CliCommandContext,
  projectRoot: string,
  runsRoot: string,
): Promise<{
  readonly workflowId: string;
  readonly workflowRunName: string;
}> {
  const usageHint =
    "An explicit retry target is required in non-interactive mode. Expected trailstep retry <workflow-ref> <runName>.";
  if (context.prompts === undefined) {
    throw new CliUsageError(usageHint);
  }

  const eligibleRuns = await listEligibleRetryRuns({
    cwd: projectRoot,
    runsRoot,
  });
  if (eligibleRuns.length === 0) {
    context.io.writeLine("No eligible failed runs found to retry.");
    return Promise.reject(new NoEligibleRetryRuns());
  }

  const choices = eligibleRuns.map((run) => run.label);
  const selectedLabel = await promptSelect(
    "Select a failed run to retry",
    choices,
    context.prompts,
    usageHint,
  );
  const selectedRun = eligibleRuns.find((run) => run.label === selectedLabel);
  if (!selectedRun) {
    throw new CliUsageError(`Invalid retry selection: ${selectedLabel}`);
  }

  const confirmed = await promptYesNo(
    `Retry run ${selectedRun.runId} for workflow ${selectedRun.workflowId}?`,
    context.prompts,
    usageHint,
  );
  if (!confirmed) {
    context.io.writeLine("Retry cancelled.");
    return Promise.reject(new NoEligibleRetryRuns());
  }

  const workflowId =
    selectedRun.workflowRef ??
    (await promptText(
      `Workflow ref for run ${selectedRun.runId}`,
      undefined,
      context.prompts,
      "Workflow ref is required to retry runs created before workflow refs were persisted.",
    ));

  return { workflowId, workflowRunName: selectedRun.runId };
}

function trackRetryOption(
  filter: Extract<RetryCommandArgs, { readonly mode: "explicit" }>["filter"],
): { readonly track?: RunWorkflowTrackRetryOptions } {
  if (filter.mode === "default") {
    return {};
  }
  if (filter.mode === "failed-only") {
    return { track: { mode: "failed-only" } };
  }
  return { track: { mode: "branch", branchId: filter.branchId } };
}

async function readOriginalInput(runDir: string): Promise<PlainObject> {
  const events = await readRunEvents(runDir);
  const startedEvent = events.find((event) => event.type === "workflow.started");
  const input = startedEvent?.payload.input;
  if (!isPlainObject(input)) {
    throw new CliUsageError(`Run ${runDir} does not record an object workflow input for --fresh.`);
  }
  return input;
}

class NoEligibleRetryRuns extends Error {}
