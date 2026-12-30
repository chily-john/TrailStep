import { mkdir, readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import type { TrailStepConfig } from "../../../../contracts/agents/agents.types.js";
import type { Event } from "../../../../contracts/events/events.types.js";
import { type Failure, TrailStepFailureError } from "../../../../contracts/failures/failures.js";
import type { ProviderWorkingRunner } from "../../../../contracts/process/process.types.js";
import type {
  RunContext,
  RunContextWorkingAgentProcessRunner,
} from "../../../../contracts/run-context/run-context.types.js";
import type { RunState } from "../../../../contracts/run-state/run-state.types.js";
import { trailstepRunTmpDir } from "../../../../contracts/trailstep/trailstep.js";
import type { PlainObject } from "../../../../json/json.js";
import { errorMessage, isNodeError, isPlainObject } from "../../../../json/json.js";
import type { Workflow } from "../../../authoring/workflow/workflow.js";
import { createRunContext } from "../../../run-store/run-context/run-context.js";
import { acquireRunLock } from "../../../run-store/run-lock/run-lock.js";
import { emptyRunState, type RunStateWriter } from "../../../run-store/run-state/run-state.js";
import { isFailureLikeError, workflowFailure } from "../../failures/failures.js";
import { resolveAndValidateRunCwds } from "./cwd.js";
import { initializeRun } from "./initialize-run.js";
import { parseTrailStepConfigInput, type TrailStepConfigInput } from "./trailstep-config-input.js";

// The canonical definition lives in `trailstep-config-input.ts`. The door
// re-exports it so the parent's types module can name the alias through this
// door instead of reaching into the child (G8).
export type { TrailStepConfigInput };

export interface RunInitializationOptions<TInput extends PlainObject, TOutput extends PlainObject> {
  readonly workflow: Workflow<TInput, TOutput>;
  readonly projectCwd?: string;
  readonly cwd?: string;
  readonly runsRoot?: string;
  readonly eventSink?: (event: Event) => void | Promise<void>;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly trailstepConfig?: TrailStepConfigInput;
  readonly workingAgentProcessRunner?: RunContextWorkingAgentProcessRunner;
  readonly providerWorkingRunner?: ProviderWorkingRunner;
  readonly providerStderrMode?: "mirror" | "capture";
  readonly runName?: string;
  readonly input?: TInput;
  readonly resume?: { readonly runDir: string };
  readonly retry?: { readonly runDir: string };
  readonly continue?: { readonly runDir: string };
}

/**
 * Everything the run body needs after the run directory, context, and emit
 * trail exist. `createdRunDir` is the rollback target: undefined for
 * resume/retry/continue, set only for a directory this invocation created.
 */
export interface RunSession {
  readonly runId: string;
  readonly runName: string;
  readonly runDir: string;
  readonly createdRunDir: string | undefined;
  /** Absolute run-scoped scratch directory under <projectRoot>/.trailstep/tmp/<runId>. */
  readonly tmpDir: string;
  /** True when this invocation created tmpDir (rollback cleanup target). */
  readonly createdTmpDir: boolean;
  readonly events: Event[];
  readonly emit: (event: Event) => Promise<void>;
  readonly emitBestEffort: (event: Event) => Promise<void>;
  /** Install the lock-gated writer as the sole emit target after lock acquisition. */
  readonly attachWriter: (writer: RunStateWriter) => void;
  /** The current fold snapshot (empty before the writer is attached). */
  readonly runState: () => RunState;
  /** Append a branch-record event through the same emit seam (writer, Result.events, sink). */
  readonly emitBranchEvent: (event: Event) => Promise<void>;
  /** Deliver the staged creation event to the event sink after the writer is attached. */
  readonly publishStagedEvents: () => Promise<void>;
  readonly trailstepConfig: TrailStepConfig | undefined;
  readonly projectCwd: string;
  readonly cwd: string;
  readonly runContext: RunContext;
}

export type InitializeSessionResult =
  | { readonly status: "ready"; readonly session: RunSession }
  | {
      readonly status: "failure";
      readonly runId: string;
      readonly runDir: string;
      readonly failure: Failure;
      readonly events: readonly [];
    };

/**
 * The run-initialization decision: resolve (or create) the run directory,
 * build the ambient run context and the event trail, and decide whether this
 * invocation may roll its fresh directory back on setup failure. A failure
 * reading an existing run is returned, not thrown; a setup failure after
 * directory creation rolls the event-less directory back and rethrows.
 */
export async function initializeRunSession<TInput extends PlainObject, TOutput extends PlainObject>(
  options: RunInitializationOptions<TInput, TOutput>,
): Promise<InitializeSessionResult> {
  let initialized: Awaited<ReturnType<typeof initializeRun>>;
  try {
    initialized = await initializeRun(options);
  } catch (error) {
    const existingRunDir =
      options.resume?.runDir ?? options.retry?.runDir ?? options.continue?.runDir;
    if (existingRunDir && isFailureLikeError(error)) {
      return {
        status: "failure",
        runId: basename(existingRunDir),
        runDir: existingRunDir,
        failure: workflowFailure(error),
        events: [],
      };
    }

    throw error;
  }

  const { runId, runName, runDir, previousEvents } = initialized;
  const isContinuationInvocation =
    options.resume !== undefined || options.retry !== undefined || options.continue !== undefined;
  const createdRunDir = isContinuationInvocation ? undefined : runDir;
  const events: Event[] = [...previousEvents];
  // A freshly created directory publishes its first event (the staged
  // workflow.started) before the lock is acquired. Those events are already in
  // the trail and Result.events, and are handed to the event sink once the
  // writer is attached.
  const stagedEvents: readonly Event[] = createdRunDir === undefined ? [] : previousEvents;
  let activeWriter: RunStateWriter | undefined;

  const emit = async (event: Event): Promise<void> => {
    if (activeWriter === undefined) {
      throw new TrailStepFailureError({
        code: "run_state_writer_unavailable",
        message: `Cannot emit event ${event.type}: the run-state writer has not been attached.`,
        details: { runDir },
      });
    }
    await activeWriter.apply(event);
    events.push(event);
    await options.eventSink?.(event);
  };

  const emitBestEffort = async (event: Event): Promise<void> => {
    try {
      await emit(event);
    } catch {
      // A cancellation or failure must reach the caller even when the trail cannot be
      // written. Losing the event is bad; replacing the reported outcome with an EBUSY is
      // worse.
    }
  };

  let trailstepConfig: TrailStepConfig | undefined;
  let projectCwd: string;
  let cwd: string;
  let tmpDir = "";
  let createdTmpDir = false;
  let runContext: RunContext;
  try {
    trailstepConfig =
      options.trailstepConfig === undefined
        ? undefined
        : parseTrailStepConfigInput(options.trailstepConfig);
    ({ projectCwd, cwd } = await resolveAndValidateRunCwds(
      resolveContinuationCwdOptions(options, previousEvents),
    ));
    tmpDir = trailstepRunTmpDir(projectCwd, runId);
    try {
      createdTmpDir = (await mkdir(tmpDir, { recursive: true })) !== undefined;
    } catch (error) {
      throw new TrailStepFailureError({
        code: "run_tmp_dir_initialization_failed",
        message: `Failed to create run scratch directory ${tmpDir}: ${errorMessage(error)}`,
        details: { runId, runDir, tmpDir },
      });
    }
    runContext = createRunContext({
      runId,
      runName,
      runDir,
      tmpDir,
      workflowId: options.workflow.id,
      workflowAgents: options.workflow.agents ?? {},
      projectCwd,
      cwd,
      executionCwd: cwd,
      env: options.env,
      trailstepConfig,
      workingAgentProcessRunner: options.workingAgentProcessRunner,
      providerWorkingRunner: options.providerWorkingRunner,
      providerStderrMode: options.providerStderrMode,
      emit,
      events: () => events,
      ...(options.resume !== undefined || options.retry !== undefined ? { initialState: {} } : {}),
    });
  } catch (error) {
    if (createdRunDir !== undefined) {
      await removeFreshRunDirectoryIfOnlyStagedStart(createdRunDir);
    }
    if (createdTmpDir) {
      await removeFreshTmpDirectory(tmpDir);
    }
    throw error;
  }

  return {
    status: "ready",
    session: {
      runId,
      runName,
      runDir,
      createdRunDir,
      tmpDir,
      createdTmpDir,
      events,
      emit,
      emitBestEffort,
      attachWriter: (writer) => {
        activeWriter = writer;
      },
      runState: () =>
        activeWriter?.snapshot() ??
        emptyRunState({
          runId,
          workflowId: options.workflow.id,
        }),
      emitBranchEvent: async (event) => {
        await emit(event);
      },
      publishStagedEvents: async () => {
        for (const event of stagedEvents) {
          await options.eventSink?.(event);
        }
      },
      trailstepConfig,
      projectCwd,
      cwd,
      runContext,
    },
  };
}

/**
 * Acquire the run lock, rolling back a just-created run directory when the
 * acquisition itself fails (for example an unwritable run directory). Lock
 * results are unchanged: `held` still flows through the normal failure path,
 * and resume/retry/continue never pass a created directory here.
 */
export async function acquireRunLockForCreatedRun(options: {
  readonly runDir: string;
  readonly runId: string;
  readonly createdRunDir: string | undefined;
  readonly tmpDir?: string;
  readonly createdTmpDir?: boolean;
}): Promise<Awaited<ReturnType<typeof acquireRunLock>>> {
  try {
    return await acquireRunLock({ runDir: options.runDir, runId: options.runId });
  } catch (error) {
    if (options.createdRunDir !== undefined) {
      await removeFreshRunDirectoryIfOnlyStagedStart(options.createdRunDir);
    }
    if (options.createdTmpDir === true && options.tmpDir !== undefined) {
      await removeFreshTmpDirectory(options.tmpDir);
    }
    throw error;
  }
}

/**
 * A new run directory is only removed before the lock while its trail is
 * exactly the staged `workflow.started` line (or empty/absent). Once any
 * additional event has been appended, failures must leave their evidence in
 * place. Best effort: the original setup error is what the caller must receive.
 */
async function removeFreshRunDirectoryIfOnlyStagedStart(runDir: string): Promise<void> {
  let contents: string;
  try {
    contents = await readFile(join(runDir, "events.jsonl"), "utf8");
  } catch (error) {
    if (!isNodeError(error) || error.code !== "ENOENT") {
      return;
    }
    contents = "";
  }
  const lines = contents.split("\n").filter((line) => line.trim().length > 0);
  if (lines.length > 1) {
    return;
  }
  if (lines.length === 1) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(lines[0] as string);
    } catch {
      return;
    }
    if (!isPlainObject(parsed) || parsed.type !== "workflow.started") {
      return;
    }
  }
  await rm(runDir, { recursive: true, force: true }).catch((error: unknown) => {
    reportRollbackRemovalFailure(runDir, error);
  });
}

/**
 * A rollback failure must stay observable without replacing the original
 * setup error. Written to stderr so CLI/MCP protocol channels (stdout) stay
 * clean, and never allowed to throw: the caller is already unwinding.
 */
function reportRollbackRemovalFailure(runDir: string, error: unknown): void {
  try {
    process.stderr.write(
      `trailstep: could not remove event-less run directory ${runDir} during rollback: ${errorMessage(error)}\n`,
    );
  } catch {
    // Observability must never mask the original setup failure.
  }
}

/**
 * Continuation invocations that omit an explicit project/execution cwd reuse
 * the original run's recorded provenance roots. This keeps the run-scoped tmp
 * directory and project-relative resolution stable across resume/retry/continue.
 */
function resolveContinuationCwdOptions(
  options: {
    readonly projectCwd?: string;
    readonly cwd?: string;
    readonly resume?: { readonly runDir: string };
    readonly retry?: { readonly runDir: string };
    readonly continue?: { readonly runDir: string };
  },
  previousEvents: readonly Event[],
): { readonly projectCwd?: string; readonly cwd?: string } {
  if (
    options.projectCwd !== undefined ||
    options.cwd !== undefined ||
    (options.resume === undefined && options.retry === undefined && options.continue === undefined)
  ) {
    return {
      ...(options.projectCwd === undefined ? {} : { projectCwd: options.projectCwd }),
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    };
  }
  const started = previousEvents.find((event) => event.type === "workflow.started");
  const payload = started?.payload;
  if (!isPlainObject(payload) || !isPlainObject(payload.provenance)) {
    return {};
  }
  const provenance = payload.provenance;
  const projectCwd = provenance.projectCwd;
  const executionCwd = provenance.executionCwd;
  if (typeof projectCwd !== "string" || projectCwd.trim().length === 0) {
    return {};
  }
  return {
    projectCwd,
    ...(typeof executionCwd === "string" && executionCwd.trim().length > 0
      ? { cwd: executionCwd }
      : {}),
  };
}

async function removeFreshTmpDirectory(tmpDir: string): Promise<void> {
  await rm(tmpDir, { recursive: true, force: true }).catch((error: unknown) => {
    try {
      process.stderr.write(
        `trailstep: could not remove freshly created run scratch directory ${tmpDir} during rollback: ${errorMessage(error)}\n`,
      );
    } catch {
      // Observability must never mask the original setup failure.
    }
  });
}
