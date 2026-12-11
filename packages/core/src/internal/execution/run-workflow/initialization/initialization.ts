import { readFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import type { TrailStepConfig } from "../../../../contracts/agents/agents.types.js";
import type { Event } from "../../../../contracts/events/events.types.js";
import type { Failure } from "../../../../contracts/failures/failures.js";
import type {
  RunContext,
  RunContextWorkingAgentProcessRunner,
} from "../../../../contracts/run-context/run-context.types.js";
import type { PlainObject } from "../../../../json/json.js";
import { errorMessage, isNodeError } from "../../../../json/json.js";
import type { Workflow } from "../../../authoring/workflow/workflow.js";
import type { ProviderWorkingRunner } from "../../../providers/cli-runtime/catalog/catalog.js";
import { appendEvent } from "../../../run-store/artifacts/artifacts.js";
import { createRunContext } from "../../../run-store/run-context/run-context.js";
import { acquireRunLock, type RunLock } from "../../../run-store/run-lock/run-lock.js";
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
  readonly events: Event[];
  readonly emit: (event: Event) => Promise<void>;
  readonly emitBestEffort: (event: Event) => Promise<void>;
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

  const emit = async (event: Event): Promise<void> => {
    events.push(event);
    await appendEvent(runDir, event);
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
  let runContext: RunContext;
  try {
    trailstepConfig =
      options.trailstepConfig === undefined
        ? undefined
        : parseTrailStepConfigInput(options.trailstepConfig);
    ({ projectCwd, cwd } = await resolveAndValidateRunCwds(options));
    runContext = createRunContext({
      runId,
      runName,
      runDir,
      workflowId: options.workflow.id,
      workflowAgents: options.workflow.agents ?? {},
      projectCwd,
      cwd,
      executionCwd: cwd,
      env: options.env,
      trailstepConfig,
      workingAgentProcessRunner: options.workingAgentProcessRunner,
      providerWorkingRunner: options.providerWorkingRunner,
      emit,
      events: () => events,
      ...(options.resume !== undefined || options.retry !== undefined ? { initialState: {} } : {}),
    });
  } catch (error) {
    if (createdRunDir !== undefined) {
      await removeFreshRunDirectoryIfEventless(createdRunDir);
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
      events,
      emit,
      emitBestEffort,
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
}): Promise<Awaited<ReturnType<typeof acquireRunLock>>> {
  try {
    return await acquireRunLock({ runDir: options.runDir, runId: options.runId });
  } catch (error) {
    if (options.createdRunDir !== undefined) {
      await removeFreshRunDirectoryIfEventless(options.createdRunDir);
    }
    throw error;
  }
}

export type { RunLock };

/**
 * A new run directory is only removed before the lock if it still has no
 * event trail. After the lock, failures must leave their evidence in place.
 * Best effort: the original setup error is what the caller must receive.
 */
async function removeFreshRunDirectoryIfEventless(runDir: string): Promise<void> {
  try {
    const contents = await readFile(join(runDir, "events.jsonl"), "utf8");
    if (contents.trim().length > 0) {
      return;
    }
  } catch (error) {
    if (!(isNodeError(error) && error.code === "ENOENT")) {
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
