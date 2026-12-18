import type { PlainObject } from "../../../../../../json/json.js";
import type {
  ContinuationResult,
  DisplayPhase,
  PromptPhase,
  StepNode,
  WaitPhase,
} from "../../../../../authoring/step/step.js";
import {
  type CancellationMarker,
  throwIfCancellationRequested,
} from "../../../../cancellation/cancellation.js";
import type { HandleWaitResult, ResumedWaitDetails, WaitingWait } from "../../wait/wait.js";
import { throwIfStepTimedOut } from "./control.js";
import { type StepPhaseWaitAction, walkStepPhases, withWaitsDoContext } from "./step-phase-walk.js";

export type RunStepPhasesResult =
  | { readonly status: "continued"; readonly node: ContinuationResult }
  | { readonly status: "waiting"; readonly wait: WaitingWait };

export async function runStepPhases(options: {
  readonly stepNode: StepNode;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly readCancellation: () => Promise<CancellationMarker | undefined>;
  /** Satisfied wait outputs shared across retry attempts of the same step. */
  readonly sharedWaitOutputs?: Record<string, PlainObject>;
  readonly emitDisplay: (
    phase: DisplayPhase,
    output: PlainObject,
    phaseIndex: number,
  ) => Promise<void>;
  readonly handleWait: (
    phase: WaitPhase,
    output: PlainObject,
    phaseIndex: number,
    waits: Readonly<Record<string, PlainObject>>,
    previousWaitId?: string,
  ) => Promise<HandleWaitResult>;
  readonly handleResumedWait: (wait: ResumedWaitDetails) => Promise<HandleWaitResult>;
  readonly dispatchPrompt: (phase: PromptPhase, phaseIndex: number) => Promise<PlainObject>;
  readonly resume?: {
    readonly startPhaseIndex: number;
    readonly phaseValue: PlainObject;
    readonly waitOutputs: Readonly<Record<string, PlainObject>>;
    readonly seenWaitIds: readonly string[];
    readonly wait: ResumedWaitDetails;
  };
}): Promise<RunStepPhasesResult> {
  const { stepNode } = options;
  const stepId = stepNode.config.id;
  const checkCancellation = async (): Promise<void> => {
    throwIfCancellationRequested(await options.readCancellation());
  };
  const checkAfterPhase = async (): Promise<void> => {
    await checkCancellation();
    throwIfStepTimedOut(options.signal, stepId, options.timeoutMs);
  };

  const result = await walkStepPhases<never>({
    stepNode,
    validateStaticWaitIds: true,
    ...(options.resume === undefined
      ? {}
      : {
          initialPhaseValue: options.resume.phaseValue,
          resumeStartPhaseIndex: options.resume.startPhaseIndex,
          initialSeenWaitIds: options.resume.seenWaitIds,
        }),
    ...(options.sharedWaitOutputs === undefined
      ? { resumeWaitOutputs: options.resume?.waitOutputs }
      : { waitOutputs: options.sharedWaitOutputs }),
    beforePhase: checkCancellation,
    afterPhase: checkAfterPhase,
    beforeWaitingReturn: checkCancellation,
    onDisplay: async ({ phase, phaseValue, phaseIndex }) => {
      await options.emitDisplay(phase, phaseValue, phaseIndex);
    },
    onWait: async ({ phase, phaseValue, phaseIndex, waitOutputs, nextNode }) => {
      if (nextNode !== undefined) {
        throw waitAfterDoError(stepId);
      }
      if (options.resume !== undefined && phaseIndex === options.resume.startPhaseIndex) {
        if (options.resume.wait.kind === "check") {
          return toWaitAction(
            await options.handleWait(
              phase,
              phaseValue,
              phaseIndex,
              waitOutputs,
              options.resume.wait.waitId,
            ),
          );
        }
        return toWaitAction(await options.handleResumedWait(options.resume.wait));
      }
      return toWaitAction(await options.handleWait(phase, phaseValue, phaseIndex, waitOutputs));
    },
    onPrompt: async ({ phase, phaseIndex }) => {
      const output = await options.dispatchPrompt(phase, phaseIndex);
      return { kind: "continue", phaseValue: output };
    },
    onDo: async ({ phase, phaseValue, waitOutputs }) => {
      const node = await phase.onOutput(
        withWaitsDoContext(phaseValue, waitOutputs),
        stepNode.config.input,
      );
      return { kind: "node", node };
    },
    onExecutablePhaseAfterDo: ({ stepId: failedStepId }) => {
      throw new Error(`step ${failedStepId} has executable phases after a do phase`);
    },
    onMissingDo: () => {
      throw new Error(`step ${stepId} has no do phase`);
    },
  });

  if (result.status === "completed") {
    return { status: "continued", node: result.node };
  }
  if (result.status === "waiting") {
    return { status: "waiting", wait: result.wait };
  }
  if (result.status === "duplicate-wait") {
    throw new Error(`step ${result.stepId} has duplicate wait id '${result.waitId}'`);
  }
  throw new Error(`step ${stepId} phase walk ended unexpectedly with ${result.status}`);
}

function toWaitAction(result: HandleWaitResult): StepPhaseWaitAction<never> {
  if (result.status === "waiting") {
    return { kind: "waiting", wait: result.wait };
  }
  return { kind: "satisfied", waitId: result.waitId, output: result.output };
}

function waitAfterDoError(stepId: string): Error {
  const error = new Error(
    `step ${stepId} cannot declare a wait phase after its do phase; waits must precede do().`,
  );
  error.name = "WaitAfterDoError";
  return error;
}
