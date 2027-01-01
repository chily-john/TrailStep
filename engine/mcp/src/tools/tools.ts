/**
 * Front door for the fixed seven-tool MCP surface and its dispatch contract.
 *
 * `@trailstep/mcp` is a thin wrapper: every tool spawns the CLI machine
 * contract — `trailstep workflows list/describe --json`,
 * `trailstep watch <runId> --json ...`, `trailstep ps --json`,
 * `trailstep answer --machine-json`, and
 * `trailstep continue --background --machine-json`. No tool owns state
 * classification, resolution, cursor persistence, or watch semantics.
 */
import path from "node:path";

import { trstDescribeWorkflow, trstListWorkflows } from "./discovery.js";
import { trstAnswer, trstResume } from "./run_control.js";
import { runWorkflowTool } from "./run_workflow.js";
import { MCP_TOOL_NAMES } from "./tool_definitions.js";
import { errorEnvelope, ToolReportError } from "./tool_result.js";
import { type TrstWatchProgress, trst_watch, trstListRuns } from "./trst_watch.js";

export {
  GENERIC_MCP_TOOL_DEFINITIONS,
  GENERIC_MCP_TOOL_NAMES,
  INSTRUCTIONS_FALLBACK,
  INSTRUCTIONS_RESOURCE_URI,
  MCP_SERVER_DESCRIPTION,
  MCP_TOOL_NAMES,
  type McpToolDefinition,
  PROJECT_RESOURCE_URI,
  SERVER_INSTRUCTIONS,
} from "./tool_definitions.js";

export interface CallToolExtra {
  readonly signal: AbortSignal;
  readonly _meta?: { readonly progressToken?: string | number };
  readonly sendNotification: (notification: {
    readonly method: "notifications/progress";
    readonly params: {
      readonly progressToken: string | number;
      readonly progress: number;
      readonly total?: number;
      readonly message?: string;
    };
  }) => Promise<void>;
}

function createProgressEmitter(
  extra: CallToolExtra,
  progressToken: string | number,
  totalWaitMs: number | undefined,
): (progress: TrstWatchProgress) => void {
  let lastProgressSeconds = 0;
  let disabled = false;

  return (progress) => {
    if (disabled || extra.signal.aborted) {
      return;
    }
    const elapsedSeconds = Math.max(lastProgressSeconds, progress.elapsedMs / 1000);
    lastProgressSeconds = elapsedSeconds;
    const total =
      totalWaitMs === undefined ? undefined : Math.max(0, Math.round(totalWaitMs / 1000));
    try {
      void extra
        .sendNotification({
          method: "notifications/progress",
          params: {
            progressToken,
            progress: elapsedSeconds,
            ...(total === undefined ? {} : { total }),
            message: progressMessage(progress),
          },
        })
        .catch(() => {
          disabled = true;
        });
    } catch {
      disabled = true;
    }
  };
}

function progressMessage(progress: TrstWatchProgress): string {
  const step = progress.step === undefined ? undefined : collapseToOneLine(progress.step);
  return step === undefined ? `state=${progress.state}` : `state=${progress.state} step=${step}`;
}

function collapseToOneLine(value: string): string | undefined {
  const stripped = value.replace(/^[\s\p{Cc}]+|[\s\p{Cc}]+$/gu, "");
  if (stripped === "") {
    return undefined;
  }
  const collapsed = stripped.replace(/[\s\p{Cc}]+/gu, "-");
  return collapsed.length > 80 ? `${collapsed.slice(0, 77)}...` : collapsed;
}

export function toolError(text: string): {
  content: { type: "text"; text: string }[];
  isError: true;
} {
  return {
    content: [{ type: "text" as const, text }],
    isError: true,
  };
}

interface ToolDispatchContext {
  readonly projectDir: string;
  readonly extra: CallToolExtra;
  readonly watchProgressIntervalMs?: number;
  readonly homeDir?: string;
}

interface ToolDispatchOptions extends ToolDispatchContext {
  readonly cwd: string;
}

export async function dispatchGenericTool(
  name: string,
  args: Record<string, unknown>,
  context: ToolDispatchContext,
): Promise<Record<string, unknown>> {
  const cwd =
    typeof args.project === "string" && args.project.trim() !== ""
      ? path.resolve(args.project)
      : context.projectDir;
  const options: ToolDispatchOptions = { ...context, cwd };
  switch (name) {
    case MCP_TOOL_NAMES.listWorkflows:
      return await dispatchListWorkflows(args, options);
    case MCP_TOOL_NAMES.describeWorkflow:
      return await dispatchDescribeWorkflow(args, options);
    case MCP_TOOL_NAMES.runWorkflow:
      return await dispatchRunWorkflow(args, options);
    case MCP_TOOL_NAMES.listRuns:
      return await dispatchListRuns(args, options);
    case MCP_TOOL_NAMES.watch:
      return await dispatchWatch(args, options);
    case MCP_TOOL_NAMES.answer:
      return await dispatchAnswer(args, options);
    case MCP_TOOL_NAMES.resume:
      return await dispatchResume(args, options);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function dispatchListWorkflows(
  args: Record<string, unknown>,
  context: ToolDispatchOptions,
): Promise<Record<string, unknown>> {
  const detail = args.detail;
  if (detail !== undefined && detail !== "brief" && detail !== "full") {
    throw new ToolReportError(
      errorEnvelope("usage_error", '`detail` must be "brief" or "full" when provided.'),
    );
  }
  if (args.query !== undefined && typeof args.query !== "string") {
    throw new ToolReportError(
      errorEnvelope("usage_error", "`query` must be a string when provided."),
    );
  }
  if (args.tag !== undefined && typeof args.tag !== "string") {
    throw new ToolReportError(
      errorEnvelope("usage_error", "`tag` must be a string when provided."),
    );
  }
  if (args.cursor !== undefined && typeof args.cursor !== "string") {
    throw new ToolReportError(
      errorEnvelope("usage_error", "`cursor` must be a string when provided."),
    );
  }
  if (
    args.limit !== undefined &&
    typeof args.limit !== "number" &&
    typeof args.limit !== "string"
  ) {
    throw new ToolReportError(errorEnvelope("usage_error", "`limit` must be a positive integer."));
  }
  return await trstListWorkflows({
    ...(typeof args.query === "string" ? { query: args.query } : {}),
    ...(typeof args.tag === "string" ? { tag: args.tag } : {}),
    ...(typeof args.limit === "number" || typeof args.limit === "string"
      ? { limit: args.limit }
      : {}),
    ...(typeof args.cursor === "string" ? { cursor: args.cursor } : {}),
    ...(detail === "brief" || detail === "full" ? { detail } : {}),
    cwd: context.cwd,
    ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
  });
}

async function dispatchDescribeWorkflow(
  args: Record<string, unknown>,
  context: ToolDispatchOptions,
): Promise<Record<string, unknown>> {
  const ref = readOptionalString(args.ref);
  if (ref === undefined) {
    throw new ToolReportError(errorEnvelope("usage_error", "`ref` must be a non-empty string."));
  }
  return await trstDescribeWorkflow({
    ref,
    cwd: context.cwd,
    ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
  });
}

async function dispatchRunWorkflow(
  args: Record<string, unknown>,
  context: ToolDispatchOptions,
): Promise<Record<string, unknown>> {
  const workflow = readOptionalString(args.workflow);
  if (workflow === undefined) {
    throw new ToolReportError(
      errorEnvelope("usage_error", "`workflow` must be a non-empty string."),
    );
  }
  if (
    args.input !== undefined &&
    (typeof args.input !== "object" || args.input === null || Array.isArray(args.input))
  ) {
    throw new ToolReportError(errorEnvelope("usage_error", "`input` must be a JSON object."));
  }
  const result = await runWorkflowTool({
    workflowRef: workflow,
    ...(args.input === undefined ? {} : { input: args.input }),
    cwd: context.cwd,
    ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
  });
  if (result.status === "failed") {
    const error = result.error;
    throw new ToolReportError({
      error: {
        code: error.code,
        message: error.message,
        details: error.details ?? {},
      },
    });
  }
  return {
    runId: result.runId,
    runDir: result.runDir,
    status: result.status,
    workflow,
  };
}

async function dispatchListRuns(
  args: Record<string, unknown>,
  context: ToolDispatchOptions,
): Promise<Record<string, unknown>> {
  if (args.all !== undefined && typeof args.all !== "boolean") {
    throw new ToolReportError(
      errorEnvelope("usage_error", "trst_list_runs: `all` must be a boolean when provided."),
    );
  }
  try {
    return await trstListRuns({
      ...(args.all === true ? { all: true } : {}),
      cwd: context.cwd,
      ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
    });
  } catch (error) {
    if (error instanceof ToolReportError) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new ToolReportError(errorEnvelope("list_runs_failed", message));
  }
}

async function dispatchWatch(
  args: Record<string, unknown>,
  context: ToolDispatchOptions,
): Promise<Record<string, unknown>> {
  const runId = readOptionalString(args.runId);
  if (runId === undefined) {
    throw new ToolReportError(
      errorEnvelope("usage_error", "trst_watch: `runId` must be a non-empty string."),
    );
  }
  if (args.cursor !== undefined && !isNonNegativeInteger(args.cursor)) {
    throw new ToolReportError(
      errorEnvelope("usage_error", "trst_watch: `cursor` must be a non-negative integer."),
    );
  }
  if (args.maxWaitMs !== undefined && !isNonNegativeInteger(args.maxWaitMs)) {
    throw new ToolReportError(
      errorEnvelope("usage_error", "trst_watch: `maxWaitMs` must be a non-negative integer."),
    );
  }
  if (
    args.verbosity !== undefined &&
    args.verbosity !== "brief" &&
    args.verbosity !== "normal" &&
    args.verbosity !== "full"
  ) {
    throw new ToolReportError(
      errorEnvelope("usage_error", 'trst_watch: `verbosity` must be "brief", "normal", or "full".'),
    );
  }
  if (args.waitFor !== undefined && args.waitFor !== "attention" && args.waitFor !== "terminal") {
    throw new ToolReportError(
      errorEnvelope("usage_error", 'trst_watch: `waitFor` must be "attention" or "terminal".'),
    );
  }
  const progressToken = readProgressToken(context.extra._meta);
  const maxWaitMs = typeof args.maxWaitMs === "number" ? args.maxWaitMs : undefined;
  const onProgress =
    progressToken === undefined
      ? undefined
      : createProgressEmitter(context.extra, progressToken, maxWaitMs);
  try {
    return (await trst_watch(
      {
        runId,
        ...(typeof args.cursor === "number" ? { cursor: args.cursor } : {}),
        ...(args.verbosity === "brief" || args.verbosity === "normal" || args.verbosity === "full"
          ? { verbosity: args.verbosity }
          : {}),
        ...(maxWaitMs === undefined ? {} : { maxWaitMs }),
        ...(args.waitFor === "attention" || args.waitFor === "terminal"
          ? { waitFor: args.waitFor }
          : {}),
      },
      {
        cwd: context.cwd,
        signal: context.extra.signal,
        ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
        ...(progressToken === undefined ? {} : { progress: true, onProgress }),
        ...(context.watchProgressIntervalMs === undefined
          ? {}
          : { progressIntervalMs: context.watchProgressIntervalMs }),
      },
    )) as unknown as Record<string, unknown>;
  } catch (error) {
    if (error instanceof ToolReportError) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new ToolReportError(errorEnvelope("watch_failed", message));
  }
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

async function dispatchAnswer(
  args: Record<string, unknown>,
  context: ToolDispatchOptions,
): Promise<Record<string, unknown>> {
  const runId = readOptionalString(args.runId);
  const waitId = readOptionalString(args.waitId);
  if (runId === undefined || waitId === undefined) {
    throw new ToolReportError(
      errorEnvelope("usage_error", "`runId` and `waitId` must be non-empty strings."),
    );
  }
  if (typeof args.answer !== "object" || args.answer === null || Array.isArray(args.answer)) {
    throw new ToolReportError(errorEnvelope("usage_error", "`answer` must be a JSON object."));
  }
  return await trstAnswer({
    runId,
    waitId,
    answer: args.answer,
    ...(readOptionalString(args.branchId) === undefined
      ? {}
      : { branchId: readOptionalString(args.branchId) }),
    ...(args.continueAfterAnswer === true ? { continueAfterAnswer: true } : {}),
    cwd: context.cwd,
    ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
  });
}

async function dispatchResume(
  args: Record<string, unknown>,
  context: ToolDispatchOptions,
): Promise<Record<string, unknown>> {
  const runId = readOptionalString(args.runId);
  if (runId === undefined) {
    throw new ToolReportError(errorEnvelope("usage_error", "`runId` must be a non-empty string."));
  }
  return await trstResume({
    runId,
    cwd: context.cwd,
    ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
  });
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

function readProgressToken(meta: CallToolExtra["_meta"]): string | number | undefined {
  const token = meta?.progressToken;
  return typeof token === "string" || typeof token === "number" ? token : undefined;
}

export type { ResolveCliEntryOptions } from "./cli_spawn.js";
export { resolveCliEntry, TRAILSTEP_CLI_ENTRY_ENV } from "./cli_spawn.js";
export { trstDescribeWorkflow, trstListWorkflows } from "./discovery.js";
export { trstAnswer, trstResume } from "./run_control.js";
export { type ErrorEnvelope, errorEnvelope, ToolReportError } from "./tool_result.js";
export {
  type TrstListRunsOptions,
  type TrstWatchCrash,
  type TrstWatchCrashCode,
  type TrstWatchDigestEntry,
  type TrstWatchFailure,
  type TrstWatchOptions,
  type TrstWatchParams,
  type TrstWatchProgress,
  type TrstWatchProgressEvent,
  type TrstWatchResult,
  type TrstWatchRunState,
  type TrstWatchVerbosity,
  type TrstWatchWait,
  type TrstWatchWaitFor,
  trst_watch,
  trstListRuns,
} from "./trst_watch.js";
