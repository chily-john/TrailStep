import type { Event } from "../../../../../contracts/events/events.types.js";
import type { PlainObject } from "../../../../../json/json.js";
import { normalizeShape } from "../../../../authoring/shape/shape.js";
import type {
  CheckWaitHelpers,
  WaitCheckResult,
  WaitPhase,
} from "../../../../authoring/step/step.js";
import {
  createWaitRequest,
  readWaitRequest,
  resolveWaitArtifactPaths,
  writeWaitRequest,
} from "../../../../run-store/artifacts/artifacts.js";
import { createWaitEvent } from "../../../../run-store/events/events.js";
import { stepExecutionFailure } from "../../../failures/failures.js";
import {
  createCheckWaitHelpers,
  validateCheckWaitResult,
  validatePendingWait,
} from "./validation.js";
import type { HandleWaitResult } from "./wait.types.js";

export async function handleCheckWaitPhase(options: {
  readonly phase: WaitPhase & { readonly options: NonNullable<WaitPhase["options"]> };
  readonly input: PlainObject;
  readonly output: PlainObject;
  readonly waits: Readonly<Record<string, PlainObject>>;
  readonly phaseIndex: number;
  readonly previousWaitId?: string;
  readonly stepId: string;
  readonly stepArtifactId: string;
  readonly runDir: string;
  readonly runId: string;
  readonly workflowId: string;
  readonly emit: (event: Event) => Promise<void>;
}): Promise<HandleWaitResult> {
  const outputSchema = normalizeShape(options.phase.options.output);
  const defaultWaitId = options.previousWaitId ?? `check-${options.phaseIndex}`;
  let waitId = defaultWaitId;
  let waitMessage: string | undefined;
  let retryAfterSeconds: number | undefined;

  if (Object.hasOwn(options.waits, waitId)) {
    const alreadySatisfiedCheckOutput = options.waits[waitId];
    if (alreadySatisfiedCheckOutput !== undefined) {
      return { status: "satisfied", waitId, output: alreadySatisfiedCheckOutput };
    }
  }

  // A resumed check wait re-runs on the same wait artifact identity; carry the
  // prior pending message/retry metadata into the canonical contract so a
  // subsequent done or failure event does not drift from the started event.
  if (options.previousWaitId !== undefined) {
    const priorPaths = resolveWaitArtifactPaths({
      runDir: options.runDir,
      stepArtifactId: options.stepArtifactId,
      waitId,
    });
    const priorRequest = await readWaitRequest({
      runDir: options.runDir,
      requestFile: priorPaths.runRelative.requestFile,
    });
    if (priorRequest.status === "found") {
      waitMessage = priorRequest.request.message;
      retryAfterSeconds = priorRequest.request.retryAfterSeconds;
    }
  }

  try {
    if (typeof options.phase.wait !== "function") {
      throw new TypeError(
        `step ${options.stepId} check wait phase ${options.phaseIndex} requires a callback.`,
      );
    }

    const check = options.phase.wait as (context: {
      readonly input: PlainObject;
      readonly output: PlainObject;
      readonly waits: Readonly<Record<string, PlainObject>>;
      readonly wait: CheckWaitHelpers<PlainObject>;
    }) => WaitCheckResult | Promise<WaitCheckResult>;
    const result = await check({
      input: options.input,
      output: options.output,
      waits: options.waits,
      wait: createCheckWaitHelpers(),
    });
    validateCheckWaitResult(result, options.stepId, options.phaseIndex);

    if (result.status === "pending") {
      validatePendingWait(result, options.stepId, options.phaseIndex);
      waitId = result.id;
      waitMessage = result.message;
      retryAfterSeconds = result.retryAfterSeconds;
      if (Object.hasOwn(options.waits, waitId)) {
        const satisfiedPendingOutput = options.waits[waitId];
        if (satisfiedPendingOutput !== undefined) {
          return { status: "satisfied", waitId, output: satisfiedPendingOutput };
        }
      }
      const artifactPaths = resolveWaitArtifactPaths({
        runDir: options.runDir,
        stepArtifactId: options.stepArtifactId,
        waitId,
      });
      const waitContract = createWaitRequest({
        stepId: options.stepId,
        waitId,
        kind: "check",
        message: result.message,
        phaseIndex: options.phaseIndex,
        ...(result.retryAfterSeconds === undefined
          ? {}
          : { retryAfterSeconds: result.retryAfterSeconds }),
        outputSchema: outputSchema.jsonSchema,
      });

      await writeWaitRequest(artifactPaths.requestFile, waitContract);

      await options.emit(
        createWaitEvent({
          runId: options.runId,
          workflowId: options.workflowId,
          type: "wait.started",
          wait: waitContract,
          artifactPaths: artifactPaths.runRelative,
        }),
      );

      return {
        status: "waiting",
        wait: {
          stepId: options.stepId,
          waitId,
          kind: "check",
          message: result.message,
          ...(result.retryAfterSeconds === undefined
            ? {}
            : { retryAfterSeconds: result.retryAfterSeconds }),
          artifactPaths: artifactPaths.runRelative,
        },
      };
    }

    const output = outputSchema.assert(
      result.output,
      `step ${options.stepId} check wait ${waitId} output`,
    );
    const artifactPaths = resolveWaitArtifactPaths({
      runDir: options.runDir,
      stepArtifactId: options.stepArtifactId,
      waitId,
    });
    const waitContract = createWaitRequest({
      stepId: options.stepId,
      waitId,
      kind: "check",
      ...(waitMessage === undefined ? {} : { message: waitMessage }),
      phaseIndex: options.phaseIndex,
      outputSchema: outputSchema.jsonSchema,
    });
    await writeWaitRequest(artifactPaths.requestFile, waitContract);

    await options.emit(
      createWaitEvent({
        runId: options.runId,
        workflowId: options.workflowId,
        type: "wait.satisfied",
        wait: waitContract,
        artifactPaths: artifactPaths.runRelative,
        output,
      }),
    );
    return { status: "satisfied", waitId, output };
  } catch (error) {
    // Resolve the paths here rather than reusing the happy path's binding: a
    // failure may occur before the pending branch assigns them, and the
    // failure must resolve the wait identity keyed in waitEventKey.
    const artifactPaths = resolveWaitArtifactPaths({
      runDir: options.runDir,
      stepArtifactId: options.stepArtifactId,
      waitId,
    });
    const waitContract = createWaitRequest({
      stepId: options.stepId,
      waitId,
      kind: "check",
      ...(waitMessage === undefined ? {} : { message: waitMessage }),
      phaseIndex: options.phaseIndex,
      ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
      outputSchema: outputSchema.jsonSchema,
    });
    await options.emit(
      createWaitEvent({
        runId: options.runId,
        workflowId: options.workflowId,
        type: "wait.failed",
        wait: waitContract,
        artifactPaths: artifactPaths.runRelative,
        failure: stepExecutionFailure(error),
      }),
    );
    throw error;
  }
}
