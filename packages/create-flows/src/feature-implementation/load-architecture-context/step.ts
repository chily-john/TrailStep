import { fail, state, step } from "@trailstep/authoring";
import type { ContinuationResult } from "@trailstep/core";
import {
  FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS,
  loadArchitectureContext,
} from "../../shared/architecture-context/architecture-context.js";
import type { TakeItAwayInput } from "../../shared/input-schema.js";
import { createFeatureDocStep } from "../create-feature-doc/step.js";
import { STORY_STATE_KEYS } from "../shared/story/story-state.js";

export const LOAD_ARCHITECTURE_CONTEXT_STEP_ID = "load-architecture-context";

/**
 * Resolves the project's accepted architecture rulings once, stores them for the
 * steps that need them, and records the ref list it validated. It sits before
 * the first agent step so a project that never ran the architecture-charter
 * workflow fails with an actionable code instead of an unguided prompt.
 *
 * On a completed-step replay this step must not read `architecture/` again: the
 * value the original live run persisted is the run's ruling, and re-resolving
 * would silently re-plan a resumed run against a changed tree (or fail mid-walk
 * when a ref no longer resolves). The consumers read that persisted value
 * directly during replay, so this step only advances the walk.
 */
export const loadArchitectureContextStep = step({ id: LOAD_ARCHITECTURE_CONTEXT_STEP_ID }).do(
  async (input: TakeItAwayInput): Promise<ContinuationResult> => {
    if (state.isReplayingCompletedStep) {
      return createFeatureDocStep(input);
    }

    const projectDirectory = state.projectCwd ?? state.executionCwd;
    const result = await loadArchitectureContext({
      projectDirectory,
      stepId: LOAD_ARCHITECTURE_CONTEXT_STEP_ID,
      refs: FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS,
    });

    if (!result.ok) {
      return fail(result.failure);
    }

    await state.set(STORY_STATE_KEYS.architectureContext, result.context);
    await state.set(STORY_STATE_KEYS.architectureRefs, [
      ...FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS,
    ]);
    return createFeatureDocStep(input);
  },
);
