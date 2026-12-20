import type { Event } from "../../../../../contracts/events/events.types.js";
import type { PlainObject } from "../../../../../json/json.js";
import { normalizeShape } from "../../../../authoring/shape/shape.js";
import type { WaitPhase } from "../../../../authoring/step/step.js";
import {
  createWaitRequest,
  readWaitAnswer,
  resolveWaitArtifactPaths,
  type WaitAnswerReadResult,
  writeWaitRequest,
} from "../../../../run-store/artifacts/artifacts.js";
import { createWaitEvent } from "../../../../run-store/events/events.js";
import { stepExecutionFailure } from "../../../failures/failures.js";
import { handleCheckWaitPhase } from "./check-phase.js";
import { resolveWaitDefinition, validateWaitDefinition } from "./validation.js";
import type { HandleWaitResult, ResumedWaitDetails } from "./wait.types.js";

export async function handleWaitPhase(options: {
  readonly phase: WaitPhase;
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
  if (options.phase.options !== undefined) {
    return await handleCheckWaitPhase({
      ...options,
      phase: options.phase as WaitPhase & { readonly options: NonNullable<WaitPhase["options"]> },
    });
  }

  const wait = await resolveWaitDefinition(options.phase, {
    input: options.input,
    output: options.output,
    waits: options.waits,
  });
  validateWaitDefinition(wait, options.stepId, options.phaseIndex);

  // A retry attempt must not re-record a wait that an earlier attempt already
  // satisfied: duplicate wait.satisfied events would poison later replays.
  // Own-property lookup keeps ids that collide with Object.prototype keys
  // (for example `toString` or `constructor`) from looking satisfied.
  if (Object.hasOwn(options.waits, wait.id)) {
    const alreadySatisfiedOutput = options.waits[wait.id];
    if (alreadySatisfiedOutput !== undefined) {
      return { status: "satisfied", waitId: wait.id, output: alreadySatisfiedOutput };
    }
  }

  const artifactPaths = resolveWaitArtifactPaths({
    runDir: options.runDir,
    stepArtifactId: options.stepArtifactId,
    waitId: wait.id,
  });
  const waitContract = createWaitRequest({
    stepId: options.stepId,
    waitId: wait.id,
    kind: wait.kind,
    message: wait.message,
    phaseIndex: options.phaseIndex,
    outputSchema: normalizeShape(wait.output).jsonSchema,
  });

  await writeWaitRequest(artifactPaths.requestFile, waitContract);

  let answer: WaitAnswerReadResult;
  try {
    answer = await readWaitAnswer({
      runDir: options.runDir,
      answerFile: artifactPaths.runRelative.answerFile,
      outputSchema: waitContract.outputSchema,
      label: `step ${options.stepId} wait ${wait.id} answer`,
    });
  } catch (error) {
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

  if (answer.status === "missing") {
    const waiting = {
      stepId: options.stepId,
      waitId: wait.id,
      kind: wait.kind,
      message: wait.message,
      artifactPaths: artifactPaths.runRelative,
    };
    await options.emit(
      createWaitEvent({
        runId: options.runId,
        workflowId: options.workflowId,
        type: "wait.started",
        wait: waitContract,
        artifactPaths: artifactPaths.runRelative,
      }),
    );
    return { status: "waiting", wait: waiting };
  }

  try {
    await options.emit(
      createWaitEvent({
        runId: options.runId,
        workflowId: options.workflowId,
        type: "wait.satisfied",
        wait: waitContract,
        artifactPaths: artifactPaths.runRelative,
        output: answer.output,
      }),
    );
    return { status: "satisfied", waitId: wait.id, output: answer.output };
  } catch (error) {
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

export async function handleResumedWaitPhase(options: {
  readonly wait: ResumedWaitDetails;
  readonly stepId: string;
  readonly runDir: string;
  readonly runId: string;
  readonly workflowId: string;
  readonly emit: (event: Event) => Promise<void>;
}): Promise<HandleWaitResult> {
  const waitContract = createWaitRequest({
    stepId: options.stepId,
    waitId: options.wait.waitId,
    kind: options.wait.kind,
    message: options.wait.message,
    phaseIndex: options.wait.phaseIndex,
    ...(options.wait.retryAfterSeconds === undefined
      ? {}
      : { retryAfterSeconds: options.wait.retryAfterSeconds }),
    outputSchema: options.wait.outputSchema,
  });

  let answer: WaitAnswerReadResult;
  try {
    answer = await readWaitAnswer({
      runDir: options.runDir,
      answerFile: options.wait.artifactPaths.answerFile,
      outputSchema: options.wait.outputSchema,
      label: `step ${options.stepId} wait ${options.wait.waitId} answer`,
    });
  } catch (error) {
    await options.emit(
      createWaitEvent({
        runId: options.runId,
        workflowId: options.workflowId,
        type: "wait.failed",
        wait: waitContract,
        artifactPaths: options.wait.artifactPaths,
        failure: stepExecutionFailure(error),
      }),
    );
    throw error;
  }

  if (answer.status === "missing") {
    return {
      status: "waiting",
      wait: {
        stepId: options.stepId,
        waitId: options.wait.waitId,
        kind: options.wait.kind,
        message: options.wait.message,
        ...(options.wait.retryAfterSeconds === undefined
          ? {}
          : { retryAfterSeconds: options.wait.retryAfterSeconds }),
        artifactPaths: options.wait.artifactPaths,
      },
    };
  }

  try {
    await options.emit(
      createWaitEvent({
        runId: options.runId,
        workflowId: options.workflowId,
        type: "wait.satisfied",
        wait: waitContract,
        artifactPaths: options.wait.artifactPaths,
        output: answer.output,
      }),
    );
    return { status: "satisfied", waitId: options.wait.waitId, output: answer.output };
  } catch (error) {
    await options.emit(
      createWaitEvent({
        runId: options.runId,
        workflowId: options.workflowId,
        type: "wait.failed",
        wait: waitContract,
        artifactPaths: options.wait.artifactPaths,
        failure: stepExecutionFailure(error),
      }),
    );
    throw error;
  }
}
