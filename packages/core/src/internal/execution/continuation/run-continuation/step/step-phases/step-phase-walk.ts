import type { Failure } from "../../../../../../contracts/failures/failures.js";
import type { PlainObject } from "../../../../../../json/json.js";
import type {
  ContinuationResult,
  DisplayPhase,
  DoPhase,
  PromptPhase,
  StepNode,
  StepPhase,
  WaitPhase,
} from "../../../../../authoring/step/step.js";
import { getStepPhases } from "../../../../../authoring/step/step.js";
import type { WaitingWait } from "../../wait/wait.js";
import { claimWaitId, findStaticDuplicateWaitId } from "../../wait/wait.js";

/**
 * The single parameterized step-phase walker. Every phase consumer — live
 * execution, completed-step replay, in-progress reattach, and wait-prefix
 * replay — drives this loop with its own hooks; no consumer owns a phase loop
 * of its own.
 *
 * The walker owns phase ordering (display, wait, prompt, do), the static and
 * runtime duplicate-wait rule, wait-output accumulation, and the `do` phase's
 * waits/output proxy. Mode-specific failure codes and messages stay in the
 * hooks so each mode keeps its exact pinned contract.
 */
export type StepPhaseWalkResult<TStop = never> =
  | { readonly status: "completed"; readonly node: ContinuationResult }
  | { readonly status: "waiting"; readonly wait: WaitingWait }
  | { readonly status: "stopped"; readonly stop: TStop }
  | { readonly status: "failure"; readonly failure: Failure }
  | { readonly status: "duplicate-wait"; readonly stepId: string; readonly waitId: string };

export type StepPhasePromptAction<TStop> =
  | { readonly kind: "continue"; readonly phaseValue: PlainObject }
  | { readonly kind: "stop"; readonly stop: TStop }
  | { readonly kind: "failure"; readonly failure: Failure };

export type StepPhaseWaitAction<TStop> =
  | { readonly kind: "skip" }
  | { readonly kind: "satisfied"; readonly waitId: string; readonly output: PlainObject }
  | { readonly kind: "waiting"; readonly wait: WaitingWait }
  | { readonly kind: "stop"; readonly stop: TStop }
  | { readonly kind: "failure"; readonly failure: Failure };

export type StepPhaseDoAction<TStop> =
  | { readonly kind: "node"; readonly node: ContinuationResult }
  | { readonly kind: "stop"; readonly stop: TStop }
  | { readonly kind: "failure"; readonly failure: Failure };

export interface StepPhaseWalkDisplayContext {
  readonly phase: DisplayPhase;
  readonly phaseValue: PlainObject;
  readonly phaseIndex: number;
}

export interface StepPhaseWalkWaitContext {
  readonly phase: WaitPhase;
  readonly phaseValue: PlainObject;
  readonly phaseIndex: number;
  readonly waitOutputs: Record<string, PlainObject>;
  readonly seenWaitIds: Set<string>;
  readonly nextNode: ContinuationResult | undefined;
}

export interface StepPhaseWalkPromptContext {
  readonly phase: PromptPhase;
  readonly phaseValue: PlainObject;
  readonly phaseIndex: number;
}

export interface StepPhaseWalkDoContext {
  readonly phase: DoPhase;
  readonly phaseValue: PlainObject;
  readonly waitOutputs: Readonly<Record<string, PlainObject>>;
}

export interface StepPhaseWalkOptions<TStop> {
  readonly stepNode: StepNode;
  readonly initialPhaseValue?: PlainObject;
  readonly resumeStartPhaseIndex?: number;
  /** Mutable wait-output store shared across retries of the same live step. */
  readonly waitOutputs?: Record<string, PlainObject>;
  /** Resume wait outputs copied into a fresh store when `waitOutputs` is absent. */
  readonly resumeWaitOutputs?: Readonly<Record<string, PlainObject>>;
  readonly initialSeenWaitIds?: readonly string[];
  readonly validateStaticWaitIds?: boolean;
  readonly beforePhase?: () => Promise<void>;
  readonly afterPhase?: () => Promise<void>;
  readonly beforeWaitingReturn?: () => Promise<void>;
  readonly onDisplay?: (context: StepPhaseWalkDisplayContext) => Promise<void>;
  readonly onWait?: (context: StepPhaseWalkWaitContext) => Promise<StepPhaseWaitAction<TStop>>;
  readonly onPrompt: (context: StepPhaseWalkPromptContext) => Promise<StepPhasePromptAction<TStop>>;
  readonly onDo: (context: StepPhaseWalkDoContext) => Promise<StepPhaseDoAction<TStop>>;
  readonly onExecutablePhaseAfterDo?: (context: {
    readonly stepId: string;
    readonly phase: StepPhase;
  }) => never;
  readonly onMissingDo: () => StepPhaseWalkResult<TStop> | Promise<StepPhaseWalkResult<TStop>>;
}

export async function walkStepPhases<TStop = never>(
  options: StepPhaseWalkOptions<TStop>,
): Promise<StepPhaseWalkResult<TStop>> {
  const { stepNode } = options;
  const phases = getStepPhases(stepNode);
  if (options.validateStaticWaitIds === true) {
    const duplicateWaitId = findStaticDuplicateWaitId(phases);
    if (duplicateWaitId !== undefined) {
      return { status: "duplicate-wait", stepId: stepNode.config.id, waitId: duplicateWaitId };
    }
  }

  let phaseValue = options.initialPhaseValue ?? stepNode.config.input;
  let nextNode: ContinuationResult | undefined;
  const waitOutputs = options.waitOutputs ?? createWaitOutputMap(options.resumeWaitOutputs);
  const seenWaitIds = new Set<string>(options.initialSeenWaitIds ?? []);
  const executableAfterDoError = options.onExecutablePhaseAfterDo ?? defaultExecutableAfterDoError;
  const startPhaseIndex = options.resumeStartPhaseIndex ?? 0;

  for (const [phaseIndex, phase] of phases.entries()) {
    if (phaseIndex < startPhaseIndex) {
      continue;
    }
    if (options.beforePhase !== undefined) {
      await options.beforePhase();
    }

    if (phase.kind === "display") {
      if (options.onDisplay !== undefined) {
        await options.onDisplay({ phase, phaseValue, phaseIndex });
        if (options.afterPhase !== undefined) {
          await options.afterPhase();
        }
      }
      continue;
    }

    if (phase.kind === "wait") {
      if (options.onWait === undefined) {
        continue;
      }
      const action = await options.onWait({
        phase,
        phaseValue,
        phaseIndex,
        waitOutputs,
        seenWaitIds,
        nextNode,
      });
      if (action.kind === "skip") {
        continue;
      }
      if (action.kind === "stop") {
        return { status: "stopped", stop: action.stop };
      }
      if (action.kind === "failure") {
        return { status: "failure", failure: action.failure };
      }
      const waitId = action.kind === "waiting" ? action.wait.waitId : action.waitId;
      if (!claimWaitId(seenWaitIds, waitId)) {
        return { status: "duplicate-wait", stepId: stepNode.config.id, waitId };
      }
      if (action.kind === "waiting") {
        if (options.beforeWaitingReturn !== undefined) {
          await options.beforeWaitingReturn();
        }
        return { status: "waiting", wait: action.wait };
      }
      waitOutputs[waitId] = action.output;
      if (options.afterPhase !== undefined) {
        await options.afterPhase();
      }
      continue;
    }

    if (nextNode !== undefined) {
      executableAfterDoError({ stepId: stepNode.config.id, phase });
    }

    if (phase.kind === "prompt") {
      const action = await options.onPrompt({ phase, phaseValue, phaseIndex });
      if (action.kind === "stop") {
        return { status: "stopped", stop: action.stop };
      }
      if (action.kind === "failure") {
        return { status: "failure", failure: action.failure };
      }
      phaseValue = action.phaseValue;
      if (options.afterPhase !== undefined) {
        await options.afterPhase();
      }
      continue;
    }

    const action = await options.onDo({ phase, phaseValue, waitOutputs });
    if (action.kind === "stop") {
      return { status: "stopped", stop: action.stop };
    }
    if (action.kind === "failure") {
      return { status: "failure", failure: action.failure };
    }
    nextNode = action.node;
    if (options.afterPhase !== undefined) {
      await options.afterPhase();
    }
  }

  if (nextNode === undefined) {
    return await options.onMissingDo();
  }
  return { status: "completed", node: nextNode };
}

function defaultExecutableAfterDoError(options: {
  readonly stepId: string;
  readonly phase: StepPhase;
}): never {
  throw new Error(`step ${options.stepId} has executable phases after a do phase`);
}

function createWaitOutputMap(
  source: Readonly<Record<string, PlainObject>> | undefined,
): Record<string, PlainObject> {
  const waitOutputs = Object.create(null) as Record<string, PlainObject>;
  if (source !== undefined) {
    for (const [waitId, output] of Object.entries(source)) {
      waitOutputs[waitId] = output;
    }
  }
  return waitOutputs;
}

export function withWaitsDoContext(
  output: PlainObject,
  waits: Readonly<Record<string, PlainObject>>,
): PlainObject {
  return new Proxy(output, {
    get(target, property, receiver) {
      if (property === "output") {
        return target;
      }
      if (property === "waits") {
        return waits;
      }
      return Reflect.get(target, property, receiver);
    },
    has(target, property) {
      return property === "output" || property === "waits" || Reflect.has(target, property);
    },
    getOwnPropertyDescriptor(target, property) {
      if (property === "output") {
        return { configurable: true, enumerable: false, value: target };
      }
      if (property === "waits") {
        return { configurable: true, enumerable: false, value: waits };
      }
      return Reflect.getOwnPropertyDescriptor(target, property);
    },
  });
}
