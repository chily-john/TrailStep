/**
 * Front door for the MCP tool adapters and the single home for the generic
 * MCP tool contract: names, definitions, dispatch, instructions, progress
 * emission, and the shared tool-result error.
 *
 * `src/index.ts` and `src/server.ts` import this module, never a sibling tool
 * file: the adapters are one capability (run, watch, answer, resume, list, and
 * per-workflow discovery), and this door is the only public surface of it.
 * Tests may still import a tool directly to target one adapter.
 */
import path from "node:path";

import { MCP_TOOL_NAMES, TRST_LIST_TOOL_NAME } from "./per_workflow.js";
import { runWorkflowTool } from "./run_workflow.js";
import { trstAnswer } from "./trst_answer.js";
import { trstList } from "./trst_list.js";
import { trstResume } from "./trst_resume.js";
import { type TrstWatchProgressEvent, trst_watch } from "./trst_watch.js";

/**
 * The slice of the SDK's `RequestHandlerExtra` the CallTool handler uses. The
 * structural shape keeps the dispatch layer independent of the SDK's generic
 * request/notification unions.
 */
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

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: "object";
    readonly properties: Record<string, unknown>;
    readonly required?: readonly string[];
    readonly additionalProperties?: boolean;
  };
}

const projectDirProperty = {
  type: "string",
  description:
    "Optional project directory for run resolution. Defaults to the server project directory.",
} as const;

/** Tool registry: every MCP tool with its plain JSON Schema input contract. */
export const GENERIC_MCP_TOOL_DEFINITIONS: readonly McpToolDefinition[] = [
  {
    name: MCP_TOOL_NAMES.runWorkflow,
    description:
      'Start a TrailStep workflow run in the background and return immediately with {runId, runDir, status, workflow}. The workflow input is staged to a private temporary file and passed to the CLI via --input-file, so it never enters argv and there is no practical input-size ceiling. status is "started" only once the background run\'s directory actually materializes (bounded verification); when the run never starts (missing or refused CLI entry, spawn failure, or a run directory that never appears), status is "failed" with an "error" object carrying "code" and "message", and the result is reported as an isError tool result — never a false "started". A synchronous spawn failure is reported the same way instead of rejecting. When a per-workflow tool exists for the workflow you want (for example trst_delegate or trst_take-it-away), prefer it: it already knows the workflow reference and its input schema. Use this generic tool only when no per-workflow tool covers the workflow. Follow it with trst_watch, which blocks until the run settles, needs an answer, new events arrive, or the budget expires.',
    inputSchema: {
      type: "object",
      properties: {
        workflow: {
          type: "string",
          description: "Workflow reference (package id, bundle id, or workflow file path).",
        },
        input: {
          type: "object",
          additionalProperties: true,
          description: "Workflow input; must be a plain JSON object when provided.",
        },
        project: projectDirProperty,
      },
      required: ["workflow"],
    },
  },
  {
    name: MCP_TOOL_NAMES.watch,
    description:
      "Blocking wait-for-attention call on a TrailStep run: instead of tailing events, one call blocks until one of four things happens — the run settles (terminal or crashed), it needs an answer (waiting), new events arrive, or the budget expires. Use it after trst_run_workflow (or a per-workflow tool) and after trst_resume. Required: runId. Optional: cursor (byte offset, overrides the persisted per-run cursor), maxWaitMs (default 300000 = 5 min, 0 = single-shot), waitFor (attention default | terminal), verbosity (brief / normal default / full raw-event escape hatch). Read state and act: started (a live, event-less run) — call again; in-progress (a live process holds the run) — call again with the same params; waiting (the run is parked on durable waits) — answer every waits[] entry with trst_answer (branchId disambiguates parallel branches), continue with trst_resume, then call again; terminal — read output, or failure with code/message/details (a cancelled run may carry neither), then stop; crashed — either the run is stale or its state cannot be established, so stop. Crashed means the watch will not observe further progress, and a lock file left by a dead process whose pid was reused can still read as alive. State comes from the shared core classifier, where a live run lock outranks absent or unusable track evidence; crash.code preserves the distinction: no-live-process means a stale run, unknown-run-state means its state could not be established (for example missing or unreadable track metadata with no live lock). One call blocks for at most maxWaitMs: do not poll in a loop and do not sleep between calls. Capability degradation: with a progress token the call may use the full budget and the client may treat progress notifications as a keep-alive (whether they reset the client's request timeout is client-specific); without a token it caps at 25 s, sends no progress notifications, and when the budget expires returns a snapshot whose state depends on the run, so you can call again — effectiveWaitMs reports which budget was used. The compact result carries whichever of output, waits[], failure, crash or progress applies; verbosity full adds raw JSONL lines.",
    inputSchema: {
      type: "object",
      properties: {
        runId: {
          type: "string",
          description: "Run name or run id to observe.",
        },
        cursor: {
          type: "number",
          description:
            "Byte offset into events.jsonl to resume from; overrides the persisted cursor.",
        },
        verbosity: {
          type: "string",
          enum: ["brief", "normal", "full"],
          description:
            "Output detail: brief 50 / normal 100 / full 200 line cap. Raw lines are only populated for full (the raw-event escape hatch); brief and normal return the compact result.",
        },
        maxWaitMs: {
          type: "number",
          description:
            "Requested blocking budget in ms. Defaults to 300000 (5 minutes; the ceiling). 0 returns an immediate single-shot snapshot. Without a client progress token the effective budget is capped at 25 s; when the budget expires the call returns a snapshot whose state depends on the run (for example started, in-progress, or waiting with waits[]) to call again. effectiveWaitMs reports the budget actually used.",
        },
        waitFor: {
          type: "string",
          enum: ["attention", "terminal"],
          description:
            '"attention" (default) returns as soon as the run is waiting, terminal or crashed. "terminal" only controls whether a pending wait returns immediately at call start: it polls through a wait that is already pending, but a subsequent new event or the deadline can still return a waiting snapshot carrying waits[]. Use it only when you care about finishing, not about answering.',
        },
        project: projectDirProperty,
      },
      required: ["runId"],
    },
  },
  {
    name: MCP_TOOL_NAMES.answer,
    description:
      "Answer a pending TrailStep wait by persisting the answer into the run's real wait answer file (optionally continuing the run). Required: runId and waitId identify the pending wait; answer must be a plain JSON object persisted verbatim as the recommendation. Optional: branchId disambiguates same-id waits pending on parallel branches; continueAfterAnswer runs the same continue path trst_resume uses after persisting.",
    inputSchema: {
      type: "object",
      properties: {
        runId: {
          type: "string",
          description: "Run name (under the runs root) or run directory path.",
        },
        waitId: {
          type: "string",
          description: "Id of the pending wait to answer.",
        },
        answer: {
          type: "object",
          additionalProperties: true,
          description: "Answer payload persisted verbatim into the wait answer file (JSON object).",
        },
        branchId: {
          type: "string",
          description: "Disambiguates same-id waits pending on parallel branches.",
        },
        continueAfterAnswer: {
          type: "boolean",
          description: "After persisting the answer, run the same continue path trst_resume uses.",
        },
        project: projectDirProperty,
      },
      required: ["runId", "waitId", "answer"],
    },
  },
  {
    name: MCP_TOOL_NAMES.resume,
    description:
      "Start (or continue) a run's `continue` in the background and return as soon as it has begun. Does not wait for the run to finish — follow it with `trst_watch`, which blocks until the run settles, needs an answer, new events arrive, or the budget expires. Required: runId. The result reports the continue status (completed / waiting / cancelled / failed / running / already-running) derived from the run's event trail, background: true while the continue is still executing, alreadyRunning: true when a live continue already owns the run (no second child is spawned), and an error when the continue did not start.",
    inputSchema: {
      type: "object",
      properties: {
        runId: {
          type: "string",
          description: "Run name (under the runs root) or run directory path.",
        },
        project: projectDirProperty,
      },
      required: ["runId"],
    },
  },
];

/**
 * Server instructions sent on initialize: the run -> watch -> answer -> resume
 * loop, with a pointer to the `trailstep://instructions` resource that carries
 * the same mapping in detail.
 */
export const SERVER_INSTRUCTIONS =
  "TrailStep workflow runs use a run -> watch -> answer -> resume loop: start a run with trst_run_workflow (or a per-workflow trst_* tool), then call trst_watch (required runId). trst_watch is a blocking wait-for-attention call, not a poll loop: one call blocks until the run settles (terminal or crashed), it needs an answer (waiting), new events arrive, or the budget expires, and it returns started (a live, event-less run: call again), in-progress (call again with the same params), waiting (answer every waits[] entry with trst_answer — branchId disambiguates parallel branches — then trst_resume and call trst_watch again), terminal (read output or failure and stop; a cancelled run may carry neither), or crashed (the watch will not observe further progress — the run is stale or its state cannot be established: stop; crash.code is no-live-process for a stale run or unknown-run-state when the state could not be established). Do not poll in a loop or sleep between calls. With a progress token a call may use the full maxWaitMs (default 5 minutes) and the client may treat progress notifications as a keep-alive; without a token it is capped at 25 s and returns a snapshot whose state depends on the run, so call again. The trailstep://instructions resource describes this loop in detail.";

export const PROJECT_RESOURCE_URI = "trailstep://project";
export const INSTRUCTIONS_RESOURCE_URI = "trailstep://instructions";
export const MCP_SERVER_DESCRIPTION = `TrailStep workflow runtime: run, watch, answer and resume workflows, plus per-workflow trst_* tools. The ${INSTRUCTIONS_RESOURCE_URI} resource describes the run -> watch -> answer -> resume loop.`;

const TRST_LIST_TOOL: McpToolDefinition = {
  name: MCP_TOOL_NAMES.list,
  description:
    "List the available per-workflow TrailStep tools ({name, description}) from the generated .trailstep/mcp tool JSONs.",
  inputSchema: {
    type: "object",
    properties: {},
  },
};

/**
 * Fallback instructions content: generic usage guidance plus the static
 * tool-mapping snippet (mirrors `.trailstep/mcp/instructions.md`).
 */
export const INSTRUCTIONS_FALLBACK = `# TrailStep MCP Instructions

## Embedded generic snippet

Actionable guidance for the generic TrailStep MCP toolkit (\`trst_run_workflow\`, \`trst_watch\`, \`trst_answer\`, \`trst_resume\`, and \`trst_list\`):

- Start a run with \`trst_run_workflow\` (or the per-workflow \`trst_<id>\` tool for a workflow that has one; \`trst_list\` lists the available per-workflow tools).
- Follow it with \`trst_watch\`, a blocking wait-for-attention call rather than a poll loop. Required \`runId\`; optional \`cursor\` (byte offset, overrides the persisted cursor), \`maxWaitMs\` (default 300000 = 5 min; 0 = single-shot), \`waitFor\` (\`attention\` default | \`terminal\`), and \`verbosity\` (\`brief\` / \`normal\` default / \`full\` raw-event escape hatch). One call blocks until the run settles, needs an answer, new events arrive, or the budget expires: call it again only after it returns, never in a loop or with a sleep.
  - \`started\` (a live, event-less run) or \`in-progress\` (a live process holds the run): call again with the same params.
  - \`waiting\`: answer every \`waits[]\` entry with \`trst_answer\` (\`branchId\` disambiguates parallel branches), then \`trst_resume\`, then \`trst_watch\` again.
  - \`terminal\`: read \`output\`, or \`failure\` (code, message, optional details; a cancelled run may carry neither), and stop.
  - \`crashed\`: either the run is stale or its state cannot be established, so stop. Crashed means the watch will not observe further progress, and a lock file left by a dead process whose pid was reused can still read as alive. A live run lock outranks absent or unusable track evidence, so a live run is never reported crashed; \`crash.code\` is \`no-live-process\` for a stale run or \`unknown-run-state\` when the state could not be established.
- Answer a pending wait with \`trst_answer\`: required \`runId\` + \`waitId\` + \`answer\` (plain JSON object); optional \`branchId\` and \`continueAfterAnswer\`.
- Resume a waiting run with \`trst_resume\`: required \`runId\`; starts the continue in the background and returns once it has begun — follow it with \`trst_watch\`, which blocks until the run settles, needs an answer, new events arrive, or the budget expires.
- With a progress token a watch may block the full \`maxWaitMs\` (default 5 minutes), and the client may treat progress notifications as a keep-alive; whether they reset the client request timeout is client-specific. Without a progress token it is capped at 25 s, receives no progress notifications, and when the budget expires returns a snapshot whose state depends on the run to call again; \`effectiveWaitMs\` reports which budget was used.

## Embedded static snippet

\`\`\`json
{
  "watch": "trst_watch",
  "answer": "trst_answer",
  "resume": "trst_resume"
}
\`\`\`
`;

/**
 * Build the per-call progress emitter. It sends one `notifications/progress`
 * per `onProgress` call (the watch owns the 10 s cadence), uses elapsed seconds
 * as a monotonically non-decreasing progress value, and reports the effective
 * budget as the total. Notification delivery is best-effort: a rejection or
 * throw disables further emission for this call and never changes the watch
 * result.
 */
function createProgressEmitter(
  extra: CallToolExtra,
  progressToken: string | number,
): (progress: TrstWatchProgressEvent) => void {
  const startedAt = Date.now();
  let lastProgressSeconds = 0;
  let disabled = false;

  return (progress) => {
    if (disabled || extra.signal.aborted) {
      return;
    }
    const elapsedSeconds = Math.max(lastProgressSeconds, (Date.now() - startedAt) / 1000);
    lastProgressSeconds = elapsedSeconds;
    const total = Math.max(0, Math.round(progress.effectiveWaitMs / 1000));
    try {
      void extra
        .sendNotification({
          method: "notifications/progress",
          params: {
            progressToken,
            progress: elapsedSeconds,
            total,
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

/** One short line, never raw event text (a step id may still contain whitespace). */
function progressMessage(progress: TrstWatchProgressEvent): string {
  const step = progress.step === undefined ? undefined : collapseToOneLine(progress.step);
  return step === undefined ? `state=${progress.state}` : `state=${progress.state} step=${step}`;
}

function collapseToOneLine(value: string): string | undefined {
  // Fold whitespace and every C0/C1 control character (U+0000-U+001F,
  // U+007F-U+009F, including NEL) into one dash so a step id can never inject
  // a control sequence or a second line into a progress notification. Strip
  // leading/trailing runs first (rather than trimming after folding) so a step
  // id made only of blanks/control characters is empty instead of a lone dash.
  const stripped = value.replace(/^[\s\p{Cc}]+|[\s\p{Cc}]+$/gu, "");
  if (stripped === "") {
    return undefined;
  }
  const collapsed = stripped.replace(/[\s\p{Cc}]+/gu, "-");
  return collapsed.length > 80 ? `${collapsed.slice(0, 77)}...` : collapsed;
}

/**
 * Dispatch completed but the tool reported an operational failure with a
 * structured JSON payload (run_workflow `status: "failed"`). Rethrown through
 * dispatch so the CallTool handler can emit an `isError` tool result whose
 * text is the payload — consistent with the server's convention that failures
 * are `isError` results and a started run is plain content.
 */
export class ToolReportError extends Error {
  readonly payload: unknown;

  constructor(payload: unknown) {
    super("tool reported a failed result");
    this.payload = payload;
  }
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

interface GenericToolDispatchContext {
  readonly projectDir: string;
  readonly homeDir?: string;
  readonly extra: CallToolExtra;
  readonly watchProgressIntervalMs?: number;
}

interface GenericToolDispatchOptions {
  readonly projectDir: string;
  readonly homeDir?: string;
  readonly extra: CallToolExtra;
  readonly watchProgressIntervalMs?: number;
  readonly cwd: string;
}

type GenericToolDispatch = (
  args: Record<string, unknown>,
  context: GenericToolDispatchOptions,
) => Promise<unknown>;

const GENERIC_TOOL_DISPATCH: Readonly<Record<string, GenericToolDispatch>> = {
  [MCP_TOOL_NAMES.runWorkflow]: dispatchRunWorkflow,
  [MCP_TOOL_NAMES.watch]: dispatchWatch,
  [MCP_TOOL_NAMES.answer]: dispatchAnswer,
  [MCP_TOOL_NAMES.resume]: dispatchResume,
  [TRST_LIST_TOOL_NAME]: dispatchList,
};

export const TRST_LIST_TOOL_DEFINITION = TRST_LIST_TOOL;

export async function dispatchGenericTool(
  name: string,
  args: Record<string, unknown>,
  context: GenericToolDispatchContext,
): Promise<{ readonly handled: false } | { readonly handled: true; readonly result: unknown }> {
  const dispatch = Object.hasOwn(GENERIC_TOOL_DISPATCH, name)
    ? GENERIC_TOOL_DISPATCH[name]
    : undefined;
  if (dispatch === undefined) {
    return { handled: false };
  }
  const cwd =
    typeof args.project === "string" && args.project.trim() !== ""
      ? path.resolve(args.project)
      : context.projectDir;
  return { handled: true, result: await dispatch(args, { ...context, cwd }) };
}

async function dispatchRunWorkflow(
  args: Record<string, unknown>,
  context: GenericToolDispatchOptions,
): Promise<unknown> {
  const workflow = readOptionalString(args.workflow) ?? readOptionalString(args.workflowRef);
  if (workflow === undefined) {
    throw new Error("`workflow` must be a non-empty string.");
  }
  const result = await runWorkflowTool({
    workflowRef: workflow,
    ...(args.input === undefined ? {} : { input: args.input }),
    cwd: context.cwd,
  });
  const payload = { ...result, workflow };
  if (result.status === "failed") {
    throw new ToolReportError(payload);
  }
  return payload;
}

async function dispatchWatch(
  args: Record<string, unknown>,
  context: GenericToolDispatchOptions,
): Promise<unknown> {
  const runId = readOptionalString(args.runId);
  if (runId === undefined) {
    throw new Error("trst_watch: `runId` must be a non-empty string.");
  }
  // Capability detection: only a request that actually carried a
  // progress token may use the 300 s ceiling and receive progress
  // notifications. A token-less request stays exactly on the 25 s
  // progressless ceiling.
  const progressToken = readProgressToken(context.extra._meta);
  const onProgress =
    progressToken === undefined ? undefined : createProgressEmitter(context.extra, progressToken);
  return await trst_watch(
    {
      runId,
      ...(typeof args.cursor === "number" ? { cursor: args.cursor } : {}),
      ...(args.verbosity === "brief" || args.verbosity === "normal" || args.verbosity === "full"
        ? { verbosity: args.verbosity }
        : {}),
      ...(typeof args.maxWaitMs === "number" ? { maxWaitMs: args.maxWaitMs } : {}),
      ...(args.waitFor === "attention" || args.waitFor === "terminal"
        ? { waitFor: args.waitFor }
        : {}),
    },
    {
      cwd: context.cwd,
      signal: context.extra.signal,
      ...(onProgress === undefined ? {} : { progressCapable: true, onProgress }),
      ...(context.watchProgressIntervalMs === undefined
        ? {}
        : { progressIntervalMs: context.watchProgressIntervalMs }),
    },
  );
}

async function dispatchAnswer(
  args: Record<string, unknown>,
  context: GenericToolDispatchOptions,
): Promise<unknown> {
  const runId = readOptionalString(args.runId);
  const waitId = readOptionalString(args.waitId);
  if (runId === undefined || waitId === undefined) {
    throw new Error("`runId` and `waitId` must be non-empty strings.");
  }
  if (typeof args.answer !== "object" || args.answer === null || Array.isArray(args.answer)) {
    throw new Error("`answer` must be a JSON object.");
  }
  const result = await trstAnswer({
    runId,
    waitId,
    answer: args.answer as Record<string, unknown>,
    ...(readOptionalString(args.branchId) === undefined
      ? {}
      : { branchId: readOptionalString(args.branchId) }),
    ...(args.continueAfterAnswer === true ? { continueAfterAnswer: true } : {}),
    cwd: context.cwd,
  });
  const continueFailed = result.continued !== undefined && result.continued.resumed === false;
  if (result.persisted === false || result.error !== undefined || continueFailed) {
    // The answer never persisted (or failed outright), or it persisted but
    // the continue did not start: surface the failure as an isError tool
    // result instead of plain content, consistent with the run_workflow
    // status:"failed" convention. A persisted answer whose continue failed
    // is NOT success — reporting success makes the calling agent watch a run
    // that will never progress.
    throw new ToolReportError(result);
  }
  return result;
}

async function dispatchResume(
  args: Record<string, unknown>,
  context: GenericToolDispatchOptions,
): Promise<unknown> {
  const runId = readOptionalString(args.runId);
  if (runId === undefined) {
    throw new Error("`runId` must be a non-empty string.");
  }
  const result = await trstResume({ runId, cwd: context.cwd });
  // A backgrounded continue is success: trst_resume no longer waits for the
  // run to finish. Follow it with trst_watch; a run that is no longer making
  // progress reports `crashed`.
  if (result.resumed === false || result.error !== undefined) {
    // The continue did not run or failed: surface the failure as an isError
    // tool result instead of plain content, consistent with the run_workflow
    // status:"failed" convention.
    throw new ToolReportError(result);
  }
  return result;
}

async function dispatchList(
  _args: Record<string, unknown>,
  context: GenericToolDispatchOptions,
): Promise<unknown> {
  return await trstList({
    projectDir: context.cwd,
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

export {
  GENERIC_MCP_TOOL_NAMES,
  type LoadPerWorkflowToolsOptions,
  loadPerWorkflowTools,
  type PerWorkflowToolDefinition,
  RESERVED_MCP_TOOL_NAMES,
  resolvePerWorkflowToolsEnabled,
} from "./per_workflow.js";
export { runWorkflowTool } from "./run_workflow.js";
export { type TrstAnswerOptions, type TrstAnswerResult, trstAnswer } from "./trst_answer.js";
export {
  type TrstListOptions,
  type TrstListResult,
  type TrstListWorkflowEntry,
  trstList,
} from "./trst_list.js";
export { type TrstResumeOptions, type TrstResumeResult, trstResume } from "./trst_resume.js";
export {
  type TrstWatchCrash,
  type TrstWatchCrashCode,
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
} from "./trst_watch.js";
