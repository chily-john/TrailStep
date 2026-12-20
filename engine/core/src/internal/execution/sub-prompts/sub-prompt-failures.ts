import type { DispatchProvenance } from "../../../contracts/dispatch-provenance/dispatch-provenance.js";
import type { Failure } from "../../../contracts/failures/failures.js";
import { TrailStepFailureError } from "../../../contracts/failures/failures.js";
import type { RunContext } from "../../../contracts/run-context/run-context.types.js";
import { TRAILSTEP_DIR_NAME } from "../../../contracts/trailstep/trailstep.js";
import { createEvent } from "../../run-store/events/events.js";
import { isFailureLikeError } from "../failures/failures.js";

export async function emitSubPromptFailed(options: {
  readonly context: RunContext;
  readonly parentStepId: string;
  readonly ordinal: number;
  readonly fingerprint?: string;
  readonly artifactPaths?: {
    readonly subPromptDir: string;
    readonly promptFile: string;
    readonly outputFile: string;
  };
  readonly failure: Failure;
  /** A2b provenance (parent step context + ordinal), when the subprompt attempted execution. */
  readonly provenance?: DispatchProvenance;
}): Promise<void> {
  await options.context.emit?.(
    createEvent({
      runId: options.context.id,
      workflowId: options.context.workflowId ?? "",
      stepId: options.parentStepId,
      type: "subPrompt.failed",
      payload: {
        parentStepId: options.parentStepId,
        ordinal: options.ordinal,
        ...(options.fingerprint === undefined ? {} : { fingerprint: options.fingerprint }),
        ...(options.artifactPaths === undefined ? {} : { artifactPaths: options.artifactPaths }),
        failure: options.failure,
        ...(options.provenance === undefined ? {} : { provenance: options.provenance }),
      },
    }),
  );
}

export function maxSubPromptsGuardError(maxSubPrompts: number): TrailStepFailureError {
  return new TrailStepFailureError({
    code: "max_sub_prompts_exceeded",
    message: `workflow exceeded maxSubPrompts guard (${maxSubPrompts})`,
  });
}

export function throwMissingSubPromptAgentConfig(options: {
  readonly workflowId: string;
  readonly parentStepId: string;
  readonly subPromptId: string;
  readonly agent: string;
}): never {
  throw new TrailStepFailureError({
    code: "missing_agent_config",
    message: `Missing ${TRAILSTEP_DIR_NAME}/config.json: workflow ${options.workflowId} parent step ${options.parentStepId} subPrompt ${options.subPromptId} needs configured working agent '${options.agent}'.`,
    details: {
      workflowId: options.workflowId,
      parentStepId: options.parentStepId,
      subPromptId: options.subPromptId,
      agent: options.agent,
      mode: "working",
    },
  });
}

export function subPromptFailureError(error: unknown): TrailStepFailureError {
  if (error instanceof TrailStepFailureError) {
    if (error.failure.code === "validation_failed") {
      return new TrailStepFailureError({
        ...error.failure,
        message: normalizeSubPromptValidationMessage(error.failure.message),
      });
    }

    return error;
  }

  if (isFailureLikeError(error)) {
    return new TrailStepFailureError(error.failure);
  }

  return new TrailStepFailureError({
    code: "sub_prompt_failed",
    message: error instanceof Error ? error.message : "subPrompt failed.",
    ...(error instanceof Error
      ? { details: { name: error.name } }
      : error === undefined
        ? {}
        : { details: { cause: error } }),
  });
}

function normalizeSubPromptValidationMessage(message: string): string {
  if (message.startsWith("subPrompt output failed schema validation")) {
    return message;
  }

  const diagnostics = message.match(/failed schema validation: (.*)$/)?.[1];
  return diagnostics === undefined
    ? `subPrompt output failed schema validation: ${message}`
    : `subPrompt output failed schema validation: ${diagnostics}`;
}
