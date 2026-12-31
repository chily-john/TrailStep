import { readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";

import {
  type authoring,
  clearCancellationMarker,
  findAnsweredParallelBranches,
  isBlockedWorkflowOutput,
  readCancellationMarker,
  runWorkflow,
} from "@trailstep/core";

import {
  type CliCommandContext,
  CliCommandError,
  CliUsageError,
  emitMachineSuccess,
} from "../../../command-contract/command-contract.js";
import {
  isNodeError,
  loadTrailStepProjectConfig,
  writeConfigScopeErrors,
} from "../../../project/config/config.js";
import { projectWorkspace, runDirectoryFor } from "../../../project/scope/scope.js";
import { resolveWorkflowReference } from "../../../workflows/resolution/resolution.js";
import { compositionFailureForResult } from "../../../workflows/saved-flows/saved-flows.js";
import {
  createTerminalEventLogger,
  findLatestPendingWait,
  readEventsForRun,
  readRunWorkflowRef,
  readWaitAnswerFile,
} from "../../observe/observe.js";
import { startContinueInBackground, statusFromEvents } from "./background-continue.js";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

export async function runBackgroundContinueMachine(
  runNameOrRunDir: string,
  context: CliCommandContext,
): Promise<number> {
  const result = await startContinueInBackground({
    runId: runNameOrRunDir,
    cwd: context.cwd,
    env: context.env,
    machineJson: true,
  });
  if (!result.resumed) {
    throw new CliCommandError(
      result.code ?? "continue_failed",
      result.error ?? "Continue did not start.",
      {
        details:
          result.details !== undefined
            ? result.details
            : {
                resumed: false,
                ...(result.runDir === undefined ? {} : { runDir: result.runDir }),
                ...(result.status === undefined ? {} : { status: result.status }),
              },
      },
    );
  }
  return emitMachineSuccess(context.io, result);
}

export async function runBackgroundContinueHuman(
  runNameOrRunDir: string,
  context: CliCommandContext,
): Promise<number> {
  const result = await startContinueInBackground({
    runId: runNameOrRunDir,
    cwd: context.cwd,
    env: context.env,
  });
  if (!result.resumed) {
    context.io.writeError(result.error ?? `Continue did not start: ${runNameOrRunDir}`);
    return 1;
  }
  context.io.writeLine(
    result.alreadyRunning
      ? `Continue already running: ${result.runDir ?? runNameOrRunDir}`
      : `Continue started: ${result.runDir ?? runNameOrRunDir} (status: ${result.status ?? "unknown"})`,
  );
  return 0;
}

export async function runContinueMachine(
  runNameOrRunDir: string,
  context: CliCommandContext,
): Promise<number> {
  const resolvedRun = await runDirectoryFor(runNameOrRunDir, context);
  const capturedLines: string[] = [];
  const capturedErrors: string[] = [];
  const exitCode = await continueWaitingRun(
    runNameOrRunDir,
    {
      ...context,
      io: {
        writeLine: (line) => capturedLines.push(line),
        writeError: (line) => capturedErrors.push(line),
      },
    },
    { machineJson: true },
  );
  if (exitCode !== 0) {
    const message = capturedErrors[0] ?? capturedLines[0] ?? "Continue failed.";
    throw new CliCommandError("continue_failed", message, {
      details: { runDir: resolvedRun.runDir },
    });
  }
  const events = await readEventsForRun(resolvedRun.runDir).catch(() => [] as readonly Event[]);
  return emitMachineSuccess(context.io, {
    resumed: true,
    runDir: resolvedRun.runDir,
    status: statusFromEvents(events),
  });
}

export async function continueWaitingRun(
  runNameOrRunDir: string,
  context: CliCommandContext,
  options: { readonly machineJson?: boolean } = {},
): Promise<number> {
  // Config, the workflow registry and run artifacts are project-root concerns; the agents keep
  // running in the invocation directory.
  const workspace = await projectWorkspace(context);
  const projectRoot = workspace.projectRoot;
  const resolvedRun = await runDirectoryFor(runNameOrRunDir, context);
  // Continuing a cancelled run consumes its pending cancellation: the marker is
  // cleared here (and again defensively inside runWorkflow) so the run resumes
  // from where it stopped instead of staying permanently bricked.
  if (await readCancellationMarker(resolvedRun.runDir)) {
    await clearCancellationMarker(resolvedRun.runDir);
    context.io.writeLine(`Cleared pending cancellation: ${basename(resolvedRun.runDir)}`);
  }
  const events = await readEventsForRun(resolvedRun.runDir);
  const startedEvent = events.find((event) => event.type === "workflow.started");
  if (!startedEvent) {
    throw new CliCommandError(
      "run_not_continuable",
      `Run has no workflow.started event: ${resolvedRun.runDir}`,
      { details: { runDir: resolvedRun.runDir } },
    );
  }

  const answeredBranches = await findAnsweredParallelBranches(resolvedRun.runDir, events);
  // Parallel tracks gate on answered branches (branch-aware), mirroring the
  // runtime's wait-continue handling: once a branch of a split track has its
  // answer artifact in place, the run resumes that branch. Runs without an
  // answered parallel branch keep the single pending-wait gate below.
  if (answeredBranches.length === 0) {
    const pendingWait = findLatestPendingWait(events);
    if (!pendingWait) {
      throw new CliCommandError(
        "run_not_waiting",
        `Run is not waiting: ${resolvedRun.runDir}. If this run failed, was cancelled, or was interrupted mid-step, recover with: trailstep retry <workflow-ref> <runName>`,
        { details: { runDir: resolvedRun.runDir } },
      );
    }

    if (!isCheckWait(pendingWait)) {
      const answerFile = readWaitAnswerFile(pendingWait);
      if (!answerFile) {
        throw new CliCommandError(
          "wait_not_answerable",
          `Pending wait ${String(pendingWait.payload.waitId ?? "<missing>")} has no answer artifact.`,
          {
            details: {
              runDir: resolvedRun.runDir,
              waitId: pendingWait.payload.waitId,
            },
          },
        );
      }

      try {
        await readFile(resolve(resolvedRun.runDir, answerFile), "utf8");
      } catch (error) {
        if (isNodeError(error) && error.code === "ENOENT") {
          context.io.writeLine(
            `Workflow still waiting: ${basename(resolvedRun.runDir)} (${String(
              pendingWait.payload.waitId ?? "<missing>",
            )})`,
          );
          context.io.writeLine(`Missing answer: ${answerFile}`);
          return 0;
        }
        throw error;
      }
    }
  }

  const workflowRef =
    (await readRunWorkflowRef(resolvedRun.runDir)) ?? readWorkflowRef(startedEvent);
  if (!workflowRef) {
    throw new CliCommandError(
      "continue_failed",
      `Run ${basename(resolvedRun.runDir)} does not record a workflowRef and cannot be continued.`,
      { details: { runDir: resolvedRun.runDir } },
    );
  }

  const projectConfig = await loadTrailStepProjectConfig(projectRoot, {
    homeDir: workspace.homeDir,
  });
  writeConfigScopeErrors(context.io, projectConfig.configErrors);
  const trailstepConfig = projectConfig.trailstepConfig;
  const resolvedWorkflow = await resolveContinueWorkflow(
    workflowRef,
    {
      cwd: workspace.invocationCwd,
      projectRoot,
      homeDir: workspace.homeDir,
    },
    resolvedRun.runDir,
  );
  if (!resolvedWorkflow) {
    throw new CliCommandError(
      "workflow_not_found",
      `Workflow not found for continue: ${workflowRef}. Run trailstep workflows to see available workflows.`,
      { details: { runDir: resolvedRun.runDir, workflowRef } },
    );
  }

  const terminalEventLogger = createTerminalEventLogger(context.io);
  const eventSink = (event: Event): void | Promise<void> => {
    terminalEventLogger(event);
    return context.eventSink?.(event);
  };
  const result = await runWorkflow({
    workflow: resolvedWorkflow.workflow,
    // `projectCwd` is where prompts and artifacts resolve; `cwd` is where agents run.
    projectCwd: projectRoot,
    cwd: context.cwd,
    eventSink,
    env: context.env,
    providerStderrMode: options.machineJson === true ? "capture" : "mirror",
    ...(context.processRunner === undefined ? {} : { processRunner: context.processRunner }),
    ...(context.workingAgentProcessRunner === undefined
      ? {}
      : { workingAgentProcessRunner: context.workingAgentProcessRunner }),
    ...(trailstepConfig === undefined ? {} : { trailstepConfig }),
    continue: { runDir: resolvedRun.runDir },
  });

  const compositionError = compositionFailureForResult(result, resolvedWorkflow.composition);
  if (compositionError !== undefined) {
    throw compositionError;
  }

  if (result.status === "success") {
    context.io.writeLine(
      isBlockedWorkflowOutput(result.output)
        ? `Workflow blocked: ${resolvedWorkflow.id} at ${result.runDir}`
        : `Workflow completed: ${resolvedWorkflow.id} at ${result.runDir}`,
    );
    return 0;
  }

  if (result.status === "waiting") {
    context.io.writeLine(`Workflow waiting: ${result.runId}`);
    context.io.writeLine("");
    context.io.writeLine(`Waiting for ${result.wait.waitId}:`);
    context.io.writeLine(`  ${result.wait.message}`);
    if (result.wait.retryAfterSeconds !== undefined) {
      context.io.writeLine(`  Retry after: ${result.wait.retryAfterSeconds}s`);
    }
    return 0;
  }

  if (result.status === "cancelled") {
    context.io.writeLine(`Workflow cancelled: ${result.runId}`);
    return 0;
  }

  throw new CliCommandError(
    "continue_failed",
    `Continue failed: ${resolvedWorkflow.id} at ${result.runDir}: ${result.failure.message}`,
    { details: { runDir: resolvedRun.runDir } },
  );
}

function isCheckWait(event: Event): boolean {
  return event.payload.kind === "check";
}

/**
 * Resolving a run's recorded workflowRef is part of continuing the run, not a
 * usage error of the continue invocation. Direct-file lookups throw
 * CliUsageError when the recorded source is missing/unsupported; surface that
 * as a typed continue_failed envelope so background continue, answer --continue
 * and MCP consumers keep one stable failure contract.
 */
async function resolveContinueWorkflow(
  workflowRef: string,
  options: Parameters<typeof resolveWorkflowReference>[1],
  runDir: string,
): Promise<Awaited<ReturnType<typeof resolveWorkflowReference>>> {
  try {
    return await resolveWorkflowReference(workflowRef, options);
  } catch (error) {
    if (error instanceof CliUsageError) {
      throw new CliCommandError("continue_failed", error.reason, {
        details: { runDir, workflowRef },
      });
    }
    throw error;
  }
}

function readWorkflowRef(startedEvent: Event): string | undefined {
  const workflowRef = startedEvent.payload.workflowRef;
  if (typeof workflowRef === "string" && workflowRef.length > 0) {
    return workflowRef;
  }

  return startedEvent.workflowId;
}
