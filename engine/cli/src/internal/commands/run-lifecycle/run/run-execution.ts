import type { authoring, PlainObject } from "@trailstep/core";
import {
  authoring as coreAuthoring,
  isBlockedWorkflowOutput,
  readWaitRequest,
  runWorkflow,
  schemaExampleForSchema,
} from "@trailstep/core";

import { quoteShellArgument } from "../../../agents/mcp/invocation/invocation.js";

import {
  type CliCommandContext,
  CliCommandError,
  emitMachineSuccess,
} from "../../../command-contract/command-contract.js";
import {
  loadTrailStepProjectConfig,
  writeConfigScopeErrors,
} from "../../../project/config/config.js";
import { projectWorkspace } from "../../../project/scope/scope.js";
import { runStorageLifecycleIfDue } from "../../../project/storage-lifecycle/storage-lifecycle.js";
import {
  isWorkflowNotFoundError,
  type ResolvedWorkflowReference,
  type ResolveWorkflowReferenceOptions,
  resolveWorkflowReference,
  workflowNotFoundCommandError,
} from "../../../workflows/resolution/resolution.js";
import {
  compositionFailureForResult,
  validateCompositionRunInput,
} from "../../../workflows/saved-flows/saved-flows.js";
import {
  applyInputOverrides,
  type InputOverride,
  type InputSource,
  loadJsonInput,
  workflowInputFailure,
} from "../../input/input.js";
import { createTerminalEventLogger, writeRunWorkflowRef } from "../../observe/observe.js";
import { generateRunName } from "./generate-run-name.js";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

export interface RunEnvironment {
  readonly workspace: Awaited<ReturnType<typeof projectWorkspace>>;
  readonly projectRoot: string;
  readonly resolveOptions: ResolveWorkflowReferenceOptions;
  readonly config: Awaited<ReturnType<typeof loadTrailStepProjectConfig>>;
}

/**
 * Shared pre-run environment for `run` and `pipe`: workspace/project root,
 * layered project config and the shared workflow resolver options. Human
 * config-scope errors are written here once; machine runs keep stderr quiet.
 */
export async function prepareRunEnvironment(
  context: CliCommandContext,
  options: { readonly machine?: boolean } = {},
): Promise<RunEnvironment> {
  const workspace = await projectWorkspace(context);
  const projectRoot = workspace.projectRoot;
  const config = await loadTrailStepProjectConfig(projectRoot, {
    homeDir: workspace.homeDir,
  });
  if (options.machine !== true) {
    writeConfigScopeErrors(context.io, config.configErrors);
  }
  return {
    workspace,
    projectRoot,
    resolveOptions: {
      cwd: workspace.invocationCwd,
      projectRoot,
      homeDir: workspace.homeDir,
    },
    config,
  };
}

export interface ExecuteWorkflowRunOptions {
  readonly context: CliCommandContext;
  readonly machine: boolean;
  readonly environment: RunEnvironment;
  /** Canonical workflow ref persisted to workflow-ref.json and reported on success. */
  readonly workflowRef: string;
  /** Ref passed to the shared resolver. Defaults to workflowRef. */
  readonly resolveRef?: string;
  readonly inputSource?: InputSource;
  readonly inputOverrides?: readonly InputOverride[];
  /** Already-loaded/overridden input (pipe validates before a possible --save). */
  readonly resolvedInput?: PlainObject;
  readonly workflowRunName?: string;
  readonly resolvedWorkflow?: ResolvedWorkflowReference;
  readonly machineExtras?: Readonly<Record<string, unknown>>;
}

/**
 * Single run execution seam shared by `run` and `pipe`: resolve, validate,
 * run durably, apply the shared composition failure wrapper, persist the
 * workflow ref and render machine/human output.
 */
export async function executeWorkflowRun(options: ExecuteWorkflowRunOptions): Promise<number> {
  const { context, machine, environment } = options;
  const { cwd, io } = context;
  const { projectRoot, resolveOptions, workspace } = environment;
  const trailstepConfig = environment.config.trailstepConfig;

  const baseInput =
    options.resolvedInput === undefined ? await loadJsonInput(options.inputSource, cwd) : undefined;

  const resolveRef = options.resolveRef ?? options.workflowRef;
  let resolvedWorkflow = options.resolvedWorkflow;
  if (resolvedWorkflow === undefined) {
    try {
      resolvedWorkflow = await resolveWorkflowReference(resolveRef, resolveOptions);
    } catch (error) {
      if (machine && isWorkflowNotFoundError(error)) {
        throw await workflowNotFoundCommandError(resolveRef, resolveOptions);
      }
      throw error;
    }
    if (resolvedWorkflow === undefined) {
      if (machine) {
        throw await workflowNotFoundCommandError(resolveRef, resolveOptions);
      }
      io.writeError(
        `Workflow not found: ${resolveRef}. Run trailstep workflows to see available workflows.`,
      );
      return 1;
    }
  }

  const input =
    options.resolvedInput !== undefined
      ? options.resolvedInput
      : applyInputOverrides(baseInput ?? {}, options.inputOverrides, resolvedWorkflow.workflow);

  const inputFailure = workflowInputFailure(resolvedWorkflow.workflow, input);
  if (inputFailure !== undefined) {
    throw new CliCommandError("validation_failed", inputFailure.message, {
      details: inputFailure.details,
    });
  }
  validateCompositionRunInput(resolvedWorkflow.workflow, input);

  await runStorageLifecycleIfDue({
    projectRoot,
    entry: "run",
    runsRoot: workspace.runsRoot,
    homeDir: workspace.homeDir,
    warn: machine ? () => undefined : (line) => io.writeError(line),
  });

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
    runsRoot: workspace.runsRoot,
    eventSink,
    env: context.env,
    providerStderrMode: machine ? ("capture" as const) : ("mirror" as const),
    ...(context.processRunner === undefined ? {} : { processRunner: context.processRunner }),
    ...(context.workingAgentProcessRunner === undefined
      ? {}
      : { workingAgentProcessRunner: context.workingAgentProcessRunner }),
    ...(trailstepConfig === undefined ? {} : { trailstepConfig }),
  };

  const workflowRunName =
    options.workflowRunName ??
    generateRunName({
      workflowRef: resolvedWorkflow.workflowRef,
      now: context.runNameClock,
      randomSuffix: context.runNameRandomSuffix,
    });

  const result = await runWorkflow({
    ...sharedRunOptions,
    input,
    runName: workflowRunName,
  });

  const compositionError = compositionFailureForResult(result, resolvedWorkflow.composition);
  await writeRunWorkflowRef(result.runDir, options.workflowRef);
  if (compositionError !== undefined) {
    throw compositionError;
  }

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
      workflow: options.workflowRef,
      ...(options.machineExtras ?? {}),
    });
  }

  if (result.status === "success") {
    io.writeLine(
      isBlockedWorkflowOutput(result.output)
        ? `Workflow blocked: ${resolvedWorkflow.id} at ${result.runDir}`
        : `Workflow completed: ${resolvedWorkflow.id} at ${result.runDir}`,
    );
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
        await waitAnswerHint({
          runDir: result.runDir,
          runId: result.runId,
          waitId: result.wait.waitId,
          requestFile: result.wait.artifactPaths.requestFile,
        }),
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
}

const WAIT_ANSWER_PLACEHOLDER_JSON = "'<schema-valid JSON object>'";

async function waitAnswerHint(options: {
  readonly runDir: string;
  readonly runId: string;
  readonly waitId: string;
  readonly requestFile: unknown;
}): Promise<string> {
  const prefix = `  trailstep answer ${options.runId} ${options.waitId} --json `;
  const placeholder = `${prefix}${WAIT_ANSWER_PLACEHOLDER_JSON}`;
  if (typeof options.requestFile !== "string") {
    return placeholder;
  }
  try {
    const read = await readWaitRequest({
      runDir: options.runDir,
      requestFile: options.requestFile,
    });
    if (read.status !== "found") {
      return placeholder;
    }
    const schema = read.request.outputSchema;
    const example = schemaExampleForSchema(schema);
    if (example === undefined) {
      return placeholder;
    }
    // Validate through the same jsonSchema validator persistWaitAnswer uses.
    const diagnostics = coreAuthoring.jsonSchema<PlainObject>(schema).diagnostics(example);
    if (diagnostics.length > 0) {
      return placeholder;
    }
    return `${prefix}${quoteShellArgument(JSON.stringify(example))}`;
  } catch {
    return placeholder;
  }
}
