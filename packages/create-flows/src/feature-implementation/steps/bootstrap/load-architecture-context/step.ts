import type { ContinuationResult } from "@trailstep/authoring";
import { fail, state, step } from "@trailstep/authoring";
import {
  architectureRefsForStep,
  FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS,
  loadArchitectureContext,
} from "../../../../shared/architecture-context/architecture-context.js";
import type { TakeItAwayInput } from "../../../../shared/shared.js";
import { requireArchitectureContext, STORY_STATE_KEYS } from "../../../shared/story/story.js";
import { createFeatureDocStep } from "../create-feature-doc/create-feature-doc.js";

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
 * when a ref no longer resolves). Both paths forward the ruling to the first
 * prompt that renders it.
 */
export const loadArchitectureContextStep = step({ id: LOAD_ARCHITECTURE_CONTEXT_STEP_ID }).do(
  async (input: TakeItAwayInput): Promise<ContinuationResult> => {
    if (state.isReplayingCompletedStep) {
      const persisted = await requireArchitectureContext(
        "create-feature-doc",
        architectureRefsForStep("create-feature-doc"),
      );
      if (!persisted.ok) {
        return fail(persisted.failure);
      }
      return createFeatureDocStep({ ...input, architectureContext: persisted.context });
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
    return createFeatureDocStep({ ...input, architectureContext: result.context });
  },
);
