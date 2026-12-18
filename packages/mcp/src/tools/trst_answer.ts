/**
 * MCP trst_answer tool.
 *
 * Presentation adapter over the core wait-answer seam: resolveRunDirectory ->
 * readEventsForRun -> resolveWaitAnswerTarget -> persistWaitAnswer. There is
 * no run_context.json side-channel: answers are validated and persisted into
 * the run's actual wait answer artifact through the same seam as the CLI.
 *
 * Waiting-state results carry the verbatim question text of the pending wait
 * plus the exact submitted recommendation, unmodified.
 */
import {
  type authoring,
  isPlainObject,
  type PlainObject,
  persistWaitAnswer,
  type ResolvedRunDirectory,
  type RunDirectoryContext,
  readEventsForRun,
  readWaitQuestion,
  resolveProjectScope,
  resolveRunDirectory,
  resolveWaitAnswerTarget,
  type WaitAnswerTargetResolution,
} from "@trailstep/core";

import { type ContinueRunner, type TrstResumeResult, trstResume } from "./trst_resume.js";

type Event<TPayload extends Record<string, unknown> = Record<string, unknown>> =
  authoring.Event<TPayload>;

export interface TrstAnswerOptions {
  /** Run name (under the runs root) or run directory path. */
  readonly runId: string;
  readonly waitId: string;
  /** Answer payload persisted into the wait answer file; must be a plain JSON object. */
  readonly answer: PlainObject;
  /** Disambiguates same-id waits pending on parallel branches. */
  readonly branchId?: string;
  /** Execution cwd for run-directory resolution. Defaults to process.cwd(). */
  readonly cwd?: string;
  readonly env?: Record<string, string | undefined>;
  /** After persisting, run the same continue path trst_resume uses. */
  readonly continueAfterAnswer?: boolean;
  /** Test seam: continue runner passed through to trstResume (mirrors TrstResumeOptions.runner). */
  readonly resumeRunner?: ContinueRunner;
}

export interface TrstAnswerResult {
  /** True only when the answer was written to the run's real wait answer file. */
  readonly persisted: boolean;
  readonly runDir?: string;
  readonly waitId?: string;
  readonly branchId?: string;
  /** Run-relative wait answer artifact path that received the answer. */
  readonly answerFile?: string;
  /** Verbatim question text of the pending wait (wait.started payload message). */
  readonly question?: string;
  /** Exact submitted recommendation, serialized verbatim (never rewritten). */
  readonly recommendation?: string;
  /** Present when continueAfterAnswer was requested. */
  readonly continued?: TrstResumeResult;
  readonly error?: string;
}

export async function trstAnswer(options: TrstAnswerOptions): Promise<TrstAnswerResult> {
  const invocationCwd = options.cwd ?? process.cwd();
  // Match trst_watch and run_workflow: when no explicit env is passed, honor
  // the process environment (TRAILSTEP_RUNS_ROOT / TRAILSTEP_PROJECT_ROOT).
  const env = options.env ?? process.env;
  const scope = await resolveProjectScope({ cwd: invocationCwd, env });
  const context: RunDirectoryContext = {
    projectRoot: scope.projectRoot,
    env,
  };

  if (!isPlainObject(options.answer)) {
    return {
      persisted: false,
      waitId: options.waitId,
      error: "Wait answer must be a plain JSON object (same rule as `trailstep answer`).",
    };
  }

  let resolvedRun: ResolvedRunDirectory;
  try {
    resolvedRun = await resolveRunDirectory(options.runId, context);
  } catch (error) {
    return {
      persisted: false,
      waitId: options.waitId,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  let events: readonly Event[];
  try {
    events = await readEventsForRun(resolvedRun.runDir);
  } catch (error) {
    return {
      persisted: false,
      runDir: resolvedRun.runDir,
      waitId: options.waitId,
      error: error instanceof Error ? error.message : String(error),
    };
  }

  const target = resolveWaitAnswerTarget({
    events,
    waitId: options.waitId,
    ...(options.branchId === undefined ? {} : { branchId: options.branchId }),
  });
  if (target.status !== "found") {
    return {
      persisted: false,
      runDir: resolvedRun.runDir,
      waitId: options.waitId,
      ...(options.branchId === undefined ? {} : { branchId: options.branchId }),
      error: renderTargetError(target, resolvedRun.displayName),
    };
  }

  const branchId = target.branchId;
  const persisted = await persistWaitAnswer({
    runDir: resolvedRun.runDir,
    answerFile: target.answerFile,
    ...(target.requestFile === undefined ? {} : { requestFile: target.requestFile }),
    answer: options.answer,
  });
  if (persisted.status !== "persisted") {
    return {
      persisted: false,
      runDir: resolvedRun.runDir,
      waitId: options.waitId,
      branchId,
      error: persisted.message,
    };
  }

  // The continue step runs AFTER the answer is persisted; a throwing continue
  // path must never discard the persisted-answer report — surface the failure
  // inside `continued` instead of rejecting the whole call.
  let continued: TrstResumeResult | undefined;
  if (options.continueAfterAnswer) {
    try {
      continued = await trstResume({
        runId: resolvedRun.runDir,
        cwd: invocationCwd,
        env,
        ...(options.resumeRunner === undefined ? {} : { runner: options.resumeRunner }),
      });
    } catch (error) {
      continued = {
        resumed: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  return {
    persisted: true,
    runDir: resolvedRun.runDir,
    waitId: options.waitId,
    branchId,
    answerFile: persisted.answerFile,
    question: readWaitQuestion(target.wait),
    recommendation: JSON.stringify(options.answer),
    ...(continued === undefined ? {} : { continued }),
  };
}

function renderTargetError(
  target: Exclude<WaitAnswerTargetResolution, { status: "found" }>,
  displayName: string,
): string {
  switch (target.status) {
    case "legacy-cancel-ambiguous":
      return `Wait ${target.waitId} in run ${displayName} may have been cancelled by a legacy step.cancelled event without branch identity (branches: ${target.branchIds.join(
        ", ",
      )}). Refusing to guess which branch it terminated; the trail is preserved for recovery.`;
    case "not-found":
      return target.branchId === undefined
        ? `Pending wait not found: ${target.waitId} in run ${displayName}.`
        : `Pending wait not found: ${target.waitId} on branch ${target.branchId} in run ${displayName}.`;
    case "ambiguous":
      return `Ambiguous wait id ${target.waitId} is pending on ${target.count} waits across branches: ${target.branchIds.join(
        ", ",
      )}. Re-run with a branchId.`;
    case "no-answer-artifact":
      return `Wait ${target.waitId} in run ${displayName} has no answer artifact.`;
  }
}
